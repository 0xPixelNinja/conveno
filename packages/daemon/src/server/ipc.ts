import type { Socket } from "node:net";
import { ConvenoError, clientProof, daemonProof, newAuthNonce, proofsMatch } from "@conveno/core";
import {
  createLineDecoder,
  encodeFrame,
  type IpcParams,
  makeError,
  makeResult,
  type ParsedIpcRequest,
  PROTOCOL_VERSION,
  parseIpcRequest,
  RpcErrorCode,
  type RpcId,
} from "@conveno/protocol";
import { bind, byHost, hostOf, setCwd, setNative, window } from "./binding.js";
import { type Conn, DAEMON_VERSION, type Daemon } from "./context.js";
import { report, status } from "./delivery.js";
import { helperNote, notifyWhenDone } from "./done.js";
import { subscribe } from "./events.js";
import { helperLastAnswer, helperStop } from "./helpers.js";
import { dropTokens, hostWake, keepToken, refreshServe } from "./hosted.js";
import { ack, deliver, inbox, ownerSend, recent, sendMessage } from "./messaging.js";
import {
  needsAnswer,
  needsClear,
  needsPresent,
  needsRelease,
  needsSet,
  needsWait,
  releaseConn,
  setForms,
} from "./needs.js";
import { permissionAsk } from "./permissions.js";
import { relayCall } from "./relay.js";
import { bindChat, servesBind } from "./serve.js";
import {
  heartbeat,
  list,
  registerAsync,
  remove,
  rename,
  setModelLabel,
  setStatus,
  unregister,
} from "./sessions.js";
import { turnEnd, turnStart, turnWake } from "./turns.js";
import { listenerGone, requeue } from "./wake.js";

export function attach(daemon: Daemon, socket: Socket): void {
  const conn: Conn = { socket, authed: false, queue: Promise.resolve() };
  daemon.conns.add(conn);
  const authTimer = setTimeout(() => {
    if (!conn.authed) socket.destroy();
  }, daemon.authTimeoutMs);
  authTimer.unref();
  const decoder = createLineDecoder();
  socket.on("data", (chunk) => {
    for (const frame of decoder.push(chunk)) {
      conn.queue = conn.queue.then(() => onFrame(daemon, conn, frame));
    }
  });
  socket.on("close", () => {
    clearTimeout(authTimer);
    daemon.conns.delete(conn);
    listenerGone(daemon, conn);
    releaseConn(daemon, conn);
    dropTokens(daemon, conn);
  });
  socket.on("error", () => socket.destroy());
}

export function send(conn: Conn, obj: unknown, flushed?: () => void): void {
  if (conn.socket.destroyed) {
    flushed?.();
    return;
  }
  try {
    conn.socket.write(encodeFrame(obj), flushed);
  } catch {
    // The frame could not be encoded (too large). Answer the same request with an error so
    // the caller is not left waiting; notifications have no id and are dropped.
    const id = (obj as { id?: unknown } | null)?.id;
    if (typeof id === "string" || typeof id === "number") {
      conn.socket.write(
        encodeFrame(
          makeError(id, RpcErrorCode.InternalError, "The response was too large to send."),
        ),
      );
    }
  }
}

