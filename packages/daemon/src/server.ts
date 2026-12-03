import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AutoLimits,
  ackEntries,
  appendHookLog,
  autoCandidates,
  autoLimitsFromEnv,
  baseName,
  ConvenoError,
  claimOrchestrator,
  clearOrchestrator,
  clientProof,
  createWmiWalker,
  type DaemonWake,
  daemonProof,
  dataPaths,
  decideAutoContinue,
  defaultProcessIo,
  detectRepo,
  effectiveHolder,
  evaluateLiveness,
  formatContinuation,
  formatHookContext,
  generateSessionName,
  holderAfterDeparture,
  isOnline,
  leadLogLine,
  leadLogPath,
  type MailboxEntry,
  markDelivered,
  type NamedSession,
  newAuthNonce,
  oneWindowPerHost,
  type ProcessIo,
  pendingForInjection,
  proofsMatch,
  RESPONSE_BUDGET_BYTES,
  readAncestry,
  readInbox,
  readSettings,
  requeueEntries,
  resolveRecipient,
  statusAfterLiveness,
  takeWithinBytes,
  takeWithinChars,
  tooManyUnreadMessage,
  turnHops,
  validateRename,
  type WakeOutcome,
} from "@conveno/core";
import {
  type BounceReason,
  type ClientKind,
  type CliKind,
  createLineDecoder,
  DELIVER_DEFAULT_LIMIT,
  type DeliveryTier,
  defaultSocketPath,
  EVENT_NAMES,
  type EventName,
  type EventPayload,
  encodeFrame,
  type IpcParams,
  type IpcResult,
  isSocketPathTooLong,
  type Message,
  makeError,
  makeEventNotification,
  makeResult,
  newMessageId,
  newSessionId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  type ParsedIpcRequest,
  PROTOCOL_VERSION,
  parseIpcRequest,
  RECENT_TEXT_MAX,
  RpcErrorCode,
  type RpcId,
  SESSION_ENDED_TEXT,
  type Session,
  SessionId,
  sanitizeLine,
  socketPathTooLongMessage,
  type TurnDelivery,
} from "@conveno/protocol";
import manifest from "../package.json" with { type: "json" };
import {
  acquireLock,
  clearStaleSocket,
  DaemonAlreadyRunningError,
  defaultIsAlive,
  ensureDir,
  loadOrCreateToken,
} from "./lifecycle.js";
import { createDaemonLog, type DaemonLog } from "./log.js";
import { RelayHub, type RelayHubOptions } from "./relay/hub.js";
import { type SessionRow, Store, toSession } from "./store.js";

export const DAEMON_VERSION: string = manifest.version;
export const DEFAULT_IDLE_EXIT_MS = 10 * 60_000;
export const SWEEP_INTERVAL_MS = 15_000;
/** A connection that has not finished the handshake by then is closed. */
const AUTH_TIMEOUT_MS = 5_000;
/** Unread messages one session may hold. */
const MAX_UNREAD_PER_SESSION = 1000;
/**
 * An offline session is removed this long after it went offline. The grace lets a session whose
 * host process is still alive come back with a heartbeat. Sessions already offline when the daemon
 * starts are removed at once.
 */
export const OFFLINE_GRACE_MS = 60_000;

/**
 * A busy session whose hooks have said nothing for this long is set idle by the sweep: a turn the
 * CLI never reported ending (cancelled mid-turn, a crash of the turn) must not keep it busy forever.
 */
export const STUCK_BUSY_MS = 30 * 60_000;

/** Time the daemon spends reading the process table for one `session.hostOf`. */
const HOST_OF_TIMEOUT_MS = 1_500;
/** Message bytes one daemon wake hands over: the text goes on a command line (\`codex queue\`). */
const DAEMON_WAKE_BYTES = 16_000;
/** First wait before a daemon wake is tried again; doubles up to the max. */
const WAKE_RETRY_MS = 15_000;
/** A wake still not a turn after this long counts as unread in status (see `stalledWoken`). */
const WOKEN_STALL_MS = 30_000;
const WAKE_RETRY_MAX_MS = 5 * 60_000;

/** Sender id on `system` messages made by the daemon itself (no session sent them). */
/** Permission requests one worker may have waiting at once. */
const MAX_ASKS_PER_WORKER = 5;

export const DAEMON_SENDER_ID = SessionId.parse("0".repeat(26));

export interface DaemonOptions {
  dataDir: string;
  socketPath?: string;
  /** Exit after this long with no online sessions. Default 10 minutes; `Infinity` disables. */
  idleExitMs?: number;
  now?: () => Date;
  isAlive?: (pid: number) => boolean;
  /** Liveness sweep period. Default 15 s. Mostly useful in tests. */
  sweepIntervalMs?: number;
  /** Called after the daemon shut itself down because it was idle. */
  onIdleExit?: () => void;
  /** Called after the daemon shut down because a client sent `daemon.shutdown`. */
  onShutdown?: () => void;
  /** Close connections that have not finished the handshake after this long. Default 5 s. */
  authTimeoutMs?: number;
  /**
   * The wake limit. Default: `CONVENO_AUTO_LIMIT` and `CONVENO_AUTO_WINDOW_MINUTES` from the
   * daemon's environment, else 20 automatic turns per hour and per chain.
   */
  autoLimits?: AutoLimits;
  /**
   * How `session.hostOf` reads the process table. Default: the OS, with a long-lived query helper
   * on Windows.
   */
  processIo?: ProcessIo;
  /** The platform whose path rules `session.byHost` uses to compare folders. Default: this process's. */
  platform?: NodeJS.Platform;
  /** Relay client options (tests replace the connection and the login). `false` disables it. */
  relay?: false | Omit<RelayHubOptions, "dataDir" | "host">;
  /**
   * Per-CLI wakers run by the daemon itself, for CLIs woken by running a command (Codex
   * `codex queue`). See `DaemonWake` and `Adapter.daemonWake`.
   */
  wakers?: Partial<Record<CliKind, DaemonWake>>;
}

export interface DaemonHandle {
  socketPath: string;
  close(): Promise<void>;
  /** Run one liveness and idle check now. Meant for tests with a fake clock. */
  sweep(): void;
  /** Tests only: the daemon's side of the relay, and a way to put a stand-in relay in place. */
  testRelay: {
    host: () => ReturnType<Daemon["relayHost"]>;
    set: (
      relay:
        | (Pick<RelayHub, "resolveRemote" | "stop"> &
            Partial<Pick<RelayHub, "sendRemote" | "sessionsChanged">>)
        | undefined,
    ) => void;
  };
}

interface Subscription {
  /** Absent: the subscriber gets every event (a `cli` connection that gave no session). */
  sessionId?: SessionId;
  topics: Set<EventName>;
}

interface Conn {
  socket: Socket;
  /** Set once `hello` has succeeded: the challenge the client must sign in `auth`. */
  challenge?: string;
  authed: boolean;
  /** What the client said it is in `hello`. */
  client?: ClientKind;
  sub?: Subscription;
  /** What the client said it is in `hello`. */
  kind?: ClientKind;
  queue: Promise<void>;
}

const CLI_TIER: Record<string, DeliveryTier> = {
  claude: "next_turn",
  codex: "next_turn",
  antigravity: "next_turn",
};
/** Retired listener ids remembered per session, so an old listener learns it was replaced. */
const RETIRED_LISTENERS_MAX = 64;

class Daemon {
  readonly conns = new Set<Conn>();
  /** Reaches the owner's other devices; set by startDaemon unless disabled. */
  relay?: RelayHub;
  private readonly deviceId;
  /**
   * The newest idle-wake listener of each session, the ids it replaced, and the connection it
   * asked on. The session counts as wakeable while that connection is open. In memory only.
   */
  private readonly listeners = new Map<
    string,
    { current: string; retired: string[]; conn?: Conn }
  >();
  /**
   * Messages the last wake handed each session, until its turn starts or ends. A requeue of
   * these makes the session idle again. In memory only.
   */
  private readonly woken = new Map<string, Set<string>>();
  /** Sessions a daemon waker is working on, so one session gets one wake at a time. */
  private readonly daemonWaking = new Set<string>();
  /** Daemon wakes to try again (after \`failed\` or the wake limit), by session. In memory only. */
  private readonly wakeRetry = new Map<string, { atMs: number; delayMs: number }>();
  /** Set when the daemon shuts down: closing connections must not touch the store any more. */
  stopping = false;
  /**
   * Sessions whose daemon waker answered \`unsupported\` (no \`queue\` in that binary, an ephemeral
   * thread): not asked again for them while the daemon runs, so a new daemon checks afresh. Other
   * sessions of the same CLI are still woken.
   */
  private readonly wakersOff = new Set<string>();
  /** When each session's last daemon wake was handed over, to tell a wake that never became a turn. */
  private readonly wokenAt = new Map<string, number>();
  private idleSince: number;
  private readonly startedMs: number;
  /** Permission requests of workers that wait for their spawner, by request id. In memory only. */
  /** When each session last sent a message (since this daemon started). */
  private readonly lastSent = new Map<string, string>();
  /** The model label a worker host reported at registration. Memory only. */
  private readonly modelLabels = new Map<string, string>();
  private readonly asks = new Map<
    string,
    {
      worker: string;
      spawner: string;
      resolve: (r: IpcResult<"permission.ask">) => void;
      timer: NodeJS.Timeout;
    }
  >();
  /** When each session went offline, for the removal grace. In memory only. */
  private readonly offlineSince = new Map<string, number>();
  /**
   * The MCP processes attached to each session (a window can have several: a reconnect, a thread's
   * second server). In memory only: a daemon that restarted learns them again, because every
   * process sends its pid with each heartbeat, and the session's own `pid` seeds the set.
   */
  private readonly attached = new Map<string, Set<number>>();
  /** When a hook last touched each session (a turn start or end, a delivery, a bind). In memory only. */
  private readonly hookAt = new Map<string, number>();
  /**
   * Sessions retired by an unregister without a pid (a Codex SessionEnd hook, an ACP host exiting).
   * Their heartbeats are refused, so a leftover MCP process cannot bring them back online.
   */
  private readonly retired = new Set<string>();

