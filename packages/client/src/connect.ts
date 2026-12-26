import { type ChildProcess, execFile, spawn } from "node:child_process";
import { type FileHandle, mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type ClientMethodName,
  type ConvenoClient,
  ConvenoError,
  clientProof,
  daemonProof,
  dataDir,
  dataPaths,
  isUpdating,
  newAuthNonce,
  proofsMatch,
  systemRuntimeDir,
  UPDATING,
  usageMode,
} from "@conveno/core";
import {
  type ClientKind,
  createLineDecoder,
  defaultSocketPath,
  EVENT_NOTIFICATION_METHOD,
  EventPayload,
  encodeFrame,
  ipcMethods,
  isErrorReason,
  isSocketPathTooLong,
  PROTOCOL_VERSION,
  RpcErrorCode,
  RpcResponse,
  socketPathTooLongMessage,
} from "@conveno/protocol";
import { type ServiceStartEnv, startViaServiceManager } from "./service-start.js";
import { startViaWmi } from "./win-start.js";

export interface ConnectOptions {
  kind: ClientKind;
  /** Data directory holding `daemon.token`. Default: core's `dataDir` for this platform. */
  dataDir?: string;
  /** Daemon endpoint. Default: protocol's `defaultSocketPath` for this platform. */
  socketPath?: string;
  /** Spawn the daemon when nothing is listening, at first connect and when reconnecting. Default true. */
  autoStart?: boolean;
  /** Path to the daemon's entry script. Auto-start needs it: without one, a missing daemon is an error. */
  daemonEntry?: string;
  /** Per-request timeout in milliseconds. Default 5000. */
  requestTimeoutMs?: number;
  /**
   * Total time to keep retrying after auto-start, in milliseconds. Default 10000. A daemon that
   * exits first fails the start at once, so the wait only matters for a slow first start.
   */
  startTimeoutMs?: number;
  /**
   * After `conveno uninstall` only kind `cli` starts the daemon again, and only on its first
   * connect, which is a command the person typed. True keeps it stopped then too: for a connect
   * nobody asked for, such as the app trying again by itself.
   */
  keepStopped?: boolean;
  /** For the updater itself: start the daemon although the `updating` marker is there. */
  duringUpdate?: boolean;
  /**
   * For tests: where the login service (systemd, launchd) is looked for and how it is run. Auto-start
   * only uses the login service for the default data dir and socket, whatever this says.
   */
  service?: Partial<Pick<ServiceStartEnv, "platform" | "home" | "env" | "uid" | "exec">>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
// A first start on Windows, with real-time antivirus scanning the bundle, can take several seconds.
const DEFAULT_START_TIMEOUT_MS = 10_000;
const LOCK_STALE_MS = 10_000;

const CLIENT_METHODS = [
  "session.register",
  "session.heartbeat",
  "session.unregister",
  "session.remove",
  "session.rename",
  "session.setStatus",
  "session.byHost",
  "session.hostOf",
  "session.setNative",
  "session.bind",
  "session.window",
  "turn.start",
  "turn.end",
  "turn.wake",
  "wake.host",
  "wake.token",
  "daemon.shutdown",
  "session.list",
  "permission.ask",
  "needs.set",
  "needs.wait",
  "needs.clear",
  "needs.answer",
  "needs.present",
  "needs.release",
  "message.report",
  "message.status",
  "session.notifyWhenDone",
  "session.note",
  "helper.stop",
  "helper.lastAnswer",
  "message.send",
  "message.inbox",
  "message.deliver",
  "message.ack",
  "message.requeue",
  "message.recent",
  "owner.send",
  "events.subscribe",
  "relay.status",
  "relay.recheck",
  "devices.list",
  "devices.link",
  "devices.linkStatus",
  "devices.linkAnswer",
  "devices.requests",
  "devices.requestAnswer",
  "devices.keep",
  "devices.webApproval",
  "devices.revoke",
  "devices.rename",
  "devices.accept",
  "devices.reset",
] as const satisfies readonly ClientMethodName[];

/**
 * Methods that must not be sent twice. If the connection drops after one of these went out, the
 * daemon may have acted on it, so the caller gets an error instead of a silent retry.
 */
const NOT_REPLAYABLE = new Set<string>([
  "message.send",
  "owner.send",
  "session.register",
  "daemon.shutdown",
  // These hand messages over and mark them delivered: a replay would hand over a different set.
  "turn.end",
  "turn.wake",
  // Waits for a person's answer; a replay would ask again.
  "permission.ask",
  "devices.link",
  "devices.linkAnswer",
  "devices.requestAnswer",
  "devices.webApproval",
  "devices.revoke",
  "devices.accept",
  "devices.reset",
]);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const errCode = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code;
const isMissingDaemon = (e: unknown) => errCode(e) === "ENOENT" || errCode(e) === "ECONNREFUSED";

/**
 * Why a connection failed, so a caller can pick the matching fix instead of parsing the message.
 * - `no_daemon`: nothing is listening, and the client was told not to start one.
 * - `socket_path_too_long`: the Unix socket path is over the OS limit.
 * - `permission`: the socket exists but this user may not use it.
 * - `not_daemon`: something else is listening on the socket.
 * - `token_empty`: the daemon token file exists but is empty.
 * - `daemon_missing`: the daemon program could not be found.
 * - `start_timeout`: a daemon was started and did not come up in time.
 * - `start_exited`: the daemon that was started exited before it began listening.
 * - `connection`: the connection broke or timed out.
 * - `uninstalled`: `conveno uninstall` stopped the daemon, and this connect may not start it.
 * - `stopped`: the person stopped Conveno (`conveno daemon stop`, Stop in the app); only Start,
 *   Restart or the next login brings it back.
 * - `updating`: an update is replacing Conveno's files; it starts the daemon when it is done.
 */
export type ClientErrorKind =
  | "no_daemon"
  | "socket_path_too_long"
  | "permission"
  | "not_daemon"
  | "token_empty"
  | "daemon_missing"
  | "start_timeout"
  | "start_exited"
  | "connection"
  | "uninstalled"
  | "stopped"
  | "updating";

/** An error whose message is already written for the user. Never remapped. */
export class ClientError extends Error {
  constructor(message: string, options?: ErrorOptions & { kind?: ClientErrorKind }) {
    super(message, options);
    this.name = "ConvenoClientError";
    this.kind = options?.kind;
  }
  readonly kind: ClientErrorKind | undefined;
}

/** The socket broke or closed. `sent` tells whether the request may have reached the daemon. */
class ConnectionLost extends Error {
  constructor(
    message: string,
    readonly sent: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ConnectionLost";
  }
}

const stoppedMessage = (kind: ClientKind): string =>
  kind === "cli"
    ? 'Conveno is stopped. Run "conveno daemon start", or start it from the Conveno app (Background service).'
    : 'Conveno is stopped. Start it from the Conveno app (Background service) or run "conveno daemon start".';

/** The real `exec` for the login service: never throws, gives the exit code. */
const runService: ServiceStartEnv["exec"] = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      const code = (err as { code?: unknown } | null)?.code;
      resolve({ code: err ? (typeof code === "number" ? code : 1) : 0, stdout: String(stdout) });
    });
  });

