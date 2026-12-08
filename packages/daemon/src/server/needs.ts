import { randomBytes } from "node:crypto";
import { ConvenoError, cliDescriptor } from "@conveno/core";
import {
  type IpcParams,
  type IpcResult,
  type Message,
  NEEDS_MAX_PER_SESSION,
  type NeedAnswer,
  type NeedsYou,
  newMessageId,
  RpcErrorCode,
  type SessionId,
  sanitizeLine,
} from "@conveno/protocol";
import { type Conn, DAEMON_SENDER_ID, type Daemon } from "./context.js";
import { emit, emitMessage, emitSession } from "./events.js";
import { requireCli } from "./ipc.js";
import { orchestratorNow } from "./lead.js";
import { settleAskForNeed, settleAsksWithoutNeed } from "./permissions.js";
import { requireOnline, requireSession } from "./sessions.js";

/** How long an answer stays available to `needs.wait` after the person gave it. */
export const NEED_ANSWER_TTL_MS = 10 * 60_000;

type WaitResult = IpcResult<"needs.wait">;

const keyOf = (sessionId: string, id: string) => `${sessionId}/${id}`;

/** The open needs of a session, oldest first. */
export function needsOf(daemon: Daemon, sessionId: string): NeedsYou[] {
  return daemon.needs.get(sessionId) ?? [];
}

function pruneAnswers(daemon: Daemon): void {
  const nowMs = daemon.now().getTime();
  for (const [k, a] of daemon.needAnswers) if (a.untilMs <= nowMs) daemon.needAnswers.delete(k);
}

function wakeWaiters(daemon: Daemon, key: string, result: WaitResult): void {
  const set = daemon.needWaiters.get(key);
  if (!set) return;
  daemon.needWaiters.delete(key);
  for (const w of set) {
    clearTimeout(w.timer);
    w.resolve(result);
  }
}

/** An adapter or hook says its session waits on the person. */
export function needsSet(
  daemon: Daemon,
  p: IpcParams<"needs.set">,
  opts: { noLeadNotice?: boolean } = {},
) {
  const row = requireOnline(daemon, p.sessionId);
  pruneAnswers(daemon);
  const list = [...needsOf(daemon, row.id)];
  const at = daemon.iso();
  let id = p.need.id;
  const old = id === undefined ? -1 : list.findIndex((n) => n.id === id);
  if (old < 0 && list.length >= NEEDS_MAX_PER_SESSION) {
    throw new ConvenoError(
      RpcErrorCode.LimitExceeded,
      `Session "${row.name}" already waits on ${list.length} answers. Clear one first.`,
    );
  }
  if (id === undefined) {
    do id = randomBytes(6).toString("base64url");
    while (list.some((n) => n.id === id));
  }
  if (p.need.options) {
    const ids = new Set(p.need.options.map((o) => o.id));
    if (ids.size !== p.need.options.length) {
      throw new ConvenoError(RpcErrorCode.InvalidParams, "Option ids must be unique in a need.");
    }
  }
  const { id: _id, tool, ...rest } = p.need;
  const need: NeedsYou = {
    ...rest,
    id,
    ...(tool !== undefined ? { tool: sanitizeLine(tool) } : {}),
    since: old >= 0 ? (list[old] as NeedsYou).since : at,
  };
  // The same request set again after the person answered it (an adapter that reconnected): the
  // answer stands, and `needs.wait` hands it over. A different request under that id starts over.
  const answered = daemon.needAnswers.get(keyOf(row.id, id));
  if (answered && old < 0) {
    if (answered.request === requestOf(need)) return { need };
    daemon.needAnswers.delete(keyOf(row.id, id));
  }
  if (old >= 0) list[old] = need;
  else list.push(need);
  daemon.needs.set(row.id, list);
  emitSession(daemon, row.id, "updated");
  if (old < 0 && !opts.noLeadNotice) tellLead(daemon, row, need);
  return { need };
}

/** What a need asks, to tell the same request set again from a new one under the same id. */
function requestOf(n: Pick<NeedsYou, "kind" | "text" | "tool" | "options">): string {
  return JSON.stringify([n.kind, n.text, n.tool ?? null, n.options?.map((o) => o.id) ?? null]);
}

/**
 * One notice to the lead when one of its own helpers starts waiting on the person. A session the
 * lead did not start is not its business, and the notice would wake it for nothing.
 */
function tellLead(
  daemon: Daemon,
  row: { id: string; name: string; cli: string; spawnedBy?: string },
  need: NeedsYou,
): void {
  const lead = orchestratorNow(daemon);
  if (lead === null || lead === row.id || row.spawnedBy !== lead) return;
  const tool = need.tool ? `${need.tool}: ` : "";
  const line = sanitizeLine(`${tool}${need.text}`).replace(/[:;,\s]+$/, "");
  const text = line.length > 200 ? `${line.slice(0, 197)}...` : line;
  const stop = /[.!?]$/.test(text) ? "" : ".";
  const who = cliDescriptor(row.cli)?.name ?? row.cli;
  const at = daemon.iso();
  const m: Message = {
    id: newMessageId(),
    from: DAEMON_SENDER_ID,
    to: lead,
    kind: "system",
    body: {
      event: "needs.you",
      detail: `${who} (${row.name}) is waiting for you: ${text}${stop} Only the user can answer it, in Conveno or in that window.`,
    },
    urgent: false,
    createdAt: at,
  };
  daemon.store.insertMessage(m, lead, at);
  emitMessage(daemon, m, lead);
}