async function onFrame(
  daemon: Daemon,
  conn: Conn,
  frame: ReturnType<ReturnType<typeof createLineDecoder>["push"]>[number],
): Promise<void> {
  if (!frame.ok) {
    if (frame.error.code === "invalid_json") {
      send(conn, makeError(null, RpcErrorCode.ParseError, "Parse error: line is not valid JSON."));
    } else {
      send(
        conn,
        makeError(
          null,
          RpcErrorCode.InvalidRequest,
          "Line is longer than 1 MiB. Send smaller requests.",
        ),
      );
    }
    return;
  }
  const parsed = parseIpcRequest(frame.value);
  if (!parsed.ok) {
    const method = (frame.value as { method?: unknown } | null)?.method;
    const needsAuth = !conn.authed && method !== "hello" && method !== "auth";
    const code = parsed.error.code;
    if (
      needsAuth &&
      (code === RpcErrorCode.MethodNotFound || code === RpcErrorCode.InvalidParams)
    ) {
      send(conn, makeError(parsed.id, RpcErrorCode.Unauthorized, unauthorizedMessage));
    } else {
      send(conn, makeError(parsed.id, code, parsed.error.message, parsed.error.data));
    }
    return;
  }
  const req = parsed.request;
  if (!conn.authed && req.method !== "hello" && req.method !== "auth") {
    send(conn, makeError(req.id, RpcErrorCode.Unauthorized, unauthorizedMessage));
    return;
  }
  if (req.method === "permission.ask" || req.method === "needs.wait") {
    // An ask stays open until answered, so it must not hold the connection's queue: the
    // helper's heartbeats travel on the same connection and would stall behind it.
    const started = (async () => dispatch(daemon, conn, req))();
    started.then(
      (result) => send(conn, makeResult(req.id, result)),
      (e) => sendError(daemon, conn, req.id, req.method, e),
    );
    return;
  }
  try {
    const result = await dispatch(daemon, conn, req);
    // The shutdown reply must reach the client before the connection is torn down.
    const flushed = req.method === "daemon.shutdown" ? daemon.requestShutdown : undefined;
    send(conn, makeResult(req.id, result), flushed);
  } catch (e) {
    sendError(daemon, conn, req.id, req.method, e);
    if (req.method === "hello" || req.method === "auth") conn.socket.end();
  }
}

function sendError(daemon: Daemon, conn: Conn, id: RpcId, method: string, e: unknown): void {
  if (e instanceof ConvenoError) {
    send(conn, makeError(id, e.code, e.message, e.reason ? { reason: e.reason } : undefined));
  } else {
    daemon.log.error(`internal error in ${method}`, e);
    send(
      conn,
      makeError(
        id,
        RpcErrorCode.InternalError,
        `The Conveno daemon hit an internal error. Check the daemon log at ${daemon.log.path}, then run "conveno daemon stop" and try again.`,
      ),
    );
  }
}

function dispatch(daemon: Daemon, conn: Conn, req: ParsedIpcRequest): unknown | Promise<unknown> {
  switch (req.method) {
    case "hello":
      return hello(daemon, conn, req.params);
    case "auth":
      return auth(daemon, conn, req.params);
    case "session.register": {
      const p = req.params;
      return registerAsync(daemon, p).then((r) => {
        if (p.forms !== undefined) setForms(daemon, r.session.id, p.forms);
        // A serve host's MCP server registers again when agy restarts its server inside the same
        // process: its chats' wakes look at their route again.
        if (p.variant === "serve" && p.hostPid !== undefined) refreshServe(daemon, p.hostPid);
        return r;
      });
    }
    case "session.heartbeat": {
      const beat = heartbeat(daemon, req.params.sessionId, req.params.pid);
      if (req.params.model !== undefined)
        setModelLabel(daemon, req.params.sessionId, req.params.model);
      if (req.params.forms !== undefined) setForms(daemon, req.params.sessionId, req.params.forms);
      return beat;
    }
    case "session.unregister":
      return unregister(daemon, req.params.sessionId, req.params.pid);
    case "session.remove":
      return remove(daemon, req.params.sessionId);
    case "session.rename":
      return rename(daemon, req.params);
    case "session.setStatus":
      return setStatus(daemon, req.params);
    case "session.list":
      return list(daemon, req.params);
    case "session.byHost":
      return byHost(daemon, req.params);
    case "session.hostOf":
      return hostOf(daemon, req.params);
    case "session.setNative":
      return setNative(daemon, req.params);
    case "session.bind":
      return servesBind(daemon, req.params)
        ? bindChat(daemon, req.params)
        : bind(daemon, req.params);
    case "session.window":
      return window(daemon, req.params);
    case "session.setCwd":
      return setCwd(daemon, req.params);
    case "turn.start":
      return turnStart(
        daemon,
        req.params.sessionId,
        req.params.typed === true,
        req.params.continuation === true,
      );
    case "turn.end":
      return turnEnd(daemon, req.params);
    case "turn.wake":
      return turnWake(daemon, conn, req.params);
    case "wake.host":
      return hostWake(daemon, req.params);
    case "wake.token":
      return keepToken(daemon, conn, req.params);
    case "daemon.shutdown":
      return { ok: true as const };
    case "permission.ask":
      return permissionAsk(daemon, req.params);
    case "helper.stop":
      return helperStop(daemon, conn, req.params);
    case "helper.lastAnswer":
      return helperLastAnswer(daemon, conn, req.params);
    case "message.send":
      return sendMessage(daemon, req.params);
    case "owner.send":
      return ownerSend(daemon, conn, req.params);
    case "message.recent":
      return recent(daemon, conn, req.params);
    case "message.inbox":
      return inbox(daemon, req.params);
    case "message.deliver":
      return deliver(daemon, req.params);
    case "message.ack":
      return ack(daemon, req.params);
    case "message.requeue":
      return requeue(daemon, req.params);
    case "message.report":
      return report(daemon, req.params);
    case "message.status":
      return status(daemon, conn, req.params);
    case "needs.set":
      return needsSet(daemon, req.params);
    case "needs.clear":
      return needsClear(daemon, req.params);
    case "needs.answer":
      return needsAnswer(daemon, conn, req.params);
    case "needs.wait":
      return needsWait(daemon, conn, req.params);
    case "needs.present":
      return needsPresent(daemon, conn, req.params);
    case "needs.release":
      return needsRelease(daemon, conn, req.params);
    case "session.notifyWhenDone":
      return notifyWhenDone(daemon, req.params);
    case "session.note":
      return helperNote(daemon, req.params);
    case "events.subscribe":
      return subscribe(daemon, conn, req.params);
    case "relay.status":
    case "relay.recheck":
    case "devices.list":
    case "devices.link":
    case "devices.linkStatus":
    case "devices.linkAnswer":
    case "devices.requests":
    case "devices.requestAnswer":
    case "devices.keep":
    case "devices.webApproval":
    case "devices.revoke":
    case "devices.rename":
    case "devices.accept":
    case "devices.reset":
      return relayCall(daemon, req);
    default:
      throw new ConvenoError(
        RpcErrorCode.MethodNotFound,
        `Method not found: ${req.method}. This version of the Conveno daemon does not support it. Run "conveno daemon status" to see which version is running.`,
      );
  }
}