const noDaemonMessage = (socketPath: string) =>
  `No Conveno daemon is listening at ${socketPath}. Run "conveno daemon start", or enable autoStart.`;

/** Turn a Node socket error into a message that says what happened and what to do. */
function plainError(e: unknown, socketPath: string): Error {
  if (e instanceof ClientError || e instanceof ConvenoError) return e;
  const code = errCode(e) ?? errCode((e as Error | undefined)?.cause);
  switch (code) {
    case "ECONNREFUSED":
    case "ENOENT":
      return new ClientError(noDaemonMessage(socketPath), { cause: e, kind: "no_daemon" });
    case "EACCES":
    case "EPERM":
      return new ClientError(
        `Permission denied on the Conveno daemon socket at ${socketPath}. It may belong to another user. Check who owns it, or remove it and run "conveno daemon start".`,
        { cause: e, kind: "permission" },
      );
    case "EPIPE":
    case "ECONNRESET":
      return new ClientError(
        `The connection to the Conveno daemon at ${socketPath} broke. Run "conveno daemon status", then try again.`,
        { cause: e, kind: "connection" },
      );
    case "ENAMETOOLONG":
      return new ClientError(socketPathTooLongMessage(socketPath, process.platform), {
        cause: e,
        kind: "socket_path_too_long",
      });
    default:
      if (code !== undefined) {
        return new ClientError(
          `Could not talk to the Conveno daemon at ${socketPath} (${code}). Run "conveno daemon status", then try again.`,
          { cause: e, kind: "connection" },
        );
      }
      return e instanceof Error ? e : new Error(String(e));
  }
}

