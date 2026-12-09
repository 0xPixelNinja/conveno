import { randomBytes } from "node:crypto";
import { ConvenoError, cliDescriptor } from "@conveno/core";
import {
  type IpcParams,
  type IpcResult,
  LEAD_ALIAS,
  type Message,
  NEED_IN_WINDOW_MAX,
  NEEDS_MAX_PER_SESSION,
  type NeedAnswer,
  type NeedClearReason,
  NeedsYou,
  newMessageId,
  RpcErrorCode,
  type SessionId,
  sanitizeLine,
} from "@conveno/protocol";
import { type Conn, DAEMON_SENDER_ID, type Daemon } from "./context.js";
import { emit, emitMessage, emitSession } from "./events.js";
import { requireCli, requireMcp } from "./ipc.js";
import { orchestratorNow } from "./lead.js";
import { settleAskForNeed, settleAsksWithoutNeed } from "./permissions.js";
import { requireOnline, requireSession, resolveId } from "./sessions.js";

/**
 * How long an answer nobody has picked up yet stays available to `needs.wait`: only the gap while
 * an adapter re-asks. An answer applies to the one request it answered and is gone once handed
 * over, so a later identical request is a new need.
 */
export const NEED_ANSWER_TTL_MS = 30_000;

type WaitResult = IpcResult<"needs.wait">;

const keyOf = (sessionId: string, id: string) => `${sessionId}/${id}`;

/** Keep the open needs of a session in the store too, so a daemon restart does not lose them. */
function persist(daemon: Daemon, sessionId: string): void {
  daemon.store.saveNeeds(sessionId, daemon.needs.get(sessionId) ?? []);
}

/**
 * The needs kept in the store, after a daemon restart. A permission request's need is left out:
 * the request itself lived in the old daemon, and its helper asks again. So is an expired one.
 */
export function restoreNeeds(daemon: Daemon): void {
  const nowMs = daemon.now().getTime();
  const gone = new Set<string>();
  for (const { sessionId, json } of daemon.store.allNeeds()) {
    let need: NeedsYou;
    try {
      need = NeedsYou.parse(JSON.parse(json));
    } catch {
      gone.add(sessionId);
      continue;
    }
    const expired = need.expiresAt !== undefined && Date.parse(need.expiresAt) <= nowMs;
    if (need.id.startsWith("ask-") || expired) {
      gone.add(sessionId);
      continue;
    }
    daemon.needs.set(sessionId, [...(daemon.needs.get(sessionId) ?? []), need]);
  }
  for (const id of gone) persist(daemon, id);
}

/** The open needs of a session, oldest first. */
export function needsOf(daemon: Daemon, sessionId: string): NeedsYou[] {
  return daemon.needs.get(sessionId) ?? [];
}

function pruneAnswers(daemon: Daemon): void {
  const nowMs = daemon.now().getTime();
  for (const [k, a] of daemon.needAnswers) if (a.untilMs <= nowMs) daemon.needAnswers.delete(k);
}

function wakeWaiters(daemon: Daemon, key: string, result: WaitResult): number {
  const set = daemon.needWaiters.get(key);
  if (!set) return 0;
  daemon.needWaiters.delete(key);
  let owners = 0;
  for (const w of set) {
    clearTimeout(w.timer);
    w.resolve(result);
    if (!w.peek) owners += 1;
  }
  return owners;
}

/** The id Claude's adapter gives an MCP elicitation form (see adapters/claude/src/needs.ts). */
const CLAUDE_ELICITATION_NEED_ID = "cc-elicitation";

/**
 * What Codex's background server reports while Conveno's own form is open in the window: its MCP
 * elicitation shows as "waiting on approval" (`codex-approval`, see observe.ts), the same flag a
 * real command or patch approval sets, so the two cannot be told apart. While Conveno's box is
 * open the wait is the box, not a need.
 */
const CODEX_BOX_NEED_IDS = new Set(["codex-approval", "codex-question"]);

const isOwnBoxNeed = (id: string): boolean =>
  id === CLAUDE_ELICITATION_NEED_ID || CODEX_BOX_NEED_IDS.has(id);