/** Remove needs of a session (one, or all) and stop their waiters. Returns how many went. */
export function dropNeeds(daemon: Daemon, sessionId: string, id?: string): number {
  const list = needsOf(daemon, sessionId);
  const gone = id === undefined ? list : list.filter((n) => n.id === id);
  if (gone.length === 0) return 0;
  const left = list.filter((n) => !gone.includes(n));
  if (left.length > 0) daemon.needs.set(sessionId, left);
  else daemon.needs.delete(sessionId);
  for (const n of gone) wakeWaiters(daemon, keyOf(sessionId, n.id), { outcome: "cleared" });
  return gone.length;
}

export function needsClear(daemon: Daemon, p: IpcParams<"needs.clear">) {
  requireSession(daemon, p.sessionId);
  const cleared = dropNeeds(daemon, p.sessionId, p.id);
  // A permission request whose need the adapter took away has no one left to answer it.
  settleAsksWithoutNeed(daemon, p.sessionId, p.id);
  if (cleared > 0) emitSession(daemon, p.sessionId, "updated");
  return { cleared };
}

/** The person answers from Conveno's screen. */
export function needsAnswer(daemon: Daemon, conn: Conn, p: IpcParams<"needs.answer">) {
  requireCli(conn, "answer for the person");
  const row = requireSession(daemon, p.sessionId);
  const need = needsOf(daemon, row.id).find((n) => n.id === p.id);
  if (!need) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `"${row.name}" is not waiting on that any more. It was answered or it timed out.`,
    );
  }
  if (need.answerable !== "here") {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      `Answer "${row.name}" in its own window. Conveno can't answer this one.`,
    );
  }
  checkAnswer(need, p.answer);
  const at = daemon.iso();
  const key = keyOf(row.id, need.id);
  daemon.needAnswers.set(key, {
    answer: p.answer,
    at,
    untilMs: daemon.now().getTime() + NEED_ANSWER_TTL_MS,
    request: requestOf(need),
  });
  const left = needsOf(daemon, row.id).filter((n) => n.id !== need.id);
  if (left.length > 0) daemon.needs.set(row.id, left);
  else daemon.needs.delete(row.id);
  wakeWaiters(daemon, key, { outcome: "answered", answer: p.answer, answeredAt: at });
  settleAskForNeed(daemon, row.id, need, p.answer);
  emit(
    daemon,
    { event: "needs.answered", data: { sessionId: row.id, id: need.id, answer: p.answer } },
    row.id,
  );
  emitSession(daemon, row.id, "updated");
  return { ok: true as const };
}

function checkAnswer(need: NeedsYou, a: NeedAnswer): void {
  if (a.optionId !== undefined && !need.options?.some((o) => o.id === a.optionId)) {
    throw new ConvenoError(RpcErrorCode.InvalidParams, "That is not one of the choices.");
  }
  if (a.text !== undefined && !need.allowText) {
    throw new ConvenoError(RpcErrorCode.InvalidParams, "Pick one of the choices for this one.");
  }
}

/** An adapter waits for the person's answer to one of its needs. */
export function needsWait(daemon: Daemon, p: IpcParams<"needs.wait">): Promise<WaitResult> {
  requireSession(daemon, p.sessionId);
  pruneAnswers(daemon);
  const key = keyOf(p.sessionId, p.id);
  const done = daemon.needAnswers.get(key);
  if (done) {
    return Promise.resolve({ outcome: "answered", answer: done.answer, answeredAt: done.at });
  }
  if (!needsOf(daemon, p.sessionId).some((n) => n.id === p.id)) {
    return Promise.resolve({ outcome: "cleared" });
  }
  return new Promise((resolve) => {
    const set = daemon.needWaiters.get(key) ?? new Set();
    const w = {
      resolve,
      timer: setTimeout(() => {
        set.delete(w);
        if (set.size === 0) daemon.needWaiters.delete(key);
        resolve({ outcome: "timeout" });
      }, p.timeoutMs),
    };
    w.timer.unref();
    set.add(w);
    daemon.needWaiters.set(key, set);
  });
}

/** The session went offline or was removed: its needs end, and their waiters stop. */
export function forgetNeeds(daemon: Daemon, sessionId: SessionId | string): void {
  dropNeeds(daemon, sessionId);
  for (const k of daemon.needAnswers.keys()) {
    if (k.startsWith(`${sessionId}/`)) daemon.needAnswers.delete(k);
  }
}
