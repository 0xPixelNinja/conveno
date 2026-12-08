import { cliDescriptor, resolveRecipient } from "@conveno/core";
import {
  type IpcParams,
  LEAD_ALIAS,
  type Message,
  newMessageId,
  type SessionId,
} from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Daemon } from "./context.js";
import { DAEMON_SENDER_ID } from "./context.js";
import { emitMessage } from "./events.js";
import { namedOf, requireOnline, resolveId } from "./sessions.js";

/** Sessions one session may wait on at once. */
const MAX_WATCHES_PER_SESSION = 20;

/** Add or remove one watch, in memory and in the store (watches survive a daemon restart). */
export function setWatch(daemon: Daemon, target: string, watcher: string, on: boolean): void {
  const set = daemon.doneWatch.get(target) ?? new Set<string>();
  if (on) set.add(watcher);
  else set.delete(watcher);
  if (set.size > 0) daemon.doneWatch.set(target, set);
  else daemon.doneWatch.delete(target);
  daemon.store.saveWatch(target, watcher, on);
}

/** The watches kept in the store, after a daemon restart. */
export function restoreWatches(daemon: Daemon): void {
  for (const { target, watcher } of daemon.store.allWatches()) {
    const set = daemon.doneWatch.get(target) ?? new Set<string>();
    set.add(watcher);
    daemon.doneWatch.set(target, set);
  }
}

export function notifyWhenDone(daemon: Daemon, p: IpcParams<"session.notifyWhenDone">) {
  const me = requireOnline(daemon, p.sessionId);
  const target = resolveRecipient(
    p.target,
    namedOf(daemon.store.allSessions()),
    daemon.store.holder(),
    me.id,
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
  setWatch(daemon, row.id, me.id, true);
  return { target: named, done: false };
}

/** Has `from` sent `to` a message that no turn of `to` has shown yet? */
function hasPendingFrom(daemon: Daemon, from: string, to: string): boolean {
  return daemon.store
    .entries(to as SessionId, { states: ["queued", "delivered"] })
    .some((e) => e.message.from === from && e.message.kind !== "system" && e.outcome !== "refused");
}

/**
 * `target` finished (its turn ended with nothing more, or its host went away for good): each
 * session that asked gets one `session.done` notice, which wakes it. A watcher that is away or
 * offline gets it too: it is kept in its mailbox. The notice carries the hops of the chain that just
 * ended, so the loop guard still counts it. A notice to the lead about one of its helpers is
 * addressed to `lead`, so it moves with the role in a swap.
 */
export function targetDone(
  daemon: Daemon,
  target: SessionRow,
  how: "finished" | "offline",
  /** Got the target's result for this turn already, which says the same and more. */
  skip?: SessionId,
): void {
  const watchers = [...(daemon.doneWatch.get(target.id) ?? [])].filter((w) => w !== skip);
  forgetTarget(daemon, target.id);
  if (watchers.length === 0) return;
  const who = `${cliDescriptor(target.cli)?.name ?? target.cli} (${target.name})`;
  const detail =
    how === "finished"
      ? `${who} finished. Check its messages or ask it for a report.`
      : `${who} went offline before it finished.`;
  const at = daemon.iso();
  const holder = daemon.store.holder();
  for (const watcher of watchers) {
    const w = daemon.store.getSession(watcher);
    if (!w || w.retiredAt !== undefined) continue;
    const viaLead = watcher === holder && target.reportsTo === watcher;
    const m = {
      id: newMessageId(),
      from: DAEMON_SENDER_ID,
      to: viaLead ? LEAD_ALIAS : watcher,
      kind: "system",
      body: { event: "session.done", detail },
      urgent: false,
      createdAt: at,
    } as Message;
    daemon.store.insertMessage(m, watcher as SessionId, at, target.turnHops);
    emitMessage(daemon, m, watcher as SessionId);
  }
}

/** A session ended or was removed: it waits on nobody any more. */
export function forgetWatcher(daemon: Daemon, watcher: string): void {
  for (const [t, set] of [...daemon.doneWatch])
    if (set.has(watcher)) setWatch(daemon, t, watcher, false);
}

/** Nobody waits on `target` any more. */
export function forgetTarget(daemon: Daemon, target: string): void {
  for (const w of [...(daemon.doneWatch.get(target) ?? [])]) setWatch(daemon, target, w, false);
}

/**
 * A background helper's host has a note about the helper for the session it reports to (a model
 * it could not set, tool calls that were not allowed, a failed prompt, a stop). Posted as a daemon
 * notice that wakes that session, never as a message from the helper: a result counts the helper's
 * own messages, and a note is not one. A note to the lead is addressed to `lead`, so it moves with
 * the role in a swap.
 */
export function helperNote(daemon: Daemon, p: IpcParams<"session.note">): { sent: boolean } {
  const me = requireOnline(daemon, p.sessionId);
  const ref = me.reportsTo ?? me.spawnedBy;
  // Follows a merge, as `@reports-to` does.
  const to = ref === undefined ? undefined : resolveId(daemon, ref);
  if (!to || to.retiredAt !== undefined || to.id === me.id) return { sent: false };
  const at = daemon.iso();
  const m = {
    id: newMessageId(),
    from: DAEMON_SENDER_ID,
    to: to.id === daemon.store.holder() ? LEAD_ALIAS : to.id,
    kind: "system",
    body: { event: "helper.note", detail: p.text },
    urgent: false,
    createdAt: at,
  } as Message;
  daemon.store.insertMessage(m, to.id, at, me.status === "busy" ? me.turnHops : 0);
  emitMessage(daemon, m, to.id);
  return { sent: true };
}