  constructor(
    readonly store: Store,
    private readonly token: string,
    private readonly now: () => Date,
    private readonly isAlive: (pid: number) => boolean,
    private readonly idleExitMs: number,
    private readonly requestIdleExit: () => void,
    private readonly requestShutdown: () => void,
    private readonly log: DaemonLog,
    private readonly authTimeoutMs: number = AUTH_TIMEOUT_MS,
    private readonly autoLimits: AutoLimits = autoLimitsFromEnv({}),
    private readonly processIo: ProcessIo = defaultProcessIo,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly wakers: Partial<Record<CliKind, DaemonWake>> = {},
    private readonly settingsPath?: string,
    private readonly leadLog?: string,
  ) {
    this.deviceId = store.deviceId();
    this.startedMs = now().getTime();
    this.idleSince = this.startedMs;
  }

  private iso = () => this.now().toISOString();

  /* ---- connection handling ---- */

  attach(socket: Socket): void {
    const conn: Conn = { socket, authed: false, queue: Promise.resolve() };
    this.conns.add(conn);
    const authTimer = setTimeout(() => {
      if (!conn.authed) socket.destroy();
    }, this.authTimeoutMs);
    authTimer.unref();
    const decoder = createLineDecoder();
    socket.on("data", (chunk) => {
      for (const frame of decoder.push(chunk)) {
        conn.queue = conn.queue.then(() => this.onFrame(conn, frame));
      }
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      this.conns.delete(conn);
      this.listenerGone(conn);
    });
    socket.on("error", () => socket.destroy());
  }

  private send(conn: Conn, obj: unknown, flushed?: () => void): void {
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

  private async onFrame(
    conn: Conn,
    frame: ReturnType<ReturnType<typeof createLineDecoder>["push"]>[number],
  ): Promise<void> {
    if (!frame.ok) {
      if (frame.error.code === "invalid_json") {
        this.send(
          conn,
          makeError(null, RpcErrorCode.ParseError, "Parse error: line is not valid JSON."),
        );
      } else {
        this.send(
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
        this.send(conn, makeError(parsed.id, RpcErrorCode.Unauthorized, unauthorizedMessage));
      } else {
        this.send(conn, makeError(parsed.id, code, parsed.error.message, parsed.error.data));
      }
      return;
    }
    const req = parsed.request;
    if (!conn.authed && req.method !== "hello" && req.method !== "auth") {
      this.send(conn, makeError(req.id, RpcErrorCode.Unauthorized, unauthorizedMessage));
      return;
    }
    if (req.method === "permission.ask") {
      // An ask stays open until answered, so it must not hold the connection's queue: the
      // worker's heartbeats travel on the same connection and would stall behind it.
      const started = (async () => this.dispatch(conn, req))();
      started.then(
        (result) => this.send(conn, makeResult(req.id, result)),
        (e) => this.sendError(conn, req.id, req.method, e),
      );
      return;
    }
    try {
      const result = await this.dispatch(conn, req);
      // The shutdown reply must reach the client before the connection is torn down.
      const flushed = req.method === "daemon.shutdown" ? this.requestShutdown : undefined;
      this.send(conn, makeResult(req.id, result), flushed);
    } catch (e) {
      this.sendError(conn, req.id, req.method, e);
      if (req.method === "hello" || req.method === "auth") conn.socket.end();
    }
  }

  private sendError(conn: Conn, id: RpcId, method: string, e: unknown): void {
    if (e instanceof ConvenoError) {
      this.send(conn, makeError(id, e.code, e.message));
    } else {
      this.log.error(`internal error in ${method}`, e);
      this.send(
        conn,
        makeError(
          id,
          RpcErrorCode.InternalError,
          `The Conveno daemon hit an internal error. Check the daemon log at ${this.log.path}, then run "conveno daemon stop" and try again.`,
        ),
      );
    }
  }

  /* ---- dispatch ---- */

  private dispatch(conn: Conn, req: ParsedIpcRequest): unknown | Promise<unknown> {
    switch (req.method) {
      case "hello":
        return this.hello(conn, req.params);
      case "auth":
        return this.auth(conn, req.params);
      case "session.register":
        return this.registerAsync(req.params);
      case "session.heartbeat": {
        const beat = this.heartbeat(req.params.sessionId, req.params.pid);
        if (req.params.model !== undefined)
          this.setModelLabel(req.params.sessionId, req.params.model);
        return beat;
      }
      case "session.unregister":
        return this.unregister(req.params.sessionId, req.params.pid);
      case "session.remove":
        return this.remove(req.params.sessionId);
      case "session.rename":
        return this.rename(req.params);
      case "session.setStatus":
        return this.setStatus(req.params);
      case "session.list":
        return this.list(req.params);
      case "session.byHost":
        return this.byHost(req.params);
      case "session.hostOf":
        return this.hostOf(req.params);
      case "session.setNative":
        return this.setNative(req.params);
      case "session.bind":
        return this.bind(req.params);
      case "session.setCwd":
        return this.setCwd(req.params);
      case "turn.start":
        return this.turnStart(req.params.sessionId);
      case "turn.end":
        return this.turnEnd(req.params);
      case "turn.wake":
        return this.turnWake(conn, req.params);
      case "daemon.shutdown":
        return { ok: true as const };
      case "orchestrator.claim":
        return this.claim(req.params.sessionId, req.params.via ?? "unknown");
      case "orchestrator.clear":
        return this.clearLead(conn);
      case "permission.ask":
        return this.permissionAsk(req.params);
      case "permission.answer":
        return this.permissionAnswer(req.params);
      case "message.send":
        return this.sendMessage(req.params);
      case "owner.send":
        return this.ownerSend(conn, req.params);
      case "message.recent":
        return this.recent(conn, req.params);
      case "message.inbox":
        return this.inbox(req.params);
      case "message.deliver":
        return this.deliver(req.params);
      case "message.ack":
        return this.ack(req.params);
      case "message.requeue":
        return this.requeue(req.params);
      case "events.subscribe":
        return this.subscribe(conn, req.params);
      case "relay.status":
      case "devices.list":
      case "devices.pair":
      case "devices.pairStatus":
      case "devices.pairConfirm":
      case "devices.revoke":
      case "devices.rename":
      case "devices.accept":
      case "devices.reset":
        return this.relayCall(req);
      default:
        throw new ConvenoError(
          RpcErrorCode.MethodNotFound,
          `Method not found: ${req.method}. This version of the Conveno daemon does not support it. Run "conveno daemon status" to see which version is running.`,
        );
    }
  }

  private hello(conn: Conn, p: IpcParams<"hello">) {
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
    conn.kind = p.client;
    conn.challenge = newAuthNonce();
    conn.client = p.client;
    return {
      protocolVersion: PROTOCOL_VERSION,
      daemonVersion: DAEMON_VERSION,
      proof: daemonProof(this.token, p.nonce),
      challenge: conn.challenge,
    };
  }

  private auth(conn: Conn, p: IpcParams<"auth">) {
    if (conn.challenge === undefined) {
      throw new ConvenoError(RpcErrorCode.Unauthorized, unauthorizedMessage);
    }
    if (!proofsMatch(p.proof, clientProof(this.token, conn.challenge))) {
      throw new ConvenoError(
        RpcErrorCode.Unauthorized,
        "The auth proof is wrong. The client must use the token in daemon.token in the Conveno data directory.",
      );
    }
    conn.authed = true;
    return { ok: true as const };
  }

  /* ---- helpers ---- */

  private named(rows: SessionRow[]): NamedSession[] {
    return rows.map((r) => ({ id: r.id, name: r.name, status: r.status }));
  }

  private requireSession(id: string): SessionRow {
    const row = this.store.getSession(id);
    if (!row) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `No session with id ${id}. Register the session again.`,
      );
    }
    return row;
  }