/** Is one of Conveno's question boxes (`show_need`) open in this session's window? */
const boxOpenIn = (daemon: Daemon, id: string): boolean =>
  [...daemon.presentations.values()].some((p) => p.asker === id && !p.conn.socket.destroyed);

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
  // A replaced need keeps where it was routed. A new one goes to a lead's window, unless the lead
  // answers for its helpers itself (`noLeadNotice`).
  const askIn =
    old >= 0
      ? (list[old] as NeedsYou).askIn
      : opts.noLeadNotice
        ? undefined
        : askerFor(daemon, row);
  const need: NeedsYou = {
    ...rest,
    id,
    ...(tool !== undefined ? { tool: sanitizeLine(tool) } : {}),
    since: old >= 0 ? (list[old] as NeedsYou).since : at,
    ...(askIn !== undefined ? { askIn } : {}),
  };
  // Claude's "needs your input" and Codex's "waiting for permission" for Conveno's own question box
  // (show_need) are not needs: answer the call but keep nothing.
  if (old < 0 && isOwnBoxNeed(need.id) && boxOpenIn(daemon, row.id)) {
    return { need };
  }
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
  persist(daemon, row.id);
  emitSession(daemon, row.id, "updated");
  if (old < 0 && !opts.noLeadNotice) {
    if (askIn !== undefined) tellAsker(daemon, row, need, askIn);
    else tellLead(daemon, row, need);
  }
  return { need };
}

/** Can `id` show a question box for `helper`'s need: online, not the helper, and its host can. */
function canAsk(daemon: Daemon, id: string | null | undefined, helper: string): id is SessionId {
  if (!id || id === helper || !daemon.forms.has(id)) return false;
  // A session a limit stopped cannot be woken to show the box: the need stays on Conveno's screen.
  if (daemon.wakeStopped.has(id)) return false;
  const row = daemon.store.getSession(id);
  return row !== undefined && row.status !== "offline";
}

/**
 * Who gave `row` its work: the session behind its open task, or else the one that started it (a
 * background helper). A session nobody gave work to and nobody started has none: its need is not
 * anyone else's business.
 */
function giverOf(daemon: Daemon, row: { id: string; spawnedBy?: string }): SessionId | undefined {
  const tasks = (daemon.openTasks.get(row.id) ?? []).filter((t) => t.closed !== true);
  const task = tasks[tasks.length - 1];
  if (task !== undefined) {
    const from = task.lead ?? orchestratorNow(daemon);
    if (from !== null) return from;
  }
  return row.spawnedBy === undefined ? undefined : resolveId(daemon, row.spawnedBy)?.id;
}

/**
 * Where a helper's new need is also asked: the session that gave it an open task, or that started
 * it, when its window can show a question box. Never the lead just for being the lead. Otherwise
 * only Conveno's screen and the session's own window.
 */
function askerFor(daemon: Daemon, row: { id: string; spawnedBy?: string }): SessionId | undefined {
  const from = giverOf(daemon, row);
  return canAsk(daemon, from, row.id) ? from : undefined;
}

/**
 * A lead swap: every open need routed to the old lead's window (a helper's, or a plain window's)
 * goes to the new lead's window when it can show a question box, and is unrouted otherwise
 * (Conveno's screen and the session's own window still show them). The old lead's open question
 * boxes end. `told` is the text of what the new lead was already told about by mail that moved
 * with the role, so those needs are not announced twice. Returns how many needs changed and the
 * ones the new lead is to be told about (`tellRerouted`, after the claim commits).
 */
export function rerouteNeeds(
  daemon: Daemon,
  old: string,
  next: string,
  told = "",
): { count: number; notify: Array<{ id: string; need: NeedsYou }> } {
  let count = 0;
  const notify: Array<{ id: string; need: NeedsYou }> = [];
  for (const [h, list] of [...daemon.needs]) {
    if (!list.some((n) => n.askIn === old)) continue;
    const to = canAsk(daemon, next, h) ? next : undefined;
    daemon.needs.set(
      h,
      list.map((n) => {
        if (n.askIn !== old) return n;
        count++;
        const { askIn: _old, ...rest } = n;
        if (to === undefined) return rest;
        const moved = { ...rest, askIn: to };
        if (!told.includes(noticeLine(moved))) notify.push({ id: h, need: moved });
        return moved;
      }),
    );
    for (const [k, pres] of daemon.presentations) {
      if (pres.helper === h && pres.asker === old) daemon.presentations.delete(k);
    }
    persist(daemon, h);
  }
  return { count, notify };
}

/** Tell the lead a swap gave the needs it can now show a question box for. */
export function tellRerouted(
  daemon: Daemon,
  notify: ReadonlyArray<{ id: string; need: NeedsYou }>,
): void {
  for (const { id, need } of notify) {
    const row = daemon.store.getSession(id);
    if (row && need.askIn !== undefined) tellAsker(daemon, row, need, need.askIn);
  }
}

