import { writeFileSync } from "node:fs";
import {
  advanceEntry,
  autoCandidates,
  ConvenoError,
  finishedNoteText,
  spawnRecordOfSession,
  spawnRecordPath,
  stopRequestPath,
} from "@conveno/core";
import {
  clipUnits,
  FINAL_TEXT_MAX_CHARS,
  type IpcParams,
  type IpcResult,
  type Message,
  type MessageId,
  newMessageId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  RpcErrorCode,
  SessionId,
  TURN_FAILED,
  TurnOutcome,
} from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Conn, Daemon } from "./context.js";
import { refuseWoken } from "./delivery.js";
import { emitMessage } from "./events.js";
import { requireCli } from "./ipc.js";
import { MAX_UNREAD_PER_SESSION } from "./messaging.js";
import { openStarterOf } from "./needs.js";
import { depart, isRetired, requireSession, resolveId } from "./sessions.js";

/** A background session with no window, run over ACP. */
const isHelper = (r: Pick<SessionRow, "deliveryTier">): boolean => r.deliveryTier === "acp";

/** The session that started `row`, following merges. Undefined when the person started it. */
function starterOf(daemon: Daemon, row: SessionRow): SessionRow | undefined {
  return row.spawnedBy === undefined ? undefined : resolveId(daemon, row.spawnedBy);
}

/**
 * A session started with a task as its first prompt (`session.register`'s `firstTask`): keep the
 * task as a message from its starter (or the person) in its mailbox, already read, so the app has
 * a record of it.
 */
export function recordFirstTask(daemon: Daemon, row: SessionRow, text: string): void {
  const starter = starterOf(daemon, row);
  const at = daemon.iso();
  const m = {
    id: newMessageId(),
    from: starter?.id ?? OWNER_SESSION_ID,
    to: row.id,
    kind: "text",
    body: { text },
    urgent: false,
    createdAt: at,
    fromName: starter?.name ?? OWNER_ALIAS,
    ...(starter ? { fromCli: starter.cli } : {}),
    quiet: true,
  } as Message;
  daemon.store.tx(() => {
    daemon.store.insertMessage(m, row.id, at);
    for (const e of daemon.store.entries(row.id, { ids: [m.id] })) {
      daemon.store.saveEntry(row.id, advanceEntry(e, "read", at));
    }
  });
}

/** Keep a helper's whole last answer, for `helper.lastAnswer`. */
export function keepAnswer(
  daemon: Daemon,
  row: SessionRow,
  p: Pick<IpcParams<"turn.end">, "outcome" | "finalText">,
): void {
  if (!isHelper(row) || p.outcome === undefined) return;
  const text = clipUnits(p.finalText ?? "", FINAL_TEXT_MAX_CHARS);
  daemon.store.saveAnswer(row.id, JSON.stringify({ text, outcome: p.outcome, at: daemon.iso() }));
}

/**
 * A helper went idle at the end of a turn: its starter gets one short note with the end of its
 * last answer, once per idle. Nothing when the person started it, when it is being stopped, or
 * when the starter ended or its mailbox is full. Returns the starter that got the note.
 */
export function postFinished(
  daemon: Daemon,
  row: SessionRow,
  p: Pick<IpcParams<"turn.end">, "outcome" | "finalText">,
): SessionId | undefined {
  if (!isHelper(row) || p.outcome === undefined) return undefined;
  if (daemon.finishedSent.has(row.id) || daemon.stoppingHelpers.has(row.id)) return undefined;
  const starter = starterOf(daemon, row);
  if (!starter || isRetired(starter) || starter.id === row.id) return undefined;
  if (!sendFinished(daemon, row, starter.id, p.outcome, p.finalText)) return undefined;
  daemon.finishedSent.add(row.id);
  return starter.id;
}

/**
 * A turn that messages woke failed: each session that sent one gets a finished note with the
 * reason, as a helper's starter does. A helper's starter already gets its own note. The person
 * has no inbox: their messages are refused with the reason, which the app and `conveno` show as
 * the message's state. Runs before the turn end marks the woken messages read.
 */
export function postFailedWake(
  daemon: Daemon,
  row: SessionRow,
  p: Pick<IpcParams<"turn.end">, "outcome" | "finalText">,
  woken: readonly string[],
): void {
  if (p.outcome !== "failed" || isHelper(row) || woken.length === 0) return;
  const entries = daemon.store.entries(row.id, { ids: woken as MessageId[] });
  const owners = entries.filter((e) => e.message.from === OWNER_SESSION_ID);
  refuseWoken(
    daemon,
    row.id,
    owners.map((e) => e.message.id),
    failedDetail(p.finalText),
  );
  const senders = new Set(entries.map((e) => e.message.from));
  for (const from of senders) {
    const to = daemon.store.getSession(from);
    if (!to || isRetired(to) || to.id === row.id) continue;
    sendFinished(daemon, row, to.id, p.outcome, p.finalText);
  }
}

/** A message state's reason for a failed turn, on one line and within its 200 characters. */
function failedDetail(reason: string | undefined): string {
  const flat = (reason ?? "").replace(/\s+/g, " ").trim();
  if (flat === "") return TURN_FAILED;
  const text = `${TURN_FAILED}: ${flat}`;
  return text.length > 200 ? `${clipUnits(text, 197)}...` : text;
}

