import { ConvenoError } from "@conveno/core";
import {
  type BounceReason,
  clipUnits,
  type LinkRequest,
  type Message,
  newMessageId,
  type ParsedIpcRequest,
  RpcErrorCode,
  type Session,
  type SessionId,
} from "@conveno/protocol";
import { RelayHub, type RelayHubOptions } from "../relay/hub.js";
import type { DaemonOptions } from "../server.js";
import { DAEMON_SENDER_ID, DAEMON_VERSION, type Daemon } from "./context.js";
import { emit, emitMessage } from "./events.js";
import { MAX_UNREAD_PER_SESSION } from "./messaging.js";
import { isSharedMcpRow, view } from "./sessions.js";

export function relayCall(daemon: Daemon, req: ParsedIpcRequest): unknown {
  const relay = daemon.relay;
  if (!relay) {
    throw new ConvenoError(RpcErrorCode.MethodNotFound, "The relay is disabled in this daemon.");
  }
  switch (req.method) {
    case "relay.status":
      return relay.status();
    case "relay.recheck":
      return relay.recheck();
    case "devices.list":
      return relay.devices();
    case "devices.link":
      return relay.linkStart();
    case "devices.linkStatus":
      return relay.linkStatus(req.params);
    case "devices.linkAnswer":
      return relay.linkAnswer(req.params);
    case "devices.requests":
      return relay.requests();
    case "devices.requestAnswer":
      return relay.requestAnswer(req.params);
    case "devices.keep":
      return relay.keep(req.params);
    case "devices.webApproval":
      return relay.webApproval(req.params);
    case "devices.revoke":
      return relay.revoke(req.params);
    case "devices.rename":
      return relay.rename(req.params);
    case "devices.accept":
      return relay.accept(req.params);
    case "devices.reset":
      return relay.reset();
    default:
      throw new ConvenoError(RpcErrorCode.MethodNotFound, `Method not found: ${req.method}`);
  }
}

export function sendToRemote(daemon: Daemon, message: Message, target: Session, hops: number) {
  (daemon.relay as RelayHub).sendRemote(target, message, hops);
  return {
    message,
    delivery: target.deliveryTier,
    deliveredTo: { id: target.id, name: target.name },
  };
}

/** The daemon side of the relay: local sessions out, remote messages in. */
export function relayHost(daemon: Daemon) {
  return {
    log: daemon.log,
    localSessions: (): Session[] =>
      daemon.store
        .allSessions()
        .filter((r) => r.status !== "offline" && !isSharedMcpRow(daemon, r))
        .map((r) => {
          // The CLI's own session id stays on this machine.
          const { nativeId: _n, ...s } = view(daemon, r);
          return s;
        }),
    deliverLocal: (m: Message, to: SessionId, hops = 0): BounceReason | undefined => {
      if (m.kind === "system") return "not_allowed";
      const row = daemon.store.getSession(to);
      if (!row) return "session_gone";
      // A closed session keeps its mail like any other; only one that ended refuses it.
      if (row.retiredAt !== undefined) return "session_offline";
      if (daemon.store.hasMessage(m.id)) return undefined;
      if (daemon.store.unreadCount(row.id) >= MAX_UNREAD_PER_SESSION) return "mailbox_full";
      daemon.store.insertMessage(m, row.id, daemon.iso(), hops);
      emitMessage(daemon, m, row.id);
      return undefined;
    },
    requestChanged: (request: LinkRequest): void =>
      emit(daemon, { event: "devices.request", data: { request } }),
    hasSubscriber: (): boolean =>
      [...daemon.conns].some(
        (c) => c.sub?.sessionId === undefined && c.sub?.topics.has("devices.request"),
      ),
    notify: (to: SessionId, event: string, detail: string): void => {
      if (!daemon.store.getSession(to)) return;
      const m: Message = {
        id: newMessageId(),
        from: DAEMON_SENDER_ID,
        to,
        kind: "system",
        body: { event, detail: clipUnits(detail, 2_000) },
        urgent: false,
        createdAt: daemon.iso(),
      };
      daemon.store.insertMessage(m, to, daemon.iso());
      emitMessage(daemon, m, to);
    },
  };
}

/** Start the relay client. A broken relay state is logged and leaves the daemon local-only. */
export function startRelay(
  daemon: Daemon,
  opts: DaemonOptions,
  relayOpts: Omit<RelayHubOptions, "dataDir" | "host">,
): void {
  try {
    const hub = new RelayHub({
      clientVersion: DAEMON_VERSION,
      ...relayOpts,
      dataDir: opts.dataDir,
      host: relayHost(daemon),
    });
    hub.start();
    daemon.relay = hub;
  } catch (e) {
    relayHost(daemon).log.error("relay: could not start; the daemon runs local-only", e);
  }
}