function rpcErrorCode(code: number): RpcErrorCode {
  const known: number[] = Object.values(RpcErrorCode);
  return (known.includes(code) ? code : RpcErrorCode.InternalError) as RpcErrorCode;
}

function openSocket(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const onError = (e: Error) => reject(e);
    socket.once("error", onError);
    socket.once("connect", () => {
      socket.off("error", onError);
      resolve(socket);
    });
  });
}

async function readToken(tokenPath: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(tokenPath, "utf8");
  } catch (e) {
    if (errCode(e) === "ENOENT") {
      throw Object.assign(
        new ClientError(
          `The Conveno daemon token file is missing at ${tokenPath}. Run "conveno daemon start", then try again.`,
          { kind: "no_daemon" },
        ),
        { code: "ENOENT" },
      );
    }
    throw e;
  }
  const token = text.trim();
  if (!token) {
    throw new ClientError(
      `The Conveno daemon token file ${tokenPath} is empty. Run "conveno daemon stop", then "conveno daemon start".`,
      { kind: "token_empty" },
    );
  }
  return token;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout | undefined;
}

class Connection {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly decoder = createLineDecoder();
  private closed = false;
  /** The daemon's version, from its `hello` answer. */
  daemonVersion?: string;
  /** Random per daemon process, from its `hello` answer. */
  daemonInstance?: string;
  /** When the daemon process started (ISO time), from its `hello` answer. Absent from older daemons. */
  daemonStartedAt?: string;

  constructor(
    private readonly socket: Socket,
    private readonly timeoutMs: number,
    private readonly onEvent: (e: EventPayload) => void = () => {},
  ) {
    socket.on("data", (chunk) => {
      for (const r of this.decoder.push(chunk)) if (r.ok) this.onMessage(r.value);
    });
    socket.on("error", (e) => this.failAll(new ConnectionLost(e.message, true, { cause: e })));
    socket.on("close", () =>
      this.failAll(new ConnectionLost("Connection to the Conveno daemon closed.", true)),
    );
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private onMessage(value: unknown): void {
    if ((value as { method?: unknown } | null)?.method === EVENT_NOTIFICATION_METHOD) {
      const parsed = EventPayload.safeParse((value as { params?: unknown }).params);
      if (parsed.success) this.onEvent(parsed.data);
      return;
    }
    const res = RpcResponse.safeParse(value);
    if (!res.success || typeof res.data.id !== "number") return;
    const p = this.pending.get(res.data.id);
    if (!p) return;
    this.pending.delete(res.data.id);
    clearTimeout(p.timer);
    if ("error" in res.data) {
      const data = res.data.error.data as { reason?: unknown } | undefined;
      p.reject(
        new ConvenoError(
          rpcErrorCode(res.data.error.code),
          res.data.error.message,
          isErrorReason(data?.reason) ? data.reason : undefined,
        ),
      );
    } else {
      p.resolve(res.data.result);
    }
  }

  private failAll(e: Error): void {
    this.closed = true;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(e);
    }
  }