function hello(daemon: Daemon, conn: Conn, p: IpcParams<"hello">) {
  if (conn.challenge !== undefined) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "The handshake already started on this connection.",
    );
  }
  if (p.protocolVersion !== PROTOCOL_VERSION) {
    throw new ConvenoError(
      RpcErrorCode.VersionMismatch,
      `Protocol version "${p.protocolVersion}" is not supported. This daemon speaks "${PROTOCOL_VERSION}". Update the client or the daemon so the versions match.`,
    );
  }
  conn.challenge = newAuthNonce();
  conn.client = p.client;
  if (p.usageOff === true) daemon.usage?.optOut();
  return {
    protocolVersion: PROTOCOL_VERSION,
    daemonVersion: DAEMON_VERSION,
    instance: daemon.instance,
    startedAt: new Date(daemon.startedMs).toISOString(),
    proof: daemonProof(daemon.token, p.nonce),
    challenge: conn.challenge,
  };
}

function auth(daemon: Daemon, conn: Conn, p: IpcParams<"auth">) {
  if (conn.challenge === undefined) {
    throw new ConvenoError(RpcErrorCode.Unauthorized, unauthorizedMessage);
  }
  if (!proofsMatch(p.proof, clientProof(daemon.token, conn.challenge))) {
    throw new ConvenoError(
      RpcErrorCode.Unauthorized,
      "The auth proof is wrong. The client must use the token in daemon.token in the Conveno data directory.",
    );
  }
  conn.authed = true;
  return { ok: true as const };
}

export function requireCli(conn: Conn, what: string): void {
  if (conn.client !== "cli") {
    throw new ConvenoError(
      RpcErrorCode.Unauthorized,
      `Only the conveno command and app can ${what}. A session cannot act as the owner.`,
    );
  }
}

export function requireMcp(conn: Conn, what: string): void {
  if (conn.client !== "mcp") {
    throw new ConvenoError(RpcErrorCode.Unauthorized, `Only Conveno's MCP server can ${what}.`);
  }
}

const unauthorizedMessage =
  "Finish the handshake first: call hello, then auth. Both use the token in daemon.token in the Conveno data directory.";
