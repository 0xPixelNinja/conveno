import type { EventPayload, IpcParams, IpcResult, ipcMethods } from "@conveno/protocol";
import type { z } from "zod";

/** IPC methods a client can call after the handshake (`hello` is the client's own business). */
export type ClientMethodName =
  | "session.register"
  | "session.heartbeat"
  | "session.unregister"
  | "session.remove"
  | "session.rename"
  | "session.setStatus"
  | "session.byHost"
  | "session.hostOf"
  | "session.setNative"
  | "session.bind"
  | "session.window"
  | "session.setCwd"
  | "turn.start"
  | "turn.end"
  | "turn.wake"
  | "wake.host"
  | "wake.token"
  | "daemon.shutdown"
  | "session.list"
  | "permission.ask"
  | "needs.set"
  | "needs.wait"
  | "needs.clear"
  | "needs.answer"
  | "needs.present"
  | "needs.release"
  | "message.report"
  | "message.status"
  | "session.notifyWhenDone"
  | "session.note"
  | "helper.stop"
  | "helper.lastAnswer"
  | "message.send"
  | "message.inbox"
  | "message.deliver"
  | "message.ack"
  | "message.requeue"
  | "message.recent"
  | "owner.send"
  | "events.subscribe"
  | "relay.status"
  | "relay.recheck"
  | "devices.list"
  | "devices.link"
  | "devices.linkStatus"
  | "devices.linkAnswer"
  | "devices.requests"
  | "devices.requestAnswer"
  | "devices.keep"
  | "devices.webApproval"
  | "devices.revoke"
  | "devices.rename"
  | "devices.accept"
  | "devices.reset";

/** Params as the caller writes them: schema defaults (such as `includeOffline`) may be omitted. */
export type ClientParams<M extends ClientMethodName> = z.input<(typeof ipcMethods)[M]["params"]>;
export type ClientResult<M extends ClientMethodName> = IpcResult<M>;
export type ClientWireParams<M extends ClientMethodName> = IpcParams<M>;

export type ConvenoClientMethods = {
  [M in ClientMethodName]: (params: ClientParams<M>) => Promise<IpcResult<M>>;
};

/** Typed view of the daemon IPC. Implemented by `packages/client`. */
export interface ConvenoClient extends ConvenoClientMethods {
  /** Version of the daemon this client is connected to (from the handshake). */
  readonly daemonVersion?: string;
  /** Random per daemon process (from the handshake); a new value means the daemon restarted. */
  readonly daemonInstance?: string;
  /** When the daemon process started (ISO time, from the handshake). Absent from older daemons. */
  readonly daemonStartedAt?: string;
  /** Listen for daemon event notifications. Returns an unsubscribe function. */
  onEvent(handler: (event: EventPayload) => void): () => void;
  close(): Promise<void>;
}