  call(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.timeoutMs,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(
        new ConnectionLost("Connection to the Conveno daemon is closed.", false),
      );
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // Infinity: a request that waits for a person with no limit never times out here.
      const timer = Number.isFinite(timeoutMs)
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(
              new ClientError(
                `Request ${method} timed out after ${timeoutMs} ms. Check that the daemon is running with "conveno daemon status".`,
                { kind: "connection" },
              ),
            );
          }, timeoutMs)
        : undefined;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.write(encodeFrame({ jsonrpc: "2.0", id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  close(): Promise<void> {
    this.failAll(new ClientError("The Conveno client is closed."));
    return new Promise((resolve) => {
      if (this.socket.destroyed) return resolve();
      this.socket.once("close", () => resolve());
      this.socket.destroy();
    });
  }
}

function validate(method: string, params: unknown): Record<string, unknown> {
  const schemas = ipcMethods[method as keyof typeof ipcMethods];
  const parsed = schemas.params.safeParse(params ?? {});
  if (!parsed.success) {
    // Field and rule only, not zod's raw output: `Invalid "name": invalid session name.`
    const detail = parsed.error.issues
      .map((i) => (i.path.length > 0 ? `"${i.path.join(".")}": ${i.message}` : i.message))
      .join("; ");
    const prefix = parsed.error.issues.every((i) => i.path.length > 0)
      ? "Invalid "
      : "Invalid request: ";
    throw new ConvenoError(RpcErrorCode.InvalidParams, `${prefix}${detail}.`);
  }
  return parsed.data as Record<string, unknown>;
}

function checkResult(method: string, result: unknown): unknown {
  const schemas = ipcMethods[method as keyof typeof ipcMethods];
  const r = schemas.result.safeParse(result);
  if (!r.success) {
    throw new ConvenoError(
      RpcErrorCode.InternalError,
      `The daemon returned an unexpected result for ${method}. Update the daemon and client to the same version.`,
    );
  }
  return r.data;
}

/** One typed call on one connection. Used for the handshake and by `Link`. */
async function typedCall(conn: Connection, method: string, params: unknown): Promise<unknown> {
  const wire = validate(method, params);
  return checkResult(method, await conn.call(method, wire));
}

/**
 * Open a socket and run the mutual handshake. The token never crosses the wire: the daemon must
 * prove it knows it before the client proves the same back.
 */
async function handshake(
  socketPath: string,
  tokenPath: string,
  kind: ClientKind,
  timeoutMs: number,
  onEvent: (e: EventPayload) => void,
): Promise<Connection> {
  const socket = await openSocket(socketPath);
  const conn = new Connection(socket, timeoutMs, onEvent);
  try {
    const token = await readToken(tokenPath);
    const nonce = newAuthNonce();
    const hello = (await typedCall(conn, "hello", {
      protocolVersion: PROTOCOL_VERSION,
      client: kind,
      nonce,
      // Tell the daemon when usage data is off here, whatever its own environment says.
      ...(usageMode(process.env) === "off" ? { usageOff: true } : {}),
    })) as {
      proof: string;
      challenge: string;
      daemonVersion?: string;
      instance?: string;
      startedAt?: string;
    };
    if (!proofsMatch(hello.proof, daemonProof(token, nonce))) {
      throw new ClientError(
        `The process on ${socketPath} is not the Conveno daemon. Stop it, or remove the socket, and try again.`,
        { kind: "not_daemon" },
      );
    }
    await typedCall(conn, "auth", { proof: clientProof(token, hello.challenge) });
    conn.daemonVersion = hello.daemonVersion;
    conn.daemonInstance = hello.instance;
    conn.daemonStartedAt = hello.startedAt;
    return conn;
  } catch (e) {
    await conn.close();
    throw e;
  }
}

function requireDaemonEntry(entry: string | undefined): string {
  if (entry) return entry;
  throw new ClientError(
    'Cannot find the Conveno daemon program. Pass daemonEntry to connect(), or run "conveno daemon start" yourself.',
    { kind: "daemon_missing" },
  );
}

/** How a spawned daemon ended, once it has. */
interface Spawned {
  child?: ChildProcess;
  /** How it was started: logged at the top of the start log. */
  how: "wmi" | "detached";
  /** Windows through WMI: pid of the cmd.exe around the daemon; it ends when the daemon does. */
  watchPid?: number;
  exit?: { code: number | null; signal: NodeJS.Signals | null };
  spawnError?: Error;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errCode(e) === "EPERM";
  }
}

/** Has the spawned daemon ended? Fills in `exit` the first time it sees so. */
function checkEnded(s: Spawned | undefined): Spawned["exit"] | Error | undefined {
  if (!s) return undefined;
  if (s.watchPid !== undefined && !s.exit && !pidAlive(s.watchPid)) {
    s.exit = { code: null, signal: null };
  }
  return s.exit ?? s.spawnError;
}

/**
 * Start the daemon detached, with its stdout and stderr in `logPath`, truncated at each start. The
 * daemon writes its own `daemon.log` once it runs; this file catches what it prints before that,
 * such as a crash at startup, which would otherwise be lost. Its first line says how it started.
 *
 * Windows: through WMI, so the daemon is in no job object. A window that started it (an agy MCP
 * server, a terminal tab, an SSH session) then cannot take it down when it closes. When WMI fails
 * the daemon is started directly, detached.
 */
async function spawnDaemon(entry: string, logPath: string): Promise<Spawned> {
  await mkdir(dirname(logPath), { recursive: true });
  // Readable by you only, like daemon.log.
  const begin = async (line: string): Promise<FileHandle> => {
    const fh = await open(logPath, "w", 0o600);
    await fh.write(`[conveno] daemon start: ${line}\n`);
    return fh;
  };
  // CONVENO_DAEMON_START=detached skips WMI (an escape hatch, and what the tests use).
  if (process.platform === "win32" && process.env.CONVENO_DAEMON_START !== "detached") {
    // cmd.exe appends to the log itself, so the file must not be open here meanwhile.
    await (await begin("via wmi (outside any job object)")).close();
    const w = await startViaWmi({
      node: process.execPath,
      entry,
      logPath,
      env: process.env,
      cwd: process.cwd(),
    });
    if (w) return { how: "wmi", watchPid: w.pid };
  }
  const fh = await begin(
    process.platform === "win32" && process.env.CONVENO_DAEMON_START !== "detached"
      ? "detached (WMI was not available)"
      : "detached",
  );
  try {
    const child = spawn(process.execPath, [entry], {
      detached: true,
      stdio: ["ignore", fh.fd, fh.fd],
      windowsHide: true,
    });
    const spawned: Spawned = { child, how: "detached" };
    child.on("error", (e) => {
      spawned.spawnError = e;
    });
    child.on("exit", (code, signal) => {
      spawned.exit = { code, signal };
    });
    child.unref();
    return spawned;
  } finally {
    // The child holds its own handle to the file.
    await fh.close();
  }
}

/** The last lines the daemon printed at startup, for an error message. */
async function startLogTail(logPath: string, lines = 12): Promise<string> {
  try {
    const text = (await readFile(logPath, "utf8")).trimEnd();
    return text.split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function startFailureDetail(logPath: string, tail: string): string {
  return tail
    ? ` Its output, from ${logPath}:\n${tail}`
    : ` It printed nothing; its output would be in ${logPath}.`;
}

/** Take the start lock. Returns a release function, or null if another client holds it. */
async function acquireStartLock(path: string): Promise<(() => Promise<void>) | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const fh = await open(path, "wx");
      await fh.close();
      return () => rm(path, { force: true });
    } catch (e) {
      if (errCode(e) !== "EEXIST") throw e;
      try {
        const s = await stat(path);
        if (Date.now() - s.mtimeMs < LOCK_STALE_MS) return null;
        await rm(path, { force: true });
      } catch {
        // The holder released it between our calls; try again.
      }
    }
  }
  return null;
}

