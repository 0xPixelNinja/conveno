import { ConvenoError } from "@conveno/core";
import {
  EVENT_NAMES,
  type EventPayload,
  type IpcParams,
  type Message,
  makeEventNotification,
  RpcErrorCode,
  type SessionId,
} from "@conveno/protocol";
import type { Conn, Daemon } from "./context.js";
import { send } from "./ipc.js";
import { syncObserved } from "./observe.js";
import { isSharedMcpRow, requireSession, view } from "./sessions.js";
import { daemonWake } from "./wake.js";

export function emit(
  daemon: Daemon,
  payload: EventPayload,
  onlyTo?: SessionId | readonly SessionId[],
): void {
  const only = onlyTo === undefined || Array.isArray(onlyTo) ? onlyTo : [onlyTo];
  for (const c of daemon.conns) {
    const sub = c.sub;
    if (!sub?.topics.has(payload.event)) continue;
    // A global subscriber (no session) gets everything, once, whoever it was addressed to.
    if (only !== undefined && sub.sessionId !== undefined && !only.includes(sub.sessionId)) {
      continue;
    }
    send(c, makeEventNotification(payload));
  }
}

export function emitSession(
  daemon: Daemon,
  id: string,
  change: "registered" | "updated" | "unregistered" | "offline",
) {
  const row = daemon.store.getSession(id);
  // The folder's shared Codex MCP session is left out of lists, so its updates are too.
  if (row && !isSharedMcpRow(daemon, row)) {
    emit(daemon, { event: "session.updated", data: { session: view(daemon, row), change } });
  }
  daemon.relay?.sessionsChanged();
  syncObserved(daemon);
}

/** Every message that lands in a local mailbox goes through here. */
export function emitMessage(daemon: Daemon, m: Message, recipient: SessionId): void {
  emit(daemon, { event: "message.received", data: { message: m } }, recipient);
  daemonWake(daemon, recipient);
}

export function subscribe(daemon: Daemon, conn: Conn, p: IpcParams<"events.subscribe">) {
  if (p.sessionId === undefined) {
    if (conn.client !== "cli") {
      throw new ConvenoError(
        RpcErrorCode.Unauthorized,
        "Pass sessionId to subscribe. Only the conveno command and app can subscribe to every event.",
      );
    }
  } else {
    requireSession(daemon, p.sessionId);
  }
  const topics = p.topics ?? [...EVENT_NAMES];
  conn.sub = {
    ...(p.sessionId !== undefined ? { sessionId: p.sessionId } : {}),
    topics: new Set(topics),
  };
  return { subscribed: topics };
}