/** One finished note from `row` to `to`. False when `to`'s mailbox is full. */
function sendFinished(
  daemon: Daemon,
  row: SessionRow,
  to: SessionId,
  outcome: TurnOutcome,
  finalText: string | undefined,
): boolean {
  if (daemon.store.unreadCount(to) >= MAX_UNREAD_PER_SESSION) return false;
  const note = finishedNoteText(row.name, finalText ?? "", outcome);
  const at = daemon.iso();
  const m = {
    id: newMessageId(),
    from: row.id,
    to,
    kind: "text",
    body: { text: note.text },
    urgent: false,
    createdAt: at,
    fromName: row.name,
    fromCli: row.cli,
    finished: {
      outcome,
      ...(note.cut ? { cut: true as const } : {}),
      ...(note.noText ? { noText: true as const } : {}),
    },
  } as Message;
  daemon.store.insertMessage(m, to, at, row.turnHops);
  emitMessage(daemon, m, to);
  return true;
}

/**
 * Ask a helper to stop. Its host is told through the same stop file `conveno stop` writes: it ends
 * a running turn and leaves, which retires the row. A helper with no spawn record here is retired
 * at once; its host learns that on its next call. False when it was already offline.
 */
function stopHelper(daemon: Daemon, row: SessionRow): boolean {
  if (isRetired(row) || row.status === "offline") return false;
  daemon.stoppingHelpers.add(row.id);
  const dir = daemon.hostAt?.dataDir;
  const rec = dir === undefined ? undefined : spawnRecordOfSession(dir, row.id);
  if (dir !== undefined && rec !== undefined) {
    try {
      writeFileSync(stopRequestPath(spawnRecordPath(dir, rec.name)), "", { mode: 0o600 });
      return true;
    } catch (e) {
      daemon.log.error(`could not ask helper ${row.name} to stop`, e);
    }
  }
  depart(daemon, row.id, "unregistered", { retire: true });
  return true;
}

/**
 * Helpers whose starter closed stop once they are idle with nothing waiting. A busy one is checked
 * again at its next idle. A stopped helper is a closed starter for its own helpers once it is gone.
 */
export function stopOrphanedHelpers(daemon: Daemon): void {
  for (const { id } of daemon.store.allSessions()) {
    const row = daemon.store.getSession(id);
    if (!row || !isHelper(row) || row.spawnedBy === undefined) continue;
    if (isRetired(row) || row.status === "offline" || daemon.stoppingHelpers.has(row.id)) continue;
    if (openStarterOf(daemon, row) !== undefined) continue;
    if (!isIdle(daemon, row)) continue;
    stopHelper(daemon, row);
  }
}

function isIdle(daemon: Daemon, row: SessionRow): boolean {
  if (row.status !== "idle" || daemon.woken.has(row.id)) return false;
  return autoCandidates(daemon.store.entries(row.id, { states: ["queued"] }), row.id).length === 0;
}

/** The local session `target` names: an id (following merges), else the newest of that name. */
function findLocal(daemon: Daemon, target: string): SessionRow | undefined {
  if (SessionId.safeParse(target).success) {
    const row = resolveId(daemon, target);
    if (row) return row;
  }
  const named = daemon.store.allSessions().filter((r) => r.name === target);
  return (
    named.findLast((r) => !isRetired(r) && r.status !== "offline") ??
    named.findLast((r) => !isRetired(r)) ??
    named.at(-1)
  );
}

export function helperStop(
  daemon: Daemon,
  conn: Conn,
  p: IpcParams<"helper.stop">,
): IpcResult<"helper.stop"> {
  const client = conn.client;
  if (client !== "cli" && client !== "mcp") {
    throw new ConvenoError(
      RpcErrorCode.Unauthorized,
      "Only a session's MCP server or the conveno command and app can stop a helper.",
    );
  }
  const caller = client === "mcp" ? callerOf(daemon, p.sessionId) : undefined;
  const row = findLocal(daemon, p.target);
  if (!row) {
    if (client === "cli" && daemon.relay?.resolveRemote(p.target)) {
      throw new ConvenoError(
        RpcErrorCode.InvalidParams,
        "That one is on another computer. Stop it there.",
      );
    }
    throw new ConvenoError(RpcErrorCode.NotFound, `No session named ${p.target}.`);
  }
  if (caller !== undefined) {
    if (!isHelper(row) || starterOf(daemon, row)?.id !== caller.id) {
      throw new ConvenoError(
        RpcErrorCode.PermissionRequired,
        `${row.name} isn't a helper you started. The user can stop it in Conveno.`,
      );
    }
  } else if (!isHelper(row)) {
    throw new ConvenoError(
      RpcErrorCode.InvalidParams,
      "That one runs in its own window. Close the window to stop it.",
    );
  }
  const stopped = stopHelper(daemon, row);
  return { target: { id: row.id, name: row.name }, stopped };
}

function callerOf(daemon: Daemon, id: SessionId | undefined): SessionRow {
  if (id === undefined) {
    throw new ConvenoError(RpcErrorCode.InvalidParams, "Give the session that asks to stop it.");
  }
  return resolveId(daemon, id) ?? requireSession(daemon, id);
}

export function helperLastAnswer(
  daemon: Daemon,
  conn: Conn,
  p: IpcParams<"helper.lastAnswer">,
): IpcResult<"helper.lastAnswer"> {
  requireCli(conn, "read a helper's last answer");
  const json = daemon.store.answerOf(p.sessionId);
  if (json === undefined) return {};
  try {
    const raw = JSON.parse(json) as { text?: unknown; outcome?: unknown; at?: unknown };
    const outcome = TurnOutcome.safeParse(raw.outcome);
    if (typeof raw.text !== "string" || typeof raw.at !== "string" || !outcome.success) return {};
    return { answer: { text: raw.text, outcome: outcome.data, at: raw.at } };
  } catch {
    return {};
  }
}