  private requireOnline(id: string): SessionRow {
    const row = this.requireSession(id);
    if (row.status === "offline") {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `Session "${row.name}" is offline. Register the session again.`,
      );
    }
    return row;
  }

  /** The wire view of a session. Its `deliveryTier` is the live one (`tierFor`). */
  private view(row: SessionRow): Session {
    const holder = effectiveHolder(this.store.holder(), this.named([row]));
    const tier = this.tierFor(row);
    return {
      ...toSession(
        { ...row, deliveryTier: tier },
        holder?.id === row.id,
        this.store.unreadCount(row.id) + this.stalledWoken(row.id),
      ),
      wakeable: tier === "live" || tier === "acp",
      ...(this.lastSent.has(row.id) ? { lastSentAt: this.lastSent.get(row.id) } : {}),
      ...(this.modelLabels.has(row.id) ? { model: this.modelLabels.get(row.id) } : {}),
    };
  }

  /** The orchestrator as routing sees it: the holder, if it is online. */
  private orchestratorNow(): SessionId | null {
    return effectiveHolder(this.store.holder(), this.named(this.store.allSessions()))?.id ?? null;
  }

  /* ---- events ---- */

  private emit(payload: EventPayload, onlyTo?: SessionId | readonly SessionId[]): void {
    const only = onlyTo === undefined || Array.isArray(onlyTo) ? onlyTo : [onlyTo];
    for (const c of this.conns) {
      const sub = c.sub;
      if (!sub?.topics.has(payload.event)) continue;
      // A global subscriber (no session) gets everything, once, whoever it was addressed to.
      if (only !== undefined && sub.sessionId !== undefined && !only.includes(sub.sessionId)) {
        continue;
      }
      this.send(c, makeEventNotification(payload));
    }
  }

  private emitSession(id: string, change: "registered" | "updated" | "unregistered" | "offline") {
    const row = this.store.getSession(id);
    if (row) this.emit({ event: "session.updated", data: { session: this.view(row), change } });
    this.relay?.sessionsChanged();
  }

  /** Every message that lands in a local mailbox goes through here. */
  private emitMessage(m: Message, recipient: SessionId): void {
    this.emit({ event: "message.received", data: { message: m } }, recipient);
    this.daemonWake(recipient);
  }

  /* ---- sessions ---- */

  private async detect(p: IpcParams<"session.register">) {
    if (p.repo) return p.repo;
    const found = await detectRepo(p.cwd, { exists: (path) => existsSync(path) });
    return found.root ? { root: found.root } : undefined;
  }

  /**
   * The session an MCP server of a one-window-per-host CLI attaches to: the online, non-ACP
   * session of the same CLI under the same host process (and in the same folder, for OpenCode,
   * whose server hosts every folder).
   */
  private attachTarget(p: IpcParams<"session.register">): SessionRow | undefined {
    if (p.acp || p.hostPid === undefined || !oneWindowPerHost(p.cli)) return undefined;
    return this.store
      .allSessions()
      .find(
        (r) =>
          r.status !== "offline" &&
          r.cli === p.cli &&
          r.deliveryTier !== "acp" &&
          r.hostPid === p.hostPid &&
          (p.cli !== "opencode" || samePath(r.cwd, p.cwd, this.platform)),
      );
  }

  /** The MCP pids attached to a session; seeded with the pid it registered with. */
  private attachedOf(row: SessionRow): Set<number> {
    let set = this.attached.get(row.id);
    if (!set) {
      set = new Set(row.pid === undefined ? [] : [row.pid]);
      this.attached.set(row.id, set);
    }
    return set;
  }

  private touchHook(id: string): void {
    this.hookAt.set(id, this.now().getTime());
  }

  register(p: IpcParams<"session.register">, repo?: { root: string; remoteUrlHash?: string }) {
    const window = this.attachTarget(p);
    if (window) {
      if (p.pid !== undefined) this.attachedOf(window).add(p.pid);
      this.store.updateSession(window.id, { lastSeenAt: this.iso() });
      return { session: this.view(this.store.getSession(window.id) ?? window) };
    }
    const id = newSessionId();
    const at = this.iso();
    const row = this.store.tx(() => {
      const named = this.named(this.store.allSessions());
      const base = baseName(repo?.root ?? p.cwd);
      const name =
        p.name !== undefined
          ? validateRename(id, p.name, named)
          : generateSessionName(p.cli, base, named);
      const parent = p.spawnedBy ? this.store.getSession(p.spawnedBy) : undefined;
      const r: SessionRow = {
        id,
        name,
        cli: p.cli,
        deviceId: this.deviceId,
        cwd: p.cwd,
        status: "idle",
        deliveryTier: p.acp ? "acp" : (CLI_TIER[p.cli] ?? "inbox"),
        spawned: p.spawned,
        spawnDepth: parent ? parent.spawnDepth + 1 : 0,
        autoRuns: [],
        turnHops: 0,
        startedAt: at,
        lastSeenAt: at,
      };
      if (p.cliVersion !== undefined) r.cliVersion = p.cliVersion;
      if (p.variant !== undefined) r.variant = p.variant;
      if (repo) {
        r.repoRoot = repo.root;
        if (repo.remoteUrlHash !== undefined) r.repoRemoteUrlHash = repo.remoteUrlHash;
      }
      if (p.pid !== undefined) r.pid = p.pid;
      if (p.hostPid !== undefined) r.hostPid = p.hostPid;
      if (p.hostPids !== undefined) r.hostPids = p.hostPids;
      if (p.spawnedBy !== undefined) r.spawnedBy = p.spawnedBy;
      this.store.insertSession(r);
      return r;
    });
    this.attachedOf(row);
    if (p.model !== undefined) this.setModelLabel(row.id, p.model);
    this.emitSession(row.id, "registered");
    this.claimPreferredLead(row);
    return { session: this.view(this.store.getSession(row.id) ?? row) };
  }

  /**
   * The saved preferred lead CLI takes the lead when it registers and nobody online leads. The
   * settings are read on each register, so a change needs no restart. It is the normal claim.
   */
  private claimPreferredLead(row: SessionRow): void {
    if (this.settingsPath === undefined) return;
    const settings = readSettings(this.settingsPath);
    if (settings.leadCli !== row.cli) return;
    // A lead must be one of the tools the user chose.
    if (settings.tools && !settings.tools.includes(row.cli)) return;
    if (this.orchestratorNow() !== null) return;
    this.claim(row.id, "preferred");
  }

  async registerAsync(p: IpcParams<"session.register">) {
    return this.register(p, await this.detect(p));
  }

  private heartbeat(sessionId: SessionId, pid?: number) {
    const row = this.requireSession(sessionId);
    if (this.retired.has(sessionId)) {
      throw new ConvenoError(RpcErrorCode.NotFound, `Session "${row.name}" ${SESSION_ENDED_TEXT}.`);
    }
    const at = this.iso();
    if (row.status !== "offline") {
      if (pid !== undefined) this.attachedOf(row).add(pid);
      this.store.updateSession(sessionId, { lastSeenAt: at });
      return { lastSeenAt: at };
    }
    // An offline session that heartbeats again comes back, unless its host died or its name was taken.
    const named = this.named(this.store.allSessions());
    const taken = named.some((s) => s.id !== sessionId && isOnline(s) && s.name === row.name);
    if ((row.hostPid !== undefined && !this.isAlive(row.hostPid)) || taken) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `Session "${row.name}" is offline and cannot come back. Register the session again.`,
      );
    }
    this.store.updateSession(sessionId, { status: "idle", lastSeenAt: at });
    if (pid !== undefined) this.attachedOf(row).add(pid);
    this.offlineSince.delete(sessionId);
    this.emitSession(sessionId, "updated");
    return { lastSeenAt: at };
  }

  /** The model label a session reports, as one line of plain text (it is shown in a terminal). */
  private setModelLabel(sessionId: SessionId, model: string): void {
    const clean = sanitizeLine(model);
    if (clean === "") this.modelLabels.delete(sessionId);
    else this.modelLabels.set(sessionId, clean);
  }

  private depart(sessionId: SessionId, change: "unregistered" | "offline"): void {
    const before = this.store.holder();
    const after = holderAfterDeparture(before, sessionId);
    const prevName = this.leadName(before);
    this.store.tx(() => {
      this.store.updateSession(sessionId, { status: "offline" });
      if (after !== before) this.store.setHolder(after);
    });
    this.logLead(prevName, before, after, "departed");
    this.listeners.delete(sessionId);
    this.woken.delete(sessionId);
    this.attached.delete(sessionId);
    this.hookAt.delete(sessionId);
    this.settleAsksOf(sessionId);
    this.offlineSince.set(sessionId, this.now().getTime());
    this.emitSession(sessionId, change);
    if (after !== before) {
      this.emit({
        event: "orchestrator.changed",
        data: { orchestrator: after, previous: before },
      });
    }
  }

  /**
   * With `pid`, that MCP process detaches and the session stays online while another is attached;
   * the session departs with its last one. Without `pid` it departs at once.
   */
  private unregister(sessionId: SessionId, pid?: number) {
    const row = this.requireSession(sessionId);
    if (row.status === "offline") return { ok: true as const };
    if (pid !== undefined) {
      const set = this.attachedOf(row);
      set.delete(pid);
      if (set.size > 0) {
        if (row.pid === pid) this.store.updateSession(sessionId, { pid: [...set][0] as number });
        return { ok: true as const };
      }
    }
    if (pid === undefined) this.retired.add(sessionId);
    this.depart(sessionId, "unregistered");
    return { ok: true as const };
  }

  /**
   * Delete a session and its mail (the app's "Remove this session"). The lead role goes with it.
   * A window that is still open registers again on its next heartbeat or tool call.
   */
  private remove(sessionId: SessionId) {
    const row = this.requireSession(sessionId);
    const shown = { ...this.view(row), status: "offline" as const };
    const before = this.store.holder();
    const after = holderAfterDeparture(before, sessionId);
    const prevName = this.leadName(before);
    this.store.tx(() => {
      if (after !== before) this.store.setHolder(after);
      this.store.deleteSession(sessionId);
    });
    this.logLead(prevName, before, after, "removed");
    this.listeners.delete(sessionId);
    this.woken.delete(sessionId);
    this.wokenAt.delete(sessionId);
    this.wakersOff.delete(sessionId);
    this.offlineSince.delete(sessionId);
    this.attached.delete(sessionId);
    this.hookAt.delete(sessionId);
    this.lastSent.delete(sessionId);
    this.modelLabels.delete(sessionId);
    this.settleAsksOf(sessionId);
    this.emit({ event: "session.updated", data: { session: shown, change: "unregistered" } });
    this.relay?.sessionsChanged();
    if (after !== before) {
      this.emit({
        event: "orchestrator.changed",
        data: { orchestrator: after, previous: before },
      });
    }
    return { ok: true as const };
  }

  private rename(p: IpcParams<"session.rename">) {
    const row = this.requireSession(p.sessionId);
    const name = validateRename(p.sessionId, p.name, this.named(this.store.allSessions()));
    if (name !== row.name) {
      this.store.updateSession(p.sessionId, { name });
      this.emitSession(p.sessionId, "updated");
    }
    return { session: this.view(this.requireSession(p.sessionId)) };
  }

  private setStatus(p: IpcParams<"session.setStatus">) {
    const row = this.requireSession(p.sessionId);
    if (row.status === "offline") {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `Session "${row.name}" is offline. Register the session again.`,
      );
    }
    if (p.status === "offline") {
      throw new ConvenoError(
        RpcErrorCode.InvalidParams,
        'Status "offline" is set by the daemon. Use idle, busy or waiting_on_question, or unregister the session.',
      );
    }
    const fields: { status?: typeof row.status; statusText?: string | null } = {};
    if (p.status !== undefined) fields.status = p.status;
    if (p.statusText !== undefined) {
      // One line of plain text: control characters and newlines would break the listing.
      const clean = p.statusText === null ? "" : sanitizeLine(p.statusText);
      fields.statusText = clean === "" ? null : clean;
    }
    this.store.updateSession(p.sessionId, fields);
    this.emitSession(p.sessionId, "updated");
    return { session: this.view(this.requireSession(p.sessionId)) };
  }

  private list(p: IpcParams<"session.list">) {
    const rows = this.store.allSessions().filter((r) => {
      if (r.status === "offline" && !p.includeOffline) return false;
      if (p.cli && r.cli !== p.cli) return false;
      if (p.repo && r.repoRoot !== p.repo && baseName(r.repoRoot ?? r.cwd) !== p.repo) return false;
      return true;
    });
    const remote = this.relay?.remoteSessions({ cli: p.cli, repo: p.repo }) ?? [];
    return { sessions: [...rows.map((r) => this.view(r)), ...remote] };
  }

  /**
   * Find the session a hook belongs to: the one online session whose `hostPid` equals `pid`.
   * Exact equality only, with no walk to farther ancestors, so a hook from a CLI that has no
   * session matches nothing. Two sessions under one CLI process are ambiguous, so the result is
   * null; the daemon never guesses. With `cwd`, the sessions that share the pid are narrowed to
   * those registered in the same folder (separators, trailing slash, case
   * on Windows), so several folders on one OpenCode 2.x server stay apart. Two sessions in one
   * folder still match nothing.
   */
  private byHost(p: IpcParams<"session.byHost">) {
    const { pid, cwd, nativeId } = p;
    // With `includeOffline`, a session in its removal grace still counts, after the online ones.
    const rows = this.store.allSessions().filter((r) => p.includeOffline || r.status !== "offline");
    const live = (list: SessionRow[]): SessionRow[] => {
      const online = list.filter((r) => r.status !== "offline");
      return online.length > 0 ? online : list;
    };
    if (nativeId !== undefined) {
      // The CLI named its own session: a miss means no session of this CLI owns that id yet, and a
      // guess by pid and folder could hand its messages to another session of the same host.
      const own = live(rows.filter((r) => r.nativeId === nativeId))[0];
      if (!own) return { session: null };
      // The same CLI session resumed in a second terminal: the id names the other terminal's
      // session, and the hook's process holds a session of its own, which takes its messages.
      // A process that holds none (an extension that only knows the id) gets the holder.
      const pids = [...(own.hostPid === undefined ? [] : [own.hostPid]), ...(own.hostPids ?? [])];
      if (pids.length === 0 || pids.includes(pid)) return { session: this.view(own) };
      const mine = this.pidHolders(rows, pid, cwd, live);
      return { session: this.view(mine.length === 1 ? (mine[0] as SessionRow) : own) };
    }
    const holders = this.pidHolders(rows, pid, cwd, live);
    const only = holders.length === 1 ? holders[0] : undefined;
    if (only) this.touchHook(only.id);
    return { session: only ? this.view(only) : null };
  }

  /** Sessions whose host is `pid` (in `cwd`, when given), online ones first. */
  private pidHolders(
    rows: SessionRow[],
    pid: number,
    cwd: string | undefined,
    live: (list: SessionRow[]) => SessionRow[],
  ): SessionRow[] {
    return live(
      rows.filter(
        (r) => r.hostPid === pid && (cwd === undefined || samePath(r.cwd, cwd, this.platform)),
      ),
    );
  }

  /**
   * Walk up from a hook's parent pid to its host CLI, for a hook that would otherwise read the
   * process table itself. With no online session of the hook's CLI there is nothing the hook could
   * deliver to, so it answers `online: false` without reading anything. The answer is only the
   * pid: the hook still goes through `byHost`, which decides whether a session owns it.
   * `complete: false` means the table could not be read here and the hook should read it itself.
   */
  private async hostOf(p: IpcParams<"session.hostOf">) {
    const any = this.store.allSessions().some((r) => r.status !== "offline" && r.cli === p.cli);
    if (!any) return { online: false, complete: true };
    const a = await readAncestry({
      ppid: p.ppid,
      timeoutMs: HOST_OF_TIMEOUT_MS,
      launcherPaths: p.launcherPaths ?? [],
      io: this.processIo,
    });
    return {
      online: true,
      complete: a.complete,
      ...(a.complete && a.hostPid !== undefined ? { hostPid: a.hostPid } : {}),
    };
  }

  /**
   * A hook records the CLI's own id for its session. One online session holds an id at a time,
   * so a CLI that reuses an id for a new session (a resumed thread) moves it there.
   */
  private setNative(p: IpcParams<"session.setNative">) {
    const row = this.requireOnline(p.sessionId);
    if (row.nativeId === p.nativeId) return { session: this.view(row) };
    const others = this.store
      .allSessions()
      .filter((r) => r.id !== row.id && r.nativeId === p.nativeId);
    this.store.tx(() => {
      for (const o of others) this.store.updateSession(o.id, { nativeId: null });
      this.store.updateSession(row.id, { nativeId: p.nativeId });
    });
    for (const o of others) this.emitSession(o.id, "updated");
    this.emitSession(row.id, "updated");
    // Messages that waited while the daemon could not reach the session can go now.
    this.daemonWake(row.id);
    return { session: this.view(this.requireSession(row.id)) };
  }

  /**
   * A desktop app session learns its workspace from a hook: the app starts Conveno in its install
   * folder, so the row moves to the folder the user has open. A name made from the old folder
   * follows it; a name the user chose stays. Only an app session moves (`variant` on the call may
   * mark one); a CLI row keeps the folder it registered with.
   */
  private async setCwd(p: IpcParams<"session.setCwd">) {
    const row = this.requireOnline(p.sessionId);
    const app = row.variant === "app" || p.variant === "app";
    if (!app) return { session: this.view(row) };
    const found = samePath(row.cwd, p.cwd, this.platform)
      ? undefined
      : await detectRepo(p.cwd, { exists: (path) => existsSync(path) });
    // The row may have changed while the repo was looked up.
    const cur = this.requireOnline(p.sessionId);
    const fields: Parameters<Store["updateSession"]>[1] = {};
    if (cur.variant !== "app") fields.variant = "app";
    if (found && !samePath(cur.cwd, p.cwd, this.platform)) {
      const oldBase = baseName(cur.repoRoot ?? cur.cwd);
      const prefix = generateSessionName(cur.cli, oldBase, []).replace(/1$/, "");
      const auto = cur.name.startsWith(prefix) && /^\d+$/.test(cur.name.slice(prefix.length));
      fields.cwd = p.cwd;
      fields.repoRoot = found.root ?? null;
      if (auto) {
        const others = this.named(this.store.allSessions().filter((r) => r.id !== cur.id));
        fields.name = generateSessionName(cur.cli, baseName(found.root ?? p.cwd), others);
      }
    }
    if (Object.keys(fields).length > 0) {
      this.store.updateSession(cur.id, fields);
      this.emitSession(cur.id, "updated");
    }
    return { session: this.view(this.requireSession(cur.id)) };
  }

  /**
   * The session of the window a hook runs in, among the online sessions of its CLI: the one under
   * its host process (and in its folder, when the hook says which). Codex shares one host process
   * between windows, so there it prefers a session that has no conversation yet, and takes a bound
   * one only when it is the only one. Null when it is ambiguous or none matches.
   */
  private windowRow(rows: SessionRow[], p: IpcParams<"session.bind">): SessionRow | undefined {
    if (p.hostPid === undefined) return undefined;
    const { cwd } = p;
    const cands = rows.filter(
      (r) => r.hostPid === p.hostPid && (cwd === undefined || samePath(r.cwd, cwd, this.platform)),
    );
    if (oneWindowPerHost(p.cli)) return cands.length === 1 ? cands[0] : undefined;
    const unbound = cands.filter((r) => r.nativeId === undefined);
    if (unbound.length > 0) return unbound.length === 1 ? unbound[0] : undefined;
    return cands.length === 1 ? cands[0] : undefined;
  }

  /**
   * `session.bind` from a hook that has only its parent pid. Answers without the hook walking the
   * process tree when the conversation settles it: exactly one online session of the CLI holds the
   * id, and the hook's parent is that session's host, or the hook starts no turn (a Stop or an
   * idle never moves a window), or that session is already busy. A conversation no window could
   * take (no session online, or a hook that is no turn start and every session has a
   * conversation) answers none. Anything else needs the host pid: `needsHost`. So only the turn
   * start of an idle conversation walks.
   */
  private bindWithoutHost(rows: SessionRow[], p: IpcParams<"session.bind">) {
    if (rows.length === 0) return { session: null };
    const holders = rows.filter((r) => r.nativeId === p.nativeId);
    const [holder] = holders;
    if (holders.length === 1 && holder) {
      const pids = [
        ...(holder.hostPid === undefined ? [] : [holder.hostPid]),
        ...(holder.hostPids ?? []),
      ];
      const own = p.ppid !== undefined && pids.includes(p.ppid);
      if (own || !p.turnStart || holder.status === "busy") {
        this.touchHook(holder.id);
        return { session: this.view(holder) };
      }
    } else if (
      holders.length === 0 &&
      !p.turnStart &&
      rows.every((r) => r.nativeId !== undefined)
    ) {
      return { session: null };
    }
    return { session: null, needsHost: true };
  }

  /**
   * Bind a conversation to the window's session (see `session.bind` in the protocol). The session
   * that holds the id wins; a caller with a session of its own is merged into it. Otherwise only a
   * turn start moves the window to the conversation, and a conversation that is not the window's
   * current one is ignored by every other hook. Replaces `setNative` for hooks and MCP servers.
   */
  private bind(p: IpcParams<"session.bind">) {
    const caller = p.sessionId === undefined ? undefined : this.requireOnline(p.sessionId);
    if (caller && caller.cli !== p.cli) return { session: null };
    const rows = this.store.allSessions().filter((r) => r.status !== "offline" && r.cli === p.cli);
    if (!caller && p.hostPid === undefined) return this.bindWithoutHost(rows, p);
    let holder = rows.find((r) => r.nativeId === p.nativeId);
    if (holder && !caller && p.hostPid !== undefined) {
      // The same conversation resumed in a second terminal: the id names the other terminal's
      // session, and this hook's process holds a session of its own, which the id moves to.
      const pids = [
        ...(holder.hostPid === undefined ? [] : [holder.hostPid]),
        ...(holder.hostPids ?? []),
      ];
      if (pids.length > 0 && !pids.includes(p.hostPid)) {
        const mine = rows.filter((r) => r.hostPid === p.hostPid);
        if (mine.length === 1 && mine[0]?.id !== holder.id) holder = undefined;
      }
    }
    if (holder) {
      if (caller && caller.id !== holder.id) return { session: this.merge(caller, holder, p.pid) };
      if (!caller) this.touchHook(holder.id);
      return { session: this.view(holder) };
    }
    const row = caller ?? this.windowRow(rows, p);
    if (!row) return { session: null };
    if (!caller) this.touchHook(row.id);
    // An old conversation finishing (a Stop, an idle) must not change the window's state. A window
    // that has no conversation yet has none to protect.
    if (row.nativeId !== undefined && !p.turnStart) return { session: null };
    const others = rows.filter((r) => r.id !== row.id && r.nativeId === p.nativeId);
    const moved = row.nativeId !== undefined;
    const stale = moved && row.status === "busy";
    this.store.tx(() => {
      for (const o of others) this.store.updateSession(o.id, { nativeId: null });
      this.store.updateSession(row.id, {
        nativeId: p.nativeId,
        // A turn of the old conversation can no longer report its end.
        ...(stale ? { status: "idle" as const, turnHops: 0 } : {}),
      });
    });
    if (moved) {
      // Listeners of the old conversation learn it on their next ask (`turn.wake` with a nativeId).
      this.listeners.delete(row.id);
      this.woken.delete(row.id);
    }
    for (const o of others) this.emitSession(o.id, "updated");
    this.emitSession(row.id, "updated");
    // Messages that waited while the daemon could not reach the session can go now.
    this.daemonWake(row.id);
    return { session: this.view(this.requireSession(row.id)) };
  }

  /**
   * Fold the session of an MCP process into the session that holds its conversation: the process
   * attaches to the survivor, the mail and the lead role move to it, and the caller's row goes.
   */
  private merge(from: SessionRow, into: SessionRow, pid: number | undefined): Session {
    const pids = this.attachedOf(into);
    for (const q of this.attachedOf(from)) pids.add(q);
    if (pid !== undefined) pids.add(pid);
    const before = this.store.holder();
    const lead = before === from.id;
    const prevName = this.leadName(before);
    this.store.tx(() => {
      this.store.moveMailbox(from.id, into.id);
      if (lead) this.store.setHolder(into.id);
      this.store.updateSession(into.id, { lastSeenAt: this.iso() });
      this.store.deleteSession(from.id);
    });
    if (lead) this.logLead(prevName, before, into.id, "merged");
    this.listeners.delete(from.id);
    this.woken.delete(from.id);
    this.attached.delete(from.id);
    this.hookAt.delete(from.id);
    this.offlineSince.delete(from.id);
    this.lastSent.delete(from.id);
    this.modelLabels.delete(from.id);
    this.relay?.sessionsChanged();
    if (lead) {
      this.emit({
        event: "orchestrator.changed",
        data: { orchestrator: into.id, previous: from.id },
      });
    }
    this.emitSession(into.id, "updated");
    // The moved mail may now wake the survivor.
    this.daemonWake(into.id);
    return this.view(this.requireSession(into.id));
  }

  /** Delete offline sessions and their mail. \`graceMs\` 0 removes every one at once. */
  private removeOffline(graceMs: number): void {
    const nowMs = this.now().getTime();
    const gone = this.store.allSessions().filter((r) => {
      if (r.status !== "offline") return false;
      const since = this.offlineSince.get(r.id) ?? Date.parse(r.lastSeenAt);
      return nowMs - since >= graceMs;
    });
    if (gone.length === 0) return;
    this.store.tx(() => {
      for (const r of gone) this.store.deleteSession(r.id);
    });
    for (const r of gone) {
      this.listeners.delete(r.id);
      this.woken.delete(r.id);
      this.wokenAt.delete(r.id);
      this.wakersOff.delete(r.id);
      this.offlineSince.delete(r.id);
      this.attached.delete(r.id);
      this.hookAt.delete(r.id);
      this.lastSent.delete(r.id);
      this.modelLabels.delete(r.id);
    }
  }

  /* ---- orchestrator ---- */

  private leadName(id: SessionId | null): string | null {
    return id ? (this.store.getSession(id)?.name ?? null) : null;
  }

  /** One line in `<dataDir>/logs/lead.log` when the holder changed. Never throws. */
  private logLead(
    previous: string | null,
    before: SessionId | null,
    after: SessionId | null,
    via: string,
  ): void {
    if (before === after || !this.leadLog) return;
    try {
      appendHookLog(
        this.leadLog,
        leadLogLine({ at: this.now(), lead: this.leadName(after), previous, via }),
      );
    } catch {
      // Ignored.
    }
  }

  private claim(sessionId: SessionId, via: string) {
    this.requireSession(sessionId);
    const rows = this.store.allSessions();
    const holder = this.store.holder();
    const res = claimOrchestrator(holder, sessionId, this.named(rows));
    const prevName = this.leadName(holder);
    const at = this.iso();
    const sent: Message[] = [];
    this.store.tx(() => {
      this.store.setHolder(res.orchestrator);
      for (const n of res.notices) {
        const m: Message = {
          id: newMessageId(),
          from: DAEMON_SENDER_ID,
          to: n.to,
          kind: "system",
          body: { event: n.event, detail: n.detail },
          urgent: false,
          createdAt: at,
        };
        this.store.insertMessage(m, n.to, at);
        sent.push(m);
      }
    });
    this.logLead(prevName, holder, res.orchestrator, via);
    if (res.notices.length > 0) {
      this.emit({
        event: "orchestrator.changed",
        data: { orchestrator: res.orchestrator, previous: res.previous },
      });
      this.emitSession(sessionId, "updated");
      if (res.previous) this.emitSession(res.previous, "updated");
      for (const m of sent) this.emitMessage(m, m.to as SessionId);
    }
    return { orchestrator: res.orchestrator, previous: res.previous };
  }

  /* ---- permission requests of workers ---- */

  /**
   * A worker asks its spawner to allow a tool call. Resolves when the spawner answers, when
   * `timeoutMs` passes, or when the worker goes away. The request lives in memory only.
   */
  private permissionAsk(p: IpcParams<"permission.ask">): Promise<IpcResult<"permission.ask">> {
    const worker = this.requireOnline(p.sessionId);
    const spawner = worker.spawnedBy ? this.store.getSession(worker.spawnedBy) : undefined;
    if (!spawner || spawner.status === "offline") {
      return Promise.resolve({ answer: "no_spawner" as const });
    }
    let mine = 0;
    for (const a of this.asks.values()) if (a.worker === worker.id) mine++;
    if (mine >= MAX_ASKS_PER_WORKER) {
      throw new ConvenoError(
        RpcErrorCode.LimitExceeded,
        `Session "${worker.name}" already has ${mine} permission requests waiting. Wait for an answer.`,
      );
    }
    let id = randomBytes(4).toString("base64url").slice(0, 6);
    while (this.asks.has(id)) id = randomBytes(4).toString("base64url").slice(0, 6);
    const what = `${p.title ?? "a tool call"} (${p.kind ?? "other"})`;
    const fallback = p.unanswered === "allow" ? "allow" : "deny";
    const at = this.iso();
    const m: Message = {
      id: newMessageId(),
      from: DAEMON_SENDER_ID,
      to: spawner.id,
      kind: "system",
      body: {
        event: "permission.asked",
        detail: `${worker.name} wants to run: ${what}. Answer with the answer_permission tool: request ${id}, answer allow, always or deny. No answer in ${p.timeoutMs >= 60_000 && p.timeoutMs % 60_000 === 0 ? `${p.timeoutMs / 60_000} min` : `${Math.round(p.timeoutMs / 1000)} s`}: ${fallback}.`,
      },
      urgent: false,
      createdAt: at,
    };
    this.store.insertMessage(m, spawner.id, at);
    this.emitMessage(m, spawner.id);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settleAsk(id, { answer: "unanswered" }), p.timeoutMs);
      timer.unref();
      this.asks.set(id, { worker: worker.id, spawner: spawner.id, resolve, timer });
    });
  }

  private permissionAnswer(p: IpcParams<"permission.answer">) {
    this.requireOnline(p.sessionId);
    const ask = this.asks.get(p.requestId);
    if (!ask) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `No permission request "${p.requestId}". It was already answered, or it expired.`,
      );
    }
    if (ask.spawner !== p.sessionId) {
      throw new ConvenoError(
        RpcErrorCode.PermissionRequired,
        `Only the session that spawned the worker can answer request "${p.requestId}".`,
      );
    }
    this.settleAsk(p.requestId, { answer: p.answer, by: p.sessionId });
    return { ok: true as const };
  }

  private settleAsk(id: string, result: IpcResult<"permission.ask">): void {
    const ask = this.asks.get(id);
    if (!ask) return;
    this.asks.delete(id);
    clearTimeout(ask.timer);
    ask.resolve(result);
  }

  /** The worker left: its waiting requests end as `worker_offline`. */
  private settleAsksOf(worker: string): void {
    for (const [id, a] of this.asks)
      if (a.worker === worker) this.settleAsk(id, { answer: "worker_offline" });
  }

  private clearLead(conn: Conn) {
    this.requireCli(conn, "clear the lead");
    const holder = this.store.holder();
    const res = clearOrchestrator(holder, this.named(this.store.allSessions()));
    const prevName = this.leadName(holder);
    const at = this.iso();
    const sent: Message[] = [];
    this.store.tx(() => {
      this.store.setHolder(null);
      for (const n of res.notices) {
        const m: Message = {
          id: newMessageId(),
          from: DAEMON_SENDER_ID,
          to: n.to,
          kind: "system",
          body: { event: n.event, detail: n.detail },
          urgent: false,
          createdAt: at,
        };
        this.store.insertMessage(m, n.to, at);
        sent.push(m);
      }
    });
    this.logLead(prevName, holder, null, "clear");
    if (holder !== null) {
      this.emit({ event: "orchestrator.changed", data: { orchestrator: null, previous: holder } });
      if (res.previous) this.emitSession(res.previous, "updated");
      for (const m of sent) this.emitMessage(m, m.to as SessionId);
    }
    return { previous: res.previous };
  }

  /* ---- messages ---- */

  private sendMessage(p: IpcParams<"message.send">) {
    const sender = this.requireSession(p.sessionId);
    if (sender.status === "offline") {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `Session "${sender.name}" is offline. Register the session again before sending.`,
      );
    }
    if (p.kind === "system") {
      throw new ConvenoError(
        RpcErrorCode.InvalidParams,
        'Messages of kind "system" are made by the Conveno daemon only. Send kind "text" instead.',
      );
    }
    const sent = this.deliverFrom(
      {
        id: sender.id,
        name: sender.name,
        cli: sender.cli,
        hops: sender.status === "busy" ? sender.turnHops : 0,
      },
      p,
    );
    // An ACP host reads this to tell whether its worker replied during a turn. Memory only.
    this.lastSent.set(sender.id, this.iso());
    return sent;
  }

  /** The recipient names the owner: `you`, or the id of a message the owner sent. */
  private isOwnerRecipient(to: string): boolean {
    return to === OWNER_ALIAS || to === OWNER_SESSION_ID;
  }

  /**
   * Route one message from \`sender\` (a session, or the owner) to a session, or to a session on
   * another device. The owner is not a session and has no inbox: a session cannot message \`you\`.
   */
  private deliverFrom(
    sender: { id: SessionId; name: string; cli?: CliKind; hops: number },
    p: {
      to: string;
      kind: Message["kind"];
      body: Message["body"];
      urgent: boolean;
      replyTo?: Message["id"];
    },
  ) {
    if (p.replyTo !== undefined && !this.store.hasMessage(p.replyTo)) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `Message ${p.replyTo} does not exist, so it cannot be replied to. Check the message id.`,
      );
    }
    const at = this.iso();
    const rows = this.store.allSessions();
    const make = (to: string): Message =>
      ({
        id: newMessageId(),
        from: sender.id,
        to,
        kind: p.kind,
        body: p.body,
        urgent: p.urgent,
        createdAt: at,
        fromName: sender.name,
        ...(sender.cli !== undefined ? { fromCli: sender.cli } : {}),
        ...(p.replyTo !== undefined ? { replyTo: p.replyTo } : {}),
      }) as Message;
    if (this.isOwnerRecipient(p.to)) {
      throw new ConvenoError(
        RpcErrorCode.InvalidParams,
        sender.id === OWNER_SESSION_ID
          ? "You cannot send a message to yourself."
          : "The user reads your replies in this session. Answer there instead of sending a message.",
      );
    }
    let target: NamedSession;
    try {
      target = resolveRecipient(p.to, this.named(rows), this.store.holder());
    } catch (e) {
      // No local session by that name or id: try the owner's other devices.
      const remote =
        e instanceof ConvenoError && e.code === RpcErrorCode.NotFound
          ? this.relay?.resolveRemote(p.to)
          : undefined;
      if (!remote) throw e;
      return this.sendToRemote(make(p.to), remote, sender.hops);
    }
    const targetRow = rows.find((r) => r.id === target.id) as SessionRow;
    if (this.store.unreadCount(targetRow.id) >= MAX_UNREAD_PER_SESSION) {
      throw new ConvenoError(
        RpcErrorCode.LimitExceeded,
        tooManyUnreadMessage(targetRow.name, MAX_UNREAD_PER_SESSION),
      );
    }
    const message = make(p.to);
    this.store.insertMessage(message, targetRow.id, at, sender.hops);
    this.emitMessage(message, targetRow.id);
    return {
      message,
      delivery: this.tierFor(targetRow),
      deliveredTo: { id: targetRow.id, name: targetRow.name },
    };
  }

  /* ---- the owner ---- */

  private requireCli(conn: Conn, what: string): void {
    if (conn.client !== "cli") {
      throw new ConvenoError(
        RpcErrorCode.Unauthorized,
        `Only the conveno command and app can ${what}. A session cannot act as the owner.`,
      );
    }
  }

  /** The last messages between sessions, oldest first, for the app's activity list. */
  private recent(conn: Conn, p: IpcParams<"message.recent">) {
    this.requireCli(conn, "list recent messages");
    const messages = this.store.recentMessages(p.limit).flatMap(({ message: m, recipient }) => {
      if (m.kind === "system") return [];
      const to = this.store.getSession(recipient);
      if (!to) return [];
      const said = sanitizeLine(m.kind === "text" ? firstLineOf(m.body.text) : m.body.goal);
      const chars = [...said];
      const text =
        chars.length > RECENT_TEXT_MAX ? `${chars.slice(0, RECENT_TEXT_MAX - 1).join("")}…` : said;
      return [
        {
          id: m.id,
          from: m.from,
          ...(m.fromName !== undefined ? { fromName: m.fromName } : {}),
          ...(m.fromCli !== undefined ? { fromCli: m.fromCli } : {}),
          to: to.id,
          toName: to.name,
          toCli: to.cli,
          text,
          createdAt: m.createdAt,
        },
      ];
    });
    return { messages: messages.reverse() };
  }

  private ownerSend(conn: Conn, p: IpcParams<"owner.send">) {
    this.requireCli(conn, "send as the owner");
    return this.deliverFrom(
      { id: OWNER_SESSION_ID, name: OWNER_ALIAS, hops: 0 },
      {
        to: p.to,
        kind: "text",
        body: { text: p.text },
        urgent: p.urgent,
        ...(p.replyTo !== undefined ? { replyTo: p.replyTo } : {}),
      },
    );
  }

  /**
   * \`acp\` for an ACP host. \`live\` while something can wake the session: a listener's connection
   * is open, or the session is busy in a turn a listener's CLI ends with its own hook (it continues
   * with what waits, then arms a new listener), or a daemon waker can reach it. Otherwise the CLI's
   * own tier.
   */
  private tierFor(row: SessionRow): DeliveryTier {
    if (row.deliveryTier === "acp") return "acp";
    if (this.listenerConnected(row.id)) return "live";
    if (row.status === "busy" && this.listeners.has(row.id)) return "live";
    if (this.daemonWakerFor(row)) return "live";
    return row.deliveryTier;
  }

  private listenerConnected(id: string): boolean {
    const conn = this.listeners.get(id)?.conn;
    return conn !== undefined && this.conns.has(conn) && !conn.socket.destroyed;
  }

  /** A connection closed: a listener that asked on it no longer makes its session wakeable. */
  private listenerGone(conn: Conn): void {
    if (this.stopping) return;
    for (const [id, rec] of this.listeners) {
      if (rec.conn !== conn) continue;
      rec.conn = undefined;
      this.emitSession(id, "updated");
    }
  }

  private daemonWakerFor(row: SessionRow): DaemonWake | undefined {
    if (row.nativeId === undefined || this.wakersOff.has(row.id)) return undefined;
    return this.wakers[row.cli];
  }

  /**
   * A message landed for \`id\`. When its CLI has a daemon waker, no listener is connected and the
   * session is idle, hand the waiting messages to the waker (under the wake limit, like
   * \`turn.wake\`, and under \`DAEMON_WAKE_BYTES\`, since they go on a command line). \`queued\`
   * and \`unknown\` keep them delivered (a wake that timed out may have landed: a requeue could
   * deliver them twice). \`failed\` and \`unsupported\` put them back; after \`failed\` or the wake
   * limit, the sweep tries again with a growing delay. One wake per session at a time.
   */
  private daemonWake(id: SessionId): void {
    if (this.daemonWaking.has(id)) return;
    const row = this.store.getSession(id);
    const wake = row?.status === "idle" && !this.listenerConnected(id) && this.daemonWakerFor(row);
    if (!row || !wake) {
      this.wakeRetry.delete(id);
      return;
    }
    const d = this.continueWith(row, true, false, DAEMON_WAKE_BYTES);
    if (d.messages.length === 0) {
      // Over the wake limit: try again once the window slides. Nothing that may wake: stop.
      const queued = this.store.entries(id, { states: ["queued"] });
      if (autoCandidates(queued, id).length > 0) this.scheduleWakeRetry(id);
      else this.wakeRetry.delete(id);
      return;
    }
    this.markWoken(id, d.messages);
    this.daemonWaking.add(id);
    const text = formatContinuation(d.messages, d.orchestrator, d.remaining);
    const session = this.view(this.requireSession(id));
    void (async () => {
      let outcome: WakeOutcome;
      try {
        outcome = await wake({
          session,
          text,
          messages: d.messages,
          ...(row.nativeId !== undefined ? { nativeId: row.nativeId } : {}),
        });
      } catch (e) {
        this.log.error(`${row.cli} waker failed`, e);
        outcome = "failed";
      }
      this.daemonWaking.delete(id);
      if (outcome === "queued" || outcome === "unknown" || this.stopping) {
        this.wakeRetry.delete(id);
        return;
      }
      if (outcome === "unsupported") {
        this.wakeRetry.delete(id);
        this.wakersOff.add(row.id);
        this.relay?.sessionsChanged();
      }
      if (this.store.getSession(id)?.status === "offline") {
        this.wakeRetry.delete(id);
        return;
      }
      this.requeueFor(
        id,
        d.messages.map((m) => m.id),
      );
      if (outcome === "failed") this.scheduleWakeRetry(id);
    })();
  }

  /** Try a daemon wake of \`id\` again later, each time waiting twice as long, up to a cap. */
  private scheduleWakeRetry(id: SessionId): void {
    const delayMs = Math.min(
      (this.wakeRetry.get(id)?.delayMs ?? 0) * 2 || WAKE_RETRY_MS,
      WAKE_RETRY_MAX_MS,
    );
    this.wakeRetry.set(id, { atMs: this.now().getTime() + delayMs, delayMs });
  }

  /** Run the daemon wakes whose retry is due. Called by the sweep. */
  private retryDaemonWakes(nowMs: number): void {
    for (const [id, r] of [...this.wakeRetry]) {
      if (r.atMs <= nowMs) this.daemonWake(id as SessionId);
    }
  }

  private markWoken(id: string, messages: readonly Message[]): void {
    this.woken.set(id, new Set(messages.map((m) => m.id)));
    this.wokenAt.set(id, this.now().getTime());
  }

  /**
   * Messages a wake handed over that no turn took up: the CLI accepted them but the turn never
   * started (Codex keeps queued input while a turn is interrupted). Counted as unread so status
   * shows them. A turn start or end clears \`woken\`.
   */
  private stalledWoken(id: string): number {
    const at = this.wokenAt.get(id);
    if (at === undefined || this.now().getTime() - at < WOKEN_STALL_MS) return 0;
    return this.woken.get(id)?.size ?? 0;
  }

  /**
   * Delivered messages go back to queued. When they are from the last wake and that wake made the
   * session busy, the wake never became a turn: the session is idle again and the wake does not
   * count against the limit.
   */
  private requeue(p: IpcParams<"message.requeue">) {
    this.requireSession(p.sessionId);
    return this.requeueFor(p.sessionId, p.ids);
  }

  private requeueFor(id: SessionId, ids: readonly Message["id"][]) {
    const woken = this.woken.get(id);
    const fromWake = woken !== undefined && ids.some((m) => woken.has(m));
    const res = this.store.tx(() => {
      const r = requeueEntries(this.store.entries(id, { ids: [...ids] }), ids);
      for (const e of r.changed) this.store.saveEntry(id, e);
      const row = this.requireSession(id);
      const idle = fromWake && r.changed.length > 0 && row.status === "busy";
      if (idle) {
        this.store.updateSession(id, {
          status: "idle",
          turnHops: 0,
          autoRuns: row.autoRuns.slice(0, -1),
        });
      }
      return { requeued: r.changed.length, idle };
    });
    if (fromWake) this.woken.delete(id);
    if (res.idle) this.emitSession(id, "updated");
    return { requeued: res.requeued };
  }

  /* ---- waking and turns ---- */

  /**
   * The user typed a prompt: the session is busy, and messages it sends start a new chain (0 hops).
   */
  private turnStart(sessionId: SessionId) {
    const row = this.requireOnline(sessionId);
    this.touchHook(sessionId);
    // A wake that a CLI runs as a user-looking turn (codex queue) fires this hook
    // too. That turn is a continuation of the chain, so it keeps its hops; only a prompt on a
    // session that no wake is working on starts a new chain.
    const fromWake = this.woken.has(sessionId) && row.status === "busy";
    this.woken.delete(sessionId);
    this.store.updateSession(
      sessionId,
      fromWake ? { status: "busy" } : { status: "busy", turnHops: 0 },
    );
    this.emitSession(sessionId, "updated");
    return { session: this.view(this.requireSession(sessionId)) };
  }

  /**
   * Hand the session its waiting messages to continue with, if the wake limit allows it.
   * On a hand-over the session is busy and its turn carries the hops. With `endOfTurn`, nothing
   * handed over means the session is now idle. One transaction.
   */
  private continueWith(
    row: SessionRow,
    allow: boolean,
    endOfTurn: boolean,
    maxBytes = RESPONSE_BUDGET_BYTES,
    maxChars?: number,
  ): TurnDelivery {
    const nowMs = this.now().getTime();
    const at = this.iso();
    const orchestrator = this.orchestratorNow();
    const res = this.store.tx(() => {
      const queued = this.store.entries(row.id, { states: ["queued"] });
      const candidates = allow ? autoCandidates(queued, row.id) : [];
      const decision = decideAutoContinue(
        { runs: row.autoRuns },
        candidates,
        nowMs,
        this.autoLimits,
      );
      if (decision.continue) {
        const fit = takeWithinBytes(candidates.slice(0, DELIVER_DEFAULT_LIMIT), maxBytes);
        const { taken, preview } =
          maxChars === undefined
            ? { taken: fit }
            : takeWithinChars(fit, maxChars, (ms, cut) =>
                formatContinuation(ms, orchestrator, queued.length - (cut ? 0 : ms.length)),
              );
        const updated = markDelivered(
          taken,
          taken.map((e) => e.message.id),
          at,
        );
        for (const e of updated) this.store.saveEntry(row.id, e);
        this.store.updateSession(row.id, {
          status: "busy",
          autoRuns: decision.runs,
          // A preview's message stays queued, but the turn it starts still carries its hops.
          turnHops: turnHops(preview ? fit.slice(0, 1) : taken),
        });
        if (preview) return { messages: [preview], remaining: queued.length };
        return { messages: updated.map((e) => e.message), remaining: queued.length - taken.length };
      }
      // Over the limit: the messages stay queued. The window slides on its own, so the next wake
      // or end of turn tries again; a message at the hop limit waits for the next prompt a person types.
      if (endOfTurn) this.store.updateSession(row.id, { status: "idle", turnHops: 0 });
      return { messages: [] as Message[], remaining: queued.length };
    });
    if (res.messages.length > 0) this.touchHook(row.id);
    const statusChanged =
      res.messages.length > 0 ? row.status !== "busy" : endOfTurn && row.status !== "idle";
    if (statusChanged) this.emitSession(row.id, "updated");
    return { ...res, orchestrator };
  }

  private turnEnd(p: IpcParams<"turn.end">): TurnDelivery {
    const row = this.requireOnline(p.sessionId);
    this.touchHook(p.sessionId);
    this.woken.delete(p.sessionId);
    // A session waiting on a question stays that way; only a busy turn ends.
    if (row.status === "waiting_on_question") return this.continueWith(row, false, false);
    return this.continueWith(row, p.allowContinue, true, RESPONSE_BUDGET_BYTES, p.maxChars);
  }

  /**
   * An idle-wake listener asks for work. The newest listener of a session wins: an older one gets
   * `superseded` and stops. A busy session is not woken; its messages wait for the end of the turn.
   */
  private turnWake(conn: Conn, p: IpcParams<"turn.wake">) {
    const row = this.requireOnline(p.sessionId);
    // The session moved to another conversation: this listener serves the old one and stops.
    if (p.nativeId !== undefined && row.nativeId !== undefined && p.nativeId !== row.nativeId) {
      return {
        messages: [],
        remaining: this.store.unreadCount(row.id),
        orchestrator: this.orchestratorNow(),
        superseded: true,
      };
    }
    const known = this.listeners.get(row.id);
    if (known?.retired.includes(p.listenerId)) {
      return {
        messages: [],
        remaining: this.store.unreadCount(row.id),
        orchestrator: this.orchestratorNow(),
        superseded: true,
      };
    }
    const wasConnected = this.listenerConnected(row.id);
    if (known?.current !== p.listenerId) {
      const retired = known ? [...known.retired, known.current].slice(-RETIRED_LISTENERS_MAX) : [];
      this.listeners.set(row.id, { current: p.listenerId, retired, conn });
      // Tell the replaced listener, which waits for events of this session, to ask again and stop.
      if (known) {
        this.emit(
          { event: "session.updated", data: { session: this.view(row), change: "updated" } },
          row.id,
        );
      }
    } else {
      known.conn = conn;
    }
    // The session became wakeable: other devices see the new tier.
    if (!wasConnected) this.relay?.sessionsChanged();
    const d = this.continueWith(
      row,
      row.status === "idle",
      false,
      RESPONSE_BUDGET_BYTES,
      p.maxChars,
    );
    if (d.messages.length > 0) this.markWoken(row.id, d.messages);
    return { ...d, superseded: false };
  }

  private inbox(p: IpcParams<"message.inbox">) {
    this.requireSession(p.sessionId);
    return this.readInboxOf(p.sessionId, p.unreadOnly, p.limit);
  }

  /** A mailbox's messages, oldest first, marked read. */
  private readInboxOf(id: SessionId, unreadOnly: boolean, limit: number) {
    const at = this.iso();
    return this.store.tx(() => {
      const entries = this.store.entries(id, unreadOnly ? { states: ["queued"] } : {});
      const res = readInbox(entries, { unreadOnly, limit, maxBytes: RESPONSE_BUDGET_BYTES }, at);
      const changed = new Set(res.returned.map((e) => e.message.id));
      for (const e of res.entries) if (changed.has(e.message.id)) this.store.saveEntry(id, e);
      // With unreadOnly only unread entries were loaded, so unreadCount is complete either way.
      return { messages: res.returned.map((e) => e.message), unreadCount: res.unreadCount };
    });
  }

  private deliver(p: IpcParams<"message.deliver">) {
    this.requireSession(p.sessionId);
    this.touchHook(p.sessionId);
    const at = this.iso();
    return this.store.tx(() => {
      const pending = pendingForInjection(this.store.entries(p.sessionId, { states: ["queued"] }));
      const fit = takeWithinBytes(pending.slice(0, p.limit), RESPONSE_BUDGET_BYTES);
      const { taken, preview } =
        p.maxChars === undefined
          ? { taken: fit }
          : takeWithinChars(fit, p.maxChars, (ms) => formatHookContext(ms));
      const updated = markDelivered(
        taken,
        taken.map((e) => e.message.id),
        at,
      );
      for (const e of updated) this.store.saveEntry(p.sessionId, e);
      // A preview's message stays queued, so the inbox tool still shows it in full.
      if (preview) return { messages: [preview], remaining: pending.length };
      return { messages: updated.map((e) => e.message), remaining: pending.length - taken.length };
    });
  }

  private ack(p: IpcParams<"message.ack">) {
    this.requireSession(p.sessionId);
    return this.ackFor(p.sessionId, p.ids);
  }

  private ackFor(id: SessionId, ids: Message["id"][]) {
    const at = this.iso();
    return this.store.tx(() => {
      const entries: MailboxEntry[] = this.store.entries(id, { ids });
      const res = ackEntries(entries, ids, at);
      for (const e of res.entries) this.store.saveEntry(id, e);
      return { acked: res.acked };
    });
  }

  /* ---- events ---- */

  private subscribe(conn: Conn, p: IpcParams<"events.subscribe">) {
    if (p.sessionId === undefined) {
      if (conn.client !== "cli") {
        throw new ConvenoError(
          RpcErrorCode.Unauthorized,
          "Pass sessionId to subscribe. Only the conveno command and app can subscribe to every event.",
        );
      }
    } else {
      this.requireSession(p.sessionId);
    }
    const topics = p.topics ?? [...EVENT_NAMES];
    conn.sub = {
      ...(p.sessionId !== undefined ? { sessionId: p.sessionId } : {}),
      topics: new Set(topics),
    };
    return { subscribed: topics };
  }

  /* ---- relay (other devices) ---- */

  private relayCall(req: ParsedIpcRequest): unknown {
    const relay = this.relay;
    if (!relay) {
      throw new ConvenoError(RpcErrorCode.MethodNotFound, "The relay is disabled in this daemon.");
    }
    switch (req.method) {
      case "relay.status":
        return relay.status();
      case "devices.list":
        return relay.devices();
      case "devices.pair":
        return relay.pairStart(req.params);
      case "devices.pairStatus":
        return relay.pairStatus(req.params);
      case "devices.pairConfirm":
        return relay.pairConfirm(req.params);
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

  private sendToRemote(message: Message, target: Session, hops: number) {
    (this.relay as RelayHub).sendRemote(target, message, hops);
    return {
      message,
      delivery: target.deliveryTier,
      deliveredTo: { id: target.id, name: target.name },
    };
  }

  /** The daemon side of the relay: local sessions out, remote messages in. */
  relayHost() {
    return {
      log: this.log,
      localSessions: (): Session[] =>
        this.store
          .allSessions()
          .filter((r) => r.status !== "offline")
          .map((r) => {
            // The CLI's own session id stays on this machine.
            const { nativeId: _n, ...s } = this.view(r);
            return s;
          }),
      deliverLocal: (m: Message, to: SessionId, hops = 0): BounceReason | undefined => {
        if (m.kind === "system") return "not_allowed";
        const row = this.store.getSession(to);
        if (!row) return "session_gone";
        if (row.status === "offline") return "session_offline";
        if (this.store.hasMessage(m.id)) return undefined;
        if (this.store.unreadCount(row.id) >= MAX_UNREAD_PER_SESSION) return "mailbox_full";
        this.store.insertMessage(m, row.id, this.iso(), hops);
        this.emitMessage(m, row.id);
        return undefined;
      },
      notify: (to: SessionId, event: string, detail: string): void => {
        if (!this.store.getSession(to)) return;
        const m: Message = {
          id: newMessageId(),
          from: DAEMON_SENDER_ID,
          to,
          kind: "system",
          body: { event, detail: detail.slice(0, 2_000) },
          urgent: false,
          createdAt: this.iso(),
        };
        this.store.insertMessage(m, to, this.iso());
        this.emitMessage(m, to);
      },
    };
  }

  /* ---- liveness and idle ---- */

  /** Remove every offline session at once. The daemon does this when it starts. */
  removeAllOffline(): void {
    this.removeOffline(0);
  }

  /** A busy session no hook has touched for `STUCK_BUSY_MS` is idle: its turn end never came. */
  private clearStuckBusy(row: SessionRow, nowMs: number): void {
    if (row.status !== "busy") return;
    const last = this.hookAt.get(row.id) ?? Math.max(Date.parse(row.startedAt), this.startedMs);
    if (nowMs - last <= STUCK_BUSY_MS) return;
    this.store.updateSession(row.id, { status: "idle", turnHops: 0 });
    this.woken.delete(row.id);
    this.emitSession(row.id, "updated");
  }

  sweep(): void {
    const nowMs = this.now().getTime();
    this.removeOffline(OFFLINE_GRACE_MS);
    this.retryDaemonWakes(nowMs);
    let online = 0;
    const rows = this.store.allSessions();
    for (const row of rows) {
      if (row.status === "offline") continue;
      // Sessions that outlived a daemon restart get one full window to heartbeat again.
      const lastSeenMs = Math.max(Date.parse(row.lastSeenAt), this.startedMs);
      const verdict = evaluateLiveness({ lastSeenMs, hostPid: row.hostPid }, nowMs, this.isAlive);
      if (statusAfterLiveness(row.status, verdict) === "offline") {
        this.depart(row.id, "offline");
        continue;
      }
      online++;
      const pids = this.attached.get(row.id);
      if (pids) for (const q of [...pids]) if (!this.isAlive(q)) pids.delete(q);
      this.clearStuckBusy(row, nowMs);
    }
    if (online > 0) {
      this.idleSince = nowMs;
    } else if (nowMs - this.idleSince >= this.idleExitMs) {
      this.requestIdleExit();
    }
  }
}

/** Do two directory paths name the same place, ignoring trailing separators (and case on Windows)? */
function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+$/, "");
    return platform === "win32" ? s.replace(/\\/g, "/").toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