async function startAndConnect(
  entry: string,
  dir: string,
  attempt: () => Promise<Connection>,
  socketPath: string,
  startTimeout: number,
): Promise<Connection> {
  await mkdir(dir, { recursive: true });
  const logPath = dataPaths(process.platform, dir).daemonStartLog;
  const release = await acquireStartLock(join(dir, "client-start.lock"));
  let deadline = Date.now() + startTimeout;
  let delay = 25;
  let last: unknown;
  try {
    // Only the lock holder spawns. Other clients just wait for the daemon to appear.
    const spawned = release ? await spawnDaemon(entry, logPath) : undefined;
    // Starting through WMI takes a second or two; the daemon's own start is what the limit is for.
    deadline = Date.now() + startTimeout;
    for (;;) {
      await sleep(delay);
      delay = Math.min(delay * 2, 250);
      // Read before the attempt: a daemon that lost a start race to another one exits at once,
      // and the attempt then reaches the winner.
      const ended = checkEnded(spawned);
      try {
        return await attempt();
      } catch (e) {
        if (!isMissingDaemon(e)) throw e;
        last = e;
      }
      // Exit code 0 is a daemon that found another one starting (as when systemd starts it at the
      // same moment): wait for that one to listen.
      if (spawned && ended && spawned.exit?.code !== 0) {
        const how = spawned.spawnError
          ? `could not be started (${spawned.spawnError.message})`
          : `exited${spawned.exit?.signal ? ` with signal ${spawned.exit.signal}` : spawned.exit?.code != null ? ` with code ${spawned.exit.code}` : ""} before it listened on ${socketPath}`;
        throw new ClientError(
          `The Conveno daemon ${how}.${startFailureDetail(logPath, await startLogTail(logPath))}`,
          { cause: spawned.spawnError ?? last, kind: "start_exited" },
        );
      }
      if (Date.now() >= deadline) break;
    }
  } finally {
    await release?.();
  }
  throw new ClientError(
    `The Conveno daemon did not start within ${startTimeout} ms (socket ${socketPath}).${startFailureDetail(logPath, await startLogTail(logPath))}`,
    { cause: last, kind: "start_timeout" },
  );
}

