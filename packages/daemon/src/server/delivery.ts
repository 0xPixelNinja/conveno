import { deliveryStateOf, type MailboxEntry, reportEntries } from "@conveno/core";
import {
  type IpcParams,
  type MessageId,
  type MessageStatus,
  OWNER_SESSION_ID,
  type ReportedDeliveryState,
  type SessionId,
} from "@conveno/protocol";
import type { Conn, Daemon } from "./context.js";
import { DAEMON_SENDER_ID } from "./context.js";
import { emit, emitSession } from "./events.js";
import { requireCli } from "./ipc.js";
import { requireSession } from "./sessions.js";

/**
 * Record what happened to messages handed to `recipient`, and tell their senders each change
 * (delivered too, so a screen that showed "held" can correct it). Returns the entries that changed.
 */
export function recordDelivery(
  daemon: Daemon,
  recipient: SessionId,
  ids: readonly MessageId[],
  state: ReportedDeliveryState,
  detail?: string,
): MailboxEntry[] {
  const at = daemon.iso();
  const changed = daemon.store.tx(() => {
    const c = reportEntries(daemon.store.entries(recipient, { ids }), ids, state, at, detail);
    for (const e of c) daemon.store.saveEntry(recipient, e);
    return c;
  });
  for (const e of changed) {
    const from = e.message.from;
    if (e.outcome === undefined || from === DAEMON_SENDER_ID) continue;
    emit(
      daemon,
      {
        event: "message.state",
        data: {
          id: e.message.id,
          from,
          to: recipient,
          state: e.outcome,
          ...(e.outcomeDetail !== undefined ? { detail: e.outcomeDetail } : {}),
        },
      },
      from,
    );
  }
  return changed;
}

export function report(daemon: Daemon, p: IpcParams<"message.report">) {
  requireSession(daemon, p.sessionId);
  const changed = recordDelivery(daemon, p.sessionId, p.ids, p.state, p.detail);
  if (p.state === "held" || p.state === "refused") giveBackWake(daemon, p.sessionId, changed);
  // Held, refused and unknown leave the queue, so the unread count can change.
  if (changed.length > 0) emitSession(daemon, p.sessionId, "updated");
  return { updated: changed.length };
}

/**
 * A wake handed messages over and the tool kept them from the session (held) or dropped them
 * (refused): no turn ran, so the wake does not count against the limit.
 */
function giveBackWake(daemon: Daemon, id: SessionId, changed: readonly MailboxEntry[]): void {
  const woken = daemon.woken.get(id);
  if (!woken || !changed.some((e) => woken.has(e.message.id))) return;
  daemon.woken.delete(id);
  daemon.wokenAt.delete(id);
  const row = daemon.store.getSession(id);
  if (row && row.autoRuns.length > 0) {
    daemon.store.updateSession(id, { autoRuns: row.autoRuns.slice(0, -1) });
  }
}

export function status(daemon: Daemon, conn: Conn, p: IpcParams<"message.status">) {
  if (p.sessionId === OWNER_SESSION_ID) requireCli(conn, "look up the owner's messages");
  else requireSession(daemon, p.sessionId);
  const statuses: MessageStatus[] = daemon.store
    .entriesOf(p.ids)
    .filter(({ entry }) => entry.message.from === p.sessionId)
    .map(({ recipient, entry }) => ({
      id: entry.message.id,
      to: recipient,
      ...deliveryStateOf(entry),
    }));
  return { statuses };
}

/**
 * A turn started or ended after a wake: the messages the tool held from that wake reached the
 * agent. Unknown ones stay unknown.
 */
export function settleHeld(daemon: Daemon, recipient: SessionId, ids: Iterable<string>): void {
  const list = [...ids] as MessageId[];
  if (list.length === 0) return;
  const held = daemon.store
    .entries(recipient, { ids: list })
    .filter((e) => e.outcome === "held")
    .map((e) => e.message.id);
  if (held.length > 0) recordDelivery(daemon, recipient, held, "delivered");
}