const unauthorizedMessage =
  "Finish the handshake first: call hello, then auth. Both use the token in daemon.token in the Conveno data directory.";

/** Start the relay client. A broken relay state is logged and leaves the daemon local-only. */
function startRelay(
  daemon: Daemon,
  opts: DaemonOptions,
  relayOpts: Omit<RelayHubOptions, "dataDir" | "host">,
): void {
  try {
    const hub = new RelayHub({
      clientVersion: DAEMON_VERSION,
      ...relayOpts,
      dataDir: opts.dataDir,
      host: daemon.relayHost(),
    });
    hub.start();
    daemon.relay = hub;
  } catch (e) {
    daemon.relayHost().log.error("relay: could not start; the daemon runs local-only", e);
  }
}

/** Start convenod: take the lock, open the database, listen on the socket. */
export async function startDaemon(opts: DaemonOptions): Promise<DaemonHandle> {
  const platform = process.platform;
  const paths = dataPaths(platform, opts.dataDir);
  const socketPath = opts.socketPath ?? defaultSocketPath(platform, process.env, homedir());
  if (isSocketPathTooLong(socketPath, platform)) {
    throw new Error(socketPathTooLongMessage(socketPath, platform));
  }
  const now = opts.now ?? (() => new Date());
  const isAlive = opts.isAlive ?? defaultIsAlive;
  // Windows has no cheap read of the process table, so the daemon keeps one query helper running.
  const walker =
    opts.processIo === undefined && platform === "win32"
      ? createWmiWalker({ scriptPath: join(opts.dataDir, "wmi-walk.js") })
      : undefined;
  const processIo: ProcessIo =
    opts.processIo ?? (walker ? { ...defaultProcessIo, walk: walker.walk } : defaultProcessIo);

  ensureDir(opts.dataDir);
  const releaseLock = await acquireLock(paths.lock, socketPath);
  let store: Store | undefined;
  let server: Server | undefined;
  try {
    const token = loadOrCreateToken(paths.token);
    store = new Store(paths.database);
    if (platform !== "win32" && !socketPath.startsWith("\\\\")) ensureDir(dirname(socketPath));
    await clearStaleSocket(socketPath);

    let closing: Promise<void> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const daemonLog = createDaemonLog(paths.daemonLog, { now });
    const daemon = new Daemon(
      store,
      token,
      now,
      isAlive,
      opts.idleExitMs ?? DEFAULT_IDLE_EXIT_MS,
      () => {
        void close().then(() => opts.onIdleExit?.());
      },
      () => {
        void close().then(() => opts.onShutdown?.());
      },
      daemonLog,
      opts.authTimeoutMs ?? AUTH_TIMEOUT_MS,
      opts.autoLimits ?? autoLimitsFromEnv(process.env),
      processIo,
      opts.platform,
      opts.wakers ?? {},
      paths.settings,
      leadLogPath(opts.dataDir),
    );
    daemon.removeAllOffline();

    const srv = createServer((socket) => daemon.attach(socket));
    server = srv;
    await new Promise<void>((resolve, reject) => {
      srv.once("error", (e: NodeJS.ErrnoException) =>
        reject(e.code === "EADDRINUSE" ? new DaemonAlreadyRunningError(`socket ${socketPath}`) : e),
      );
      srv.listen(socketPath, () => resolve());
    });
    if (platform !== "win32" && !socketPath.startsWith("\\\\")) chmodSync(socketPath, 0o600);

    if (opts.relay !== false) startRelay(daemon, opts, opts.relay ?? {});

    timer = setInterval(() => daemon.sweep(), opts.sweepIntervalMs ?? SWEEP_INTERVAL_MS);
    timer.unref();

    const liveStore = store;
    function close(): Promise<void> {
      closing ??= (async () => {
        if (timer) clearInterval(timer);
        daemon.stopping = true;
        walker?.close();
        daemon.relay?.stop();
        // Stop accepting first, then drop the open connections, then let go of the files.
        const stopped = new Promise<void>((resolve) => srv.close(() => resolve()));
        for (const c of daemon.conns) c.socket.destroy();
        await stopped;
        liveStore.close();
        if (platform !== "win32" && !socketPath.startsWith("\\\\"))
          rmSync(socketPath, { force: true });
        releaseLock();
      })();
      return closing;
    }

    return {
      socketPath,
      close,
      sweep: () => daemon.sweep(),
      testRelay: {
        host: () => daemon.relayHost(),
        set: (relay) => {
          daemon.relay = (relay && { sessionsChanged: () => {}, ...relay }) as RelayHub | undefined;
        },
      },
    };
  } catch (e) {
    server?.close();
    store?.close();
    releaseLock();
    throw e;
  }
}

/** The first line of a text that has something on it. */
function firstLineOf(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
}