/**
 * The client's one logical connection. When the socket breaks, for instance because the daemon
 * restarted, the next call reconnects, redoes the handshake (starting the daemon when allowed),
 * re-subscribes to events, and retries once.
 */
class Link {
  conn!: Connection;
  private reconnecting?: Promise<void>;
  private closed = false;
  private subscription?: Record<string, unknown>;
  private readonly handlers = new Set<(e: EventPayload) => void>();

  constructor(
    private readonly dial: (
      onEvent: (e: EventPayload) => void,
      first: boolean,
    ) => Promise<Connection>,
    private readonly socketPath: string,
    private readonly keepOpenWhenStopped = false,
  ) {}

  readonly dispatch = (e: EventPayload): void => {
    for (const h of [...this.handlers]) {
      try {
        h(e);
      } catch {
        // A throwing listener must not break the connection.
      }
    }
  };

  async open(): Promise<void> {
    try {
      this.conn = await this.dial(this.dispatch, true);
    } catch (e) {
      // An MCP server must start while Conveno is stopped or updating: it answers every call with
      // that message, and connects once Conveno has been started.
      const waits = e instanceof ClientError && (e.kind === "stopped" || e.kind === "updating");
      if (!waits || !this.keepOpenWhenStopped) throw e;
      this.conn = {
        isClosed: true,
        call: () => Promise.reject(new ConnectionLost("Conveno is stopped.", false)),
        close: () => Promise.resolve(),
      } as unknown as Connection;
    }
  }

