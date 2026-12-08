import { cliDescriptor, resolveRecipient } from "@conveno/core";
import { type IpcParams, type Message, newMessageId, type SessionId } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Daemon } from "./context.js";
import { DAEMON_SENDER_ID } from "./context.js";
import { emitMessage } from "./events.js";
import { namedOf, requireOnline } from "./sessions.js";

/** Sessions one session may wait on at once. */
const MAX_WATCHES_PER_SESSION = 20;

export function notifyWhenDone(daemon: Daemon, p: IpcParams<"session.notifyWhenDone">) {
  const me = requireOnline(daemon, p.sessionId);
  const target = resolveRecipient(
    p.target,
    namedOf(daemon.store.allSessions()),
    daemon.store.holder(),
  );
  const row = daemon.store.getSession(target.id) as SessionRow;
  const named = { id: row.id, name: row.name };
  if (row.id === me.id || row.status === "offline") return { target: named, done: true };
  // Idle is only "done" when nothing from the caller is still on its way to the target: a message
  // that is queued, handed over but not yet shown (delivered, held, unknown) has not started a
  // turn yet, so the target looks idle for a moment before it starts the work.
  if (row.status !== "busy" && !hasPendingFrom(daemon, me.id, row.id)) {
    return { target: named, done: true };
  }
  let mine = 0;
  for (const set of daemon.doneWatch.values()) if (set.has(me.id)) mine++;
  const set = daemon.doneWatch.get(row.id) ?? new Set<string>();
  if (!set.has(me.id) && mine >= MAX_WATCHES_PER_SESSION) {
    // Plenty: the oldest watches are the least useful, but a refusal is clearer than dropping one.
    return { target: named, done: false };
  }
  set.add(me.id);
  daemon.doneWatch.set(row.id, set);
  return { target: named, done: false };
}

/** Has `from` sent `to` a message that no turn of `to` has shown yet? */
function hasPendingFrom(daemon: Daemon, from: string, to: string): boolean {
  return daemon.store
    .entries(to as SessionId, { states: ["queued", "delivered"] })
    .some((e) => e.message.from === from && e.message.kind !== "system" && e.outcome !== "refused");
}

/**
 * `target` finished (its turn ended with nothing more, or it went offline): each session that
 * asked gets one `session.done` notice, which wakes it. The notice carries the hops of the chain
 * that just ended, so the loop guard still counts it.
 */
export function targetDone(daemon: Daemon, target: SessionRow, how: "finished" | "offline"): void {
  const set = daemon.doneWatch.get(target.id);
  if (!set) return;
  daemon.doneWatch.delete(target.id);
  const who = `${cliDescriptor(target.cli)?.name ?? target.cli} (${target.name})`;
  const detail =
    how === "finished"
      ? `${who} finished. Check its messages or ask it for a report.`
      : `${who} went offline before it finished.`;
  const at = daemon.iso();
  for (const watcher of set) {
    const w = daemon.store.getSession(watcher);
    if (!w || w.status === "offline") continue;
    const m = {
      id: newMessageId(),
      from: DAEMON_SENDER_ID,
      to: watcher,
      kind: "system",
      body: { event: "session.done", detail },
      urgent: false,
      createdAt: at,
    } as Message;
    daemon.store.insertMessage(m, watcher as SessionId, at, target.turnHops);
    emitMessage(daemon, m, watcher as SessionId);
  }
}

/** A session left: it waits on nobody any more. */
export function forgetWatcher(daemon: Daemon, watcher: string): void {
  for (const [t, set] of daemon.doneWatch) {
    set.delete(watcher);
    if (set.size === 0) daemon.doneWatch.delete(t);
  }
}