/** The need on one line for a notice: `Bash: npm test`, at most 200 characters, ending a sentence. */
function noticeLine(need: NeedsYou): string {
  const tool = need.tool ? `${need.tool}: ` : "";
  const line = sanitizeLine(`${tool}${need.text}`).replace(/[:;,\s]+$/, "");
  const text = line.length > 200 ? `${line.slice(0, 197)}...` : line;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function sendNotice(daemon: Daemon, to: SessionId, detail: string): void {
  const at = daemon.iso();
  const m: Message = {
    id: newMessageId(),
    from: DAEMON_SENDER_ID,
    // To the lead it is addressed to `lead`, so it moves with the role in a swap.
    to: daemon.store.holder() === to ? LEAD_ALIAS : to,
    kind: "system",
    body: { event: "needs.you", detail },
    urgent: false,
    createdAt: at,
  };
  daemon.store.insertMessage(m, to, at);
  emitMessage(daemon, m, to);
}

/**
 * The note that wakes the session a need was routed to. It names the helper and the need, and
 * asks for `show_need`, which shows the person a question box. It never carries an answer.
 */
function tellAsker(
  daemon: Daemon,
  row: { id: string; name: string; cli: string },
  need: NeedsYou,
  askIn: SessionId,
): void {
  const who = `${cliDescriptor(row.cli)?.name ?? row.cli} (${row.name})`;
  const detail =
    need.answerable === "here"
      ? `${who} is waiting for the user: ${noticeLine(need)} Call show_need now so the user can answer it in this window. Don't answer it yourself.`
      : `${who} is asking the user in its own window: ${noticeLine(need)} The user answers there. Don't answer it yourself.`;
  sendNotice(daemon, askIn, detail);
}

/** What a need asks, to tell the same request set again from a new one under the same id. */
function requestOf(n: Pick<NeedsYou, "kind" | "text" | "tool" | "options">): string {
  return JSON.stringify([n.kind, n.text, n.tool ?? null, n.options?.map((o) => o.id) ?? null]);
}

/**
 * One notice to the lead when one of its own helpers (one it gave an open task, or started) starts waiting on the person. A session that is neither is not the
 * lead's business, and the notice would wake it for nothing. Addressed to `lead`, so it moves with the role in a swap; kept while the lead
 * is away.
 */
function tellLead(
  daemon: Daemon,
  row: { id: string; name: string; cli: string; spawnedBy?: string },
  need: NeedsYou,
): void {
  const lead = orchestratorNow(daemon);
  if (lead === null || lead === row.id) return;
  if (giverOf(daemon, row) !== lead) return;
  const who = cliDescriptor(row.cli)?.name ?? row.cli;
  sendNotice(
    daemon,
    lead,
    `${who} (${row.name}) is waiting for you: ${noticeLine(need)} Only the user can answer it, on Conveno's screen or in that window. Don't answer it yourself.`,
  );
}

/** Remove needs of a session (one, or all) and stop their waiters. Returns how many went. */
export function dropNeeds(
  daemon: Daemon,
  sessionId: string,
  id?: string,
  reason?: NeedClearReason,
): number {
  const list = needsOf(daemon, sessionId);
  const gone = id === undefined ? list : list.filter((n) => n.id === id);
  if (gone.length === 0) return 0;
  const left = list.filter((n) => !gone.includes(n));
  if (left.length > 0) daemon.needs.set(sessionId, left);
  else daemon.needs.delete(sessionId);
  persist(daemon, sessionId);
  for (const n of gone) {
    endPresentations(daemon, sessionId, n.id);
    wakeWaiters(daemon, keyOf(sessionId, n.id), {
      outcome: "cleared",
      ...(reason !== undefined ? { reason } : {}),
    });
  }
  return gone.length;
}

export function needsClear(daemon: Daemon, p: IpcParams<"needs.clear">) {
  requireSession(daemon, p.sessionId);
  const cleared = dropNeeds(daemon, p.sessionId, p.id, p.reason);
  // The request is over (its tool ran or was refused): an answer nobody picked up goes with it.
  for (const k of [...daemon.needAnswers.keys()]) {
    if (p.id === undefined ? k.startsWith(`${p.sessionId}/`) : k === keyOf(p.sessionId, p.id)) {
      daemon.needAnswers.delete(k);
    }
  }
  // A permission request whose need the adapter took away has no one left to answer it.
  settleAsksWithoutNeed(daemon, p.sessionId, p.id);
  if (cleared > 0) emitSession(daemon, p.sessionId, "updated");
  return { cleared };
}

/** The person answers, on Conveno's screen or in the question box in a lead's window. */
export function needsAnswer(daemon: Daemon, conn: Conn, p: IpcParams<"needs.answer">) {
  if (p.via === "tui") requireCli(conn, "answer for the person");
  else requireMcp(conn, "answer from a question box");
  const row = requireSession(daemon, p.sessionId);
  const need = needsOf(daemon, row.id).find((n) => n.id === p.id);
  if (!need) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `"${row.name}" is not waiting on that any more. It was answered or it timed out.`,
    );
  }
  let answeredIn: string | undefined;
  if (p.via === "lead-form") {
    // Only the box this connection opened for this need, still open, and once.
    const pres = p.presentationId ? daemon.presentations.get(p.presentationId) : undefined;
    // The question is still open but its box is not known here: Conveno restarted (boxes are kept
    // in memory) or the window reconnected. The box must be shown again, not taken as answered.
    if (!pres && p.presentationId) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        "Conveno lost that question box. The answer was not used. The question is still open.",
        "box_lost",
      );
    }
    if (
      !pres ||
      pres.conn !== conn ||
      pres.helper !== row.id ||
      pres.needId !== need.id ||
      need.askIn !== pres.asker
    ) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        "That question box is closed. The answer was not used.",
      );
    }
    answeredIn = pres.asker;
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
  endPresentations(daemon, row.id, need.id);
  daemon.needAnswers.set(key, {
    answer: p.answer,
    at,
    untilMs: daemon.now().getTime() + NEED_ANSWER_TTL_MS,
    request: requestOf(need),
  });
  const left = needsOf(daemon, row.id).filter((n) => n.id !== need.id);
  if (left.length > 0) daemon.needs.set(row.id, left);
  else daemon.needs.delete(row.id);
  persist(daemon, row.id);
  // Handed to a waiter that owns the request: this request is done, nothing stays to answer the next one.
  if (wakeWaiters(daemon, key, { outcome: "answered", answer: p.answer, answeredAt: at }) > 0) {
    daemon.needAnswers.delete(key);
  }
  settleAskForNeed(daemon, row.id, need, p.answer);
  emit(
    daemon,
    {
      event: "needs.answered",
      data: {
        sessionId: row.id,
        id: need.id,
        answer: p.answer,
        via: p.via,
        ...(answeredIn !== undefined ? { answeredIn: answeredIn as SessionId } : {}),
      },
    },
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
    if (p.peek !== true) daemon.needAnswers.delete(key);
    return Promise.resolve({ outcome: "answered", answer: done.answer, answeredAt: done.at });
  }
  if (!needsOf(daemon, p.sessionId).some((n) => n.id === p.id)) {
    return Promise.resolve({ outcome: "cleared" });
  }
  return new Promise((resolve) => {
    const set = daemon.needWaiters.get(key) ?? new Set();
    const w = {
      peek: p.peek === true,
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

/** End every question box that shows need `id` of `helper`. */
function endPresentations(daemon: Daemon, helper: string, id: string): void {
  for (const [k, pres] of daemon.presentations) {
    if (pres.helper === helper && pres.needId === id) daemon.presentations.delete(k);
  }
}

/** A connection closed: the question boxes it showed end, and their needs can be shown again. */
export function releaseConn(daemon: Daemon, conn: Conn): void {
  for (const [k, pres] of daemon.presentations)
    if (pres.conn === conn) daemon.presentations.delete(k);
}

/** The MCP server says whether its window can show question boxes (register and heartbeat). */
export function setForms(daemon: Daemon, sessionId: string, on: boolean): void {
  if (on) daemon.forms.add(sessionId);
  else daemon.forms.delete(sessionId);
}

const askerOf = (daemon: Daemon, id: string) => {
  const r = daemon.store.getSession(id);
  return r ? { sessionId: r.id, name: r.name, cli: r.cli } : undefined;
};

/** A lead's MCP server asks for the next need to show the person as a question box. */
export function needsPresent(daemon: Daemon, conn: Conn, p: IpcParams<"needs.present">) {
  requireMcp(conn, "show a question box");
  requireOnline(daemon, p.sessionId);
  for (const [k, pres] of daemon.presentations) {
    if (pres.conn.socket.destroyed) daemon.presentations.delete(k);
  }
  const shown = new Set([...daemon.presentations.values()].map((x) => keyOf(x.helper, x.needId)));
  let next: { helper: string; need: NeedsYou } | undefined;
  const inWindow = new Map<string, NonNullable<ReturnType<typeof askerOf>>>();
  for (const [helper, list] of daemon.needs) {
    if (p.from !== undefined && helper !== p.from) continue;
    // A session whose row is gone has no one to show: the next oldest need is shown instead.
    if (!daemon.store.getSession(helper)) continue;
    for (const need of list) {
      if (need.askIn !== p.sessionId || (p.id !== undefined && need.id !== p.id)) continue;
      // A need with nothing to pick or type can only be answered in its own window.
      const boxable = (need.options?.length ?? 0) > 0 || need.allowText;
      if (need.answerable !== "here" || !boxable) {
        const who = askerOf(daemon, helper);
        if (who && inWindow.size < NEED_IN_WINDOW_MAX) inWindow.set(helper, who);
        continue;
      }
      if (shown.has(keyOf(helper, need.id))) continue;
      if (!next || need.since < next.need.since) next = { helper, need };
    }
  }
  const from = next ? askerOf(daemon, next.helper) : undefined;
  if (!next || !from) return { inWindow: [...inWindow.values()] };
  const id = randomBytes(18).toString("base64url");
  daemon.presentations.set(id, {
    conn,
    asker: p.sessionId,
    helper: next.helper,
    needId: next.need.id,
  });
  return { presentation: { id, from, need: next.need }, inWindow: [...inWindow.values()] };
}

/** The question box closed without an answer: the need stays open everywhere else. */
export function needsRelease(daemon: Daemon, conn: Conn, p: IpcParams<"needs.release">) {
  const pres = daemon.presentations.get(p.presentationId);
  if (!pres || pres.conn !== conn || pres.asker !== p.sessionId) return { released: false };
  daemon.presentations.delete(p.presentationId);
  return { released: true };
}

/**
 * A merge folds `from` into `into`: its own open needs, the needs routed to its window, the
 * question boxes it shows or is asked about, the answers not picked up yet and the adapters
 * waiting on them, and whether its window shows question boxes, all go to `into`.
 */
export function moveNeeds(daemon: Daemon, from: string, into: string): void {
  const own = daemon.needs.get(from);
  if (own && own.length > 0) {
    const kept = daemon.needs.get(into) ?? [];
    const ids = new Set(kept.map((n) => n.id));
    daemon.needs.set(into, [...kept, ...own.filter((n) => !ids.has(n.id))]);
    persist(daemon, into);
  }
  if (own) {
    daemon.needs.delete(from);
    persist(daemon, from);
  }
  for (const [h, list] of [...daemon.needs]) {
    if (!list.some((n) => n.askIn === from)) continue;
    daemon.needs.set(
      h,
      list.map((n) => (n.askIn === from ? { ...n, askIn: into as SessionId } : n)),
    );
    persist(daemon, h);
  }
  for (const pres of daemon.presentations.values()) {
    if (pres.asker === from) pres.asker = into;
    if (pres.helper === from) pres.helper = into;
  }
  for (const map of [daemon.needAnswers, daemon.needWaiters] as Map<string, unknown>[]) {
    for (const [k, v] of [...map]) {
      if (!k.startsWith(`${from}/`)) continue;
      map.delete(k);
      const to = keyOf(into, k.slice(from.length + 1));
      if (!map.has(to)) map.set(to, v);
    }
  }
  if (daemon.forms.delete(from)) daemon.forms.add(into);
}

/** The session went offline or was removed: its needs end, and their waiters stop. */
export function forgetNeeds(
  daemon: Daemon,
  sessionId: SessionId | string,
  opts: { keepForms?: boolean } = {},
): void {
  dropNeeds(daemon, sessionId);
  // Its window can no longer show question boxes. A session that only went offline keeps what its
  // window could do: Codex starts its MCP server on the first Conveno tool call, so a resumed
  // window says nothing until the lead's first call, and the note that asks for `show_need` is
  // what makes that call. A session that is gone for good, or one that ended, forgets it.
  if (!opts.keepForms) daemon.forms.delete(sessionId);
  for (const [k, pres] of daemon.presentations) {
    if (pres.asker === sessionId) daemon.presentations.delete(k);
  }
  for (const k of daemon.needAnswers.keys()) {
    if (k.startsWith(`${sessionId}/`)) daemon.needAnswers.delete(k);
  }
}