  onEvent(handler: (e: EventPayload) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async call(method: string, params: unknown): Promise<unknown> {
    const wire = validate(method, params);
    if (this.closed) throw new ClientError("The Conveno client is closed.");
    const used = this.conn;
    let result: unknown;
    // A request that waits for a person's answer gets that long, plus a margin. 0 on a permission
    // ask means no limit: it waits until answered.
    let wait: number | undefined;
    if (method === "permission.ask" || method === "needs.wait") {
      const ms = (wire as { timeoutMs: number }).timeoutMs;
      wait = method === "permission.ask" && ms <= 0 ? Number.POSITIVE_INFINITY : ms + 10_000;
    }
    try {
      result = await used.call(method, wire, wait);
    } catch (e) {
      if (!(e instanceof ConnectionLost) || this.closed) throw plainError(e, this.socketPath);
      if (e.sent && NOT_REPLAYABLE.has(method)) {
        // The daemon may have handled it. Bring the link back for the next call, but do not resend.
        await this.reconnect(used).catch(() => {});
        throw new ClientError(
          `The connection to the Conveno daemon was lost while sending ${method}. It may or may not have gone through. Check, then try again.`,
          { cause: e },
        );
      }
      await this.reconnect(used);
      try {
        result = await this.conn.call(method, wire);
      } catch (e2) {
        throw plainError(e2, this.socketPath);
      }
    }
    if (method === "events.subscribe") this.subscription = wire;
    return checkResult(method, result);
  }

  private reconnect(failed: Connection): Promise<void> {
    if (this.conn !== failed) return Promise.resolve(); // Another call already replaced it.
    this.reconnecting ??= (async () => {
      try {
        const next = await this.dial(this.dispatch, false);
        if (this.closed) {
          await next.close();
          return;
        }
        this.conn = next;
        if (this.subscription) {
          // Subscriptions belong to a connection. Best effort: a failure here is not fatal.
          await typedCall(next, "events.subscribe", this.subscription).catch(() => {});
        }
      } finally {
        this.reconnecting = undefined;
      }
    })();
    return this.reconnecting;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.conn.close();
  }
}

/**
 * Connect to the daemon, complete the mutual handshake, and return a typed client. When nothing is
 * listening and `autoStart` is not false, spawns the daemon detached and retries with backoff. A
 * later call that finds the connection broken reconnects the same way and retries once.
 */
export async function connect(opts: ConnectOptions): Promise<ConvenoClient> {
  const platform = process.platform;
  const dir = opts.dataDir ?? dataDir(platform, process.env, homedir());
  const socketPath =
    opts.socketPath ?? defaultSocketPath(platform, process.env, homedir(), systemRuntimeDir());
  if (isSocketPathTooLong(socketPath, platform)) {
    throw new ClientError(socketPathTooLongMessage(socketPath, platform), {
      kind: "socket_path_too_long",
    });
  }
  const tokenPath = dataPaths(platform, dir).token;
  const timeout = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  // Only the default install has a login service: a custom data dir or socket is someone else's.
  const defaultInstall =
    dir === dataDir(platform, process.env, homedir()) &&
    socketPath === defaultSocketPath(platform, process.env, homedir(), systemRuntimeDir());
  /** True when the login service started the daemon and it answers. */
  const viaService = async (attempt: () => Promise<Connection>): Promise<boolean> => {
    if (!defaultInstall && !opts.service) return false;
    const o = opts.service ?? {};
    const r = await startViaServiceManager({
      platform: o.platform ?? platform,
      home: o.home ?? homedir(),
      env: o.env ?? process.env,
      ...(o.uid !== undefined ? { uid: o.uid } : {}),
      exec: o.exec ?? runService,
      answers: () =>
        attempt().then(
          (c) => c.close().then(() => true),
          () => false,
        ),
      waitMs: opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
    });
    return r === "started";
  };

  // `first`: the connect the caller asked for. A reconnect after the daemon went away is not one.
  const dial = async (onEvent: (e: EventPayload) => void, first: boolean): Promise<Connection> => {
    const attempt = () => handshake(socketPath, tokenPath, opts.kind, timeout, onEvent);
    try {
      try {
        return await attempt();
      } catch (e) {
        if (!isMissingDaemon(e)) throw e;
        if (opts.duringUpdate !== true && isUpdating(dataPaths(platform, dir).updating)) {
          throw new ClientError(UPDATING, { cause: e, kind: "updating" });
        }
        // After `conveno daemon stop` (or Stop in the app) nothing starts the daemon again but an
        // explicit start, which removes this hold first. Not even a command the person types.
        const held = await stat(dataPaths(platform, dir).stopped).then(
          () => true,
          () => false,
        );
        if (held) {
          throw new ClientError(stoppedMessage(opts.kind), { cause: e, kind: "stopped" });
        }
        if (opts.autoStart === false)
          throw new ClientError(noDaemonMessage(socketPath), { cause: e, kind: "no_daemon" });
        // After an uninstall a CLI window that is still open, or an open Conveno app, must not
        // bring the daemon back. A command the person types may.
        const marker = dataPaths(platform, dir).uninstalled;
        const asked = opts.kind === "cli" && first && opts.keepStopped !== true;
        if (
          !asked &&
          (await stat(marker).then(
            () => true,
            () => false,
          ))
        ) {
          throw new ClientError(
            opts.kind === "cli"
              ? `Conveno's background service is stopped because Conveno was uninstalled. Run "conveno setup" to start it again.`
              : noDaemonMessage(socketPath),
            { cause: e, kind: opts.kind === "cli" ? "uninstalled" : "no_daemon" },
          );
        }
        await rm(marker, { force: true });
        // The login service (systemd, launchd) owns the daemon when it is set up: ask it first.
        if (await viaService(attempt)) return await attempt();
        return await startAndConnect(
          requireDaemonEntry(opts.daemonEntry),
          dir,
          attempt,
          socketPath,
          opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS,
        );
      }
    } catch (e) {
      throw plainError(e, socketPath);
    }
  };

  const link = new Link(dial, socketPath, opts.kind === "mcp");
  await link.open();

  const client: Record<string, unknown> = {
    onEvent: (handler: (e: EventPayload) => void) => link.onEvent(handler),
    close: () => link.close(),
  };
  Object.defineProperty(client, "daemonVersion", {
    get: () => link.conn.daemonVersion,
    enumerable: true,
  });
  Object.defineProperty(client, "daemonStartedAt", {
    get: () => link.conn.daemonStartedAt,
    enumerable: true,
  });
  Object.defineProperty(client, "daemonInstance", {
    get: () => link.conn.daemonInstance,
    enumerable: true,
  });
  for (const method of CLIENT_METHODS) {
    client[method] = (params: unknown) => link.call(method, params);
  }
  return client as unknown as ConvenoClient;
}
