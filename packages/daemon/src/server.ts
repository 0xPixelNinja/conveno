import { chmodSync, existsSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AutoLimits,
  ackEntries,
  acpTranscript,
  autoCandidates,
  autoLimitsFromEnv,
  baseName,
  ConvenoError,
  claimOrchestrator,
  clearOrchestrator,
  clientProof,
  createWmiWalker,
  daemonProof,
  dataPaths,
  decideAutoContinue,
  defaultProcessIo,
  detectRepo,
  effectiveHolder,
  evaluateLiveness,
  generateSessionName,
  holderAfterDeparture,
  isOnline,
  type MailboxEntry,
  markDelivered,
  type NamedSession,
  nameMatchesPattern,
  newAuthNonce,
  type ProcessIo,
  pauseLabel,
  pendingForInjection,
  proofsMatch,
  RESPONSE_BUDGET_BYTES,
  readAncestry,
  readInbox,
  resolveRecipient,
  samePath,
  statusAfterLiveness,
  type TranscriptEnv,
  type TranscriptReader,
  takeWithinBytes,
  tooManyUnreadMessage,
  turnHops,
  validateRename,
} from "@conveno/core";
import {
  type AutoPauseReason,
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
  type PeekTurn,
  PROTOCOL_VERSION,
  parseIpcRequest,
  RpcErrorCode,
  type RpcId,
  type Session,
  SessionId,
  sanitizeLine,
  socketPathTooLongMessage,
  type TurnDelivery,
} from "@conveno/protocol";
import {
  acquireLock,
  clearStaleSocket,
  DaemonAlreadyRunningError,
  defaultIsAlive,
  ensureDir,
  loadOrCreateToken,
} from "./lifecycle.js";
import { createDaemonLog, type DaemonLog } from "./log.js";
import { createNotifier, type Notifier, noopNotifier, ownerNoticeText } from "./notify.js";
import { preparePeek } from "./peek.js";
import { RelayHub, type RelayHubOptions } from "./relay/hub.js";
import { type SessionRow, Store, toSession } from "./store.js";
import { TicketService } from "./tickets.js";

export const DAEMON_VERSION = "0.2.0-rc.5";
export const DEFAULT_IDLE_EXIT_MS = 10 * 60_000;
export const SWEEP_INTERVAL_MS = 15_000;
/** A connection that has not finished the handshake by then is closed. */
export const AUTH_TIMEOUT_MS = 5_000;
/** Unread messages one session may hold. */
export const MAX_UNREAD_PER_SESSION = 1000;
/**
 * How long an offline session stays listed (`conveno status --all`) before the sweep deletes it.
 * A closed session does not come back after a day: it returns only while its host process is alive,
 * and a new run of the CLI registers as a new session. 24 h keeps a working day's history visible
 * without piling up months of test sessions. It applies only when nothing is waiting for it.
 */
/** The owner's mailbox keeps this many newest messages, and read ones for this long. */
export const OWNER_KEEP_MESSAGES = 500;
export const OWNER_READ_KEEP_MS = 30 * 24 * 3_600_000;
const OWNER_PRUNE_EVERY_MS = 3_600_000;

export const PRUNE_OFFLINE_AFTER_MS = 24 * 3_600_000;
/**
 * An offline session that a newer live session has replaced (same name, CLI and repo) is deleted
 * after this grace. It cannot come back: a heartbeat is refused while another live session holds
 * its name.
 */
export const PRUNE_SUPERSEDED_AFTER_MS = 5 * 60_000;
/**
 * An offline session with unread (queued) messages keeps them this long, whatever the other rules
 * say, so mail sent to a closed session survives a weekend. Then the session and its mailbox go.
 */
export const PRUNE_UNREAD_AFTER_MS = 7 * 24 * 3_600_000;
/**
 * An offline session whose folder is missing is forgotten after this grace, not at once, so a
 * drive or network share that is briefly unavailable does not wipe its sessions.
 */
export const PRUNE_MISSING_FOLDER_AFTER_MS = 5 * 60_000;

/** Time the daemon spends reading the process table for one `session.hostOf`. */
const HOST_OF_TIMEOUT_MS = 1_500;

/** Sender id on `system` messages made by the daemon itself (no session sent them). */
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
  /** Does a path exist on disk. Default `existsSync`. The sweep uses it to forget sessions whose folder is gone. */
  pathExists?: (path: string) => boolean;
  /**
   * The auto-mode limit. Default: `CONVENO_AUTO_LIMIT` and `CONVENO_AUTO_WINDOW_MINUTES` from the
   * daemon's environment, else 20 automatic turns per hour and per chain.
   */
  autoLimits?: AutoLimits;
  /** Where each CLI's transcript is read for `session.peek`. Default: none, so peek answers "not supported". */
  transcripts?: Partial<Record<CliKind, TranscriptReader>>;
  /** Home directory, platform and environment the transcript readers use. Default: this process's. */
  transcriptEnv?: TranscriptEnv;
  /**
   * How `session.hostOf` reads the process table. Default: the OS, with a long-lived query helper
   * on Windows.
   */
  processIo?: ProcessIo;
  /** Desktop notifications for the owner. Default: the OS notifier (off under CI and tests). */
  notifier?: Notifier;
  /** Relay client options (tests replace the connection and the login). `false` disables it. */
  relay?: false | Omit<RelayHubOptions, "dataDir" | "host">;
}

export interface DaemonHandle {
  socketPath: string;
  close(): Promise<void>;
  /** Run one liveness and idle check now. Meant for tests with a fake clock. */
  sweep(): void;
  /** Tests only: the daemon's side of the relay, and a way to put a stand-in relay in place. */
  testRelay: {
    host: () => ReturnType<Daemon["relayHost"]>;
    set: (relay: Pick<RelayHub, "resolveRemote" | "stop"> | undefined) => void;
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
  /** What the client said it is in `hello`. Ticket answers by a person need `cli`. */
  client?: ClientKind;
  sub?: Subscription;
  /** What the client said it is in `hello`. */
  kind?: ClientKind;
  queue: Promise<void>;
}

const CLI_TIER: Record<string, DeliveryTier> = {
  claude: "next_turn",
  codex: "next_turn",
  cursor: "next_turn",
  copilot: "next_turn",
  antigravity: "next_turn",
};
/**
 * CLIs whose adapter can wake an idle session in auto mode (Claude Code's asyncRewake listener,
 * the OpenCode plugin). A message to such a session in auto mode is reported as `live`.
 */
const CLI_WAKE = new Set<string>(["claude", "opencode"]);
/** Retired listener ids remembered per session, so an old listener learns it was replaced. */
const RETIRED_LISTENERS_MAX = 64;

class Daemon {
  readonly conns = new Set<Conn>();
  /** Reaches the owner's other devices; set by startDaemon unless disabled. */
  relay?: RelayHub;
  private readonly deviceId;
  /** The newest idle-wake listener of each session, and the ids it replaced. In memory only. */
  private readonly listeners = new Map<string, { current: string; retired: string[] }>();
  private idleSince: number;
  private readonly startedMs: number;
  private ownerPrunedMs = 0;
  private readonly tickets: TicketService;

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
    private readonly pathExists: (path: string) => boolean = existsSync,
    private readonly autoLimits: AutoLimits = autoLimitsFromEnv({}),
    private readonly transcripts: Partial<Record<CliKind, TranscriptReader>> = {},
    private readonly transcriptEnv: TranscriptEnv = {
      home: homedir(),
      platform: process.platform,
      env: process.env,
    },
    private readonly processIo: ProcessIo = defaultProcessIo,
    private readonly notifier: Notifier = noopNotifier,
  ) {
    this.deviceId = store.deviceId();
    this.startedMs = now().getTime();
    this.idleSince = this.startedMs;
    this.tickets = new TicketService({
      store,
      iso: () => this.iso(),
      requireSession: (id) => this.requireSession(id),
      resolve: (to) => this.resolveOnline(to),
      holder: () => effectiveHolder(store.holder(), this.named(store.allSessions()))?.id ?? null,
      queue: (message, to, limit) => this.queueMessage(message, to, limit),
      emit: (payload, onlyTo) => this.emit(payload, onlyTo),
      daemonSender: DAEMON_SENDER_ID,
      notify: (item) => this.notifier.notify(item),
    });
  }

  private iso = () => this.now().toISOString();

  closeNotifier(): void {
    this.notifier.close();
  }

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
      case "session.heartbeat":
        return this.heartbeat(req.params.sessionId);
      case "session.unregister":
        return this.unregister(req.params.sessionId);
      case "session.rename":
        return this.rename(req.params);
      case "session.setStatus":
        return this.setStatus(req.params);
      case "session.list":
        return this.list(req.params);
      case "session.byHost":
        return this.byHost(req.params.pid, req.params.cwd);
      case "session.hostOf":
        return this.hostOf(req.params);
      case "session.forget":
        return this.forget(req.params);
      case "session.setAuto":
        return this.setAuto(req.params);
      case "turn.start":
        return this.turnStart(req.params.sessionId);
      case "turn.end":
        return this.turnEnd(req.params);
      case "turn.wake":
        return this.turnWake(req.params);
      case "session.setCliInfo":
        return this.setCliInfo(req.params);
      case "session.setPeekable":
        return this.setPeekable(req.params);
      case "session.peek":
        return this.peek(conn, req.params);
      case "daemon.shutdown":
        return { ok: true as const };
      case "orchestrator.claim":
        return this.claim(req.params.sessionId);
      case "orchestrator.clear":
        return this.clearLead(conn);
      case "message.send":
        return this.sendMessage(req.params);
      case "message.history":
        return this.messageHistory(conn, req.params);
      case "owner.inbox":
        return this.ownerInbox(conn, req.params);
      case "owner.ack":
        return this.ownerAck(conn, req.params);
      case "owner.send":
        return this.ownerSend(conn, req.params);
      case "message.inbox":
        return this.inbox(req.params);
      case "message.deliver":
        return this.deliver(req.params);
      case "message.ack":
        return this.ack(req.params);
      case "events.subscribe":
        return this.subscribe(conn, req.params);
      case "ticket.create":
        return this.tickets.create(req.params);
      case "ticket.answer":
        return this.tickets.answer(req.params, conn.client);
      case "ticket.list":
        return this.tickets.list(req.params, conn.client);
      case "ticket.cancel":
        return this.tickets.cancel(req.params, conn.client);
      case "permission.relay":
        return this.tickets.relay(req.params, conn.client);
      case "permission.request":
        return this.tickets.request(req.params);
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

  private view(row: SessionRow): Session {
    const holder = effectiveHolder(this.store.holder(), this.named([row]));
    return toSession(row, holder?.id === row.id, this.store.unreadCount(row.id));
  }

  /** The orchestrator as routing sees it: the holder, if it is online. */
  private orchestratorNow(): SessionId | null {
    return effectiveHolder(this.store.holder(), this.named(this.store.allSessions()))?.id ?? null;
  }

  /** The online session a recipient names (`orchestrator`, a name or an id). */
  private resolveOnline(to: string): SessionRow {
    const rows = this.store.allSessions();
    const found = resolveRecipient(to, this.named(rows), this.store.holder());
    return rows.find((r) => r.id === found.id) as SessionRow;
  }

  /**
   * Queue a message for a session, or for the owner, and tell its subscriber. `limit` applies the
   * unread cap.
   */
  private queueMessage(
    message: Message,
    row: Pick<SessionRow, "id" | "name">,
    limit: boolean,
  ): void {
    if (limit && this.store.unreadCount(row.id) >= MAX_UNREAD_PER_SESSION) {
      throw new ConvenoError(
        RpcErrorCode.LimitExceeded,
        tooManyUnreadMessage(row.name, MAX_UNREAD_PER_SESSION),
      );
    }
    this.store.insertMessage(message, row.id, message.createdAt);
    this.emitMessage(message, row.id);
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

  private emitMessage(m: Message, recipient: SessionId): void {
    this.emit({ event: "message.received", data: { message: m } }, recipient);
  }

  /* ---- sessions ---- */

  private async detect(p: IpcParams<"session.register">) {
    if (p.repo) return p.repo;
    const found = await detectRepo(p.cwd, { exists: (path) => existsSync(path) });
    return found.root ? { root: found.root } : undefined;
  }

  register(p: IpcParams<"session.register">, repo?: { root: string; remoteUrlHash?: string }) {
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
        // A session Conveno spawned takes work by default; one a person opened does not.
        auto: p.auto ?? (p.spawned || p.spawnedBy !== undefined),
        autoExplicit: false,
        autoRuns: [],
        turnHops: 0,
        startedAt: at,
        lastSeenAt: at,
      };
      if (p.cliVersion !== undefined) r.cliVersion = p.cliVersion;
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
    this.emitSession(row.id, "registered");
    return { session: this.view(row) };
  }

  async registerAsync(p: IpcParams<"session.register">) {
    return this.register(p, await this.detect(p));
  }

  private heartbeat(sessionId: SessionId) {
    const row = this.requireSession(sessionId);
    const at = this.iso();
    if (row.status !== "offline") {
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
    this.emitSession(sessionId, "updated");
    return { lastSeenAt: at };
  }

  private depart(sessionId: SessionId, change: "unregistered" | "offline"): void {
    const before = this.store.holder();
    const after = holderAfterDeparture(before, sessionId);
    this.store.tx(() => {
      this.store.updateSession(sessionId, { status: "offline" });
      if (after !== before) this.store.setHolder(after);
    });
    this.listeners.delete(sessionId);
    this.emitSession(sessionId, change);
    if (after !== before) {
      this.emit({
        event: "orchestrator.changed",
        data: { orchestrator: after, previous: before },
      });
    }
  }

  private unregister(sessionId: SessionId) {
    const row = this.requireSession(sessionId);
    if (row.status !== "offline") this.depart(sessionId, "unregistered");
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
      if (!p.includeOffline && r.status === "offline") return false;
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
   * those registered in the same folder (same comparison as peek: separators, trailing slash, case
   * on Windows), so several folders on one OpenCode 2.x server stay apart. Two sessions in one
   * folder still match nothing.
   */
  private byHost(pid: number, cwd?: string) {
    const holders = this.store
      .allSessions()
      .filter(
        (r) =>
          r.status !== "offline" &&
          r.hostPid === pid &&
          (cwd === undefined || samePath(r.cwd, cwd, this.transcriptEnv.platform)),
      );
    const only = holders.length === 1 ? holders[0] : undefined;
    return { session: only ? this.view(only) : null };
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
   * Remove offline sessions on the owner's request. Selection: with `ids` or `names` the
   * candidates are the sessions matching either; with neither, every session. `olderThanMs` then
   * keeps only sessions last seen at least that long ago. Online candidates are never removed:
   * those picked by `ids` or `names` come back in `skippedOnline`, and with `olderThanMs` alone
   * they are ignored, since the caller asked for offline sessions. A removed session takes its
   * mailbox with it, in one transaction.
   */
  private forget(p: IpcParams<"session.forget">) {
    const nowMs = this.now().getTime();
    const explicit = p.ids !== undefined || p.names !== undefined;
    const ids = new Set<string>(p.ids ?? []);
    const names = p.names ?? [];
    const matched = this.store.allSessions().filter((r) => {
      if (explicit && !ids.has(r.id) && !names.some((n) => nameMatchesPattern(n, r.name))) {
        return false;
      }
      return p.olderThanMs === undefined || nowMs - Date.parse(r.lastSeenAt) >= p.olderThanMs;
    });
    const brief = (r: SessionRow) => ({ id: r.id, name: r.name as Session["name"] });
    const offline = matched.filter((r) => r.status === "offline");
    const skippedOnline = explicit ? matched.filter((r) => r.status !== "offline") : [];
    if (!p.dryRun) this.forgetRows(offline);
    return { forgotten: offline.map(brief), skippedOnline: skippedOnline.map(brief) };
  }

  /* ---- peek ---- */

  /**
   * A hook reports the CLI's own session id and transcript file. The session is the one online
   * session whose `hostPid` equals `pid`, as in `byHost`; no unique match changes nothing. A new
   * CLI session id with no path drops the old path, which belonged to the previous conversation.
   */
  private setCliInfo(p: IpcParams<"session.setCliInfo">) {
    const holders = this.store
      .allSessions()
      .filter((r) => r.status !== "offline" && r.hostPid === p.pid);
    const row = holders.length === 1 ? holders[0] : undefined;
    if (!row) return { updated: false };
    const fields: { cliSessionId?: string; transcriptPath?: string | null } = {};
    if (p.cliSessionId !== undefined) fields.cliSessionId = p.cliSessionId;
    if (p.transcriptPath !== undefined) fields.transcriptPath = p.transcriptPath;
    else if (p.cliSessionId !== undefined && p.cliSessionId !== row.cliSessionId) {
      fields.transcriptPath = null;
    }
    this.store.updateSession(row.id, fields);
    return { updated: true };
  }

  /** The owner's switch. With no `session`, every online session on this device. */
  private setPeekable(p: IpcParams<"session.setPeekable">) {
    const rows = this.store.allSessions();
    const targets =
      p.session === undefined
        ? rows.filter((r) => r.status !== "offline")
        : rows.filter(
            (r) => r.id === p.session || (r.name === p.session && r.status !== "offline"),
          );
    if (p.session !== undefined && targets.length === 0) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `No online session "${p.session}". Run "conveno status" to see the names.`,
      );
    }
    for (const r of targets) this.store.updateSession(r.id, { peekable: p.peekable });
    return {
      sessions: targets.map((r) => ({
        id: r.id,
        name: r.name as Session["name"],
        peekable: p.peekable,
      })),
    };
  }

  /**
   * Read the recent turns of another session's transcript on this device. Redaction is always on.
   * The target's owner can see every peek in the daemon log (who looked at whom and how many
   * turns, never the content), and can turn peek off for a session.
   */
  private async peek(conn: Conn, p: IpcParams<"session.peek">) {
    if (p.sessionId === undefined && conn.kind !== "cli") {
      throw new ConvenoError(
        RpcErrorCode.InvalidParams,
        "A session must give its own sessionId to peek. Only the conveno command may peek without one.",
      );
    }
    const caller = p.sessionId !== undefined ? this.requireSession(p.sessionId) : undefined;
    const target = this.store.getSession(
      resolveRecipient(p.target, this.named(this.store.allSessions()), this.store.holder()).id,
    ) as SessionRow;
    const by = caller ? `${caller.name} (${caller.id})` : "the conveno command";
    const who = `${by} -> ${target.name} (${target.id}, ${target.cli})`;
    if (target.peekable === false) {
      this.log.note(`peek refused, peek is off: ${who}`);
      throw new ConvenoError(
        RpcErrorCode.PermissionRequired,
        `Peek is turned off for ${target.name}. Its owner can run "conveno peek on ${target.name}" to allow it.`,
      );
    }
    // A worker driven over ACP is read from its host's turn log, whatever the CLI (PROTOCOL.md 6.8).
    const reader = target.deliveryTier === "acp" ? acpTranscript : this.transcripts[target.cli];
    if (!reader) {
      throw new ConvenoError(
        RpcErrorCode.InvalidParams,
        `peek not supported for ${target.cli} yet.`,
      );
    }
    const res = await reader.read(
      {
        cwd: target.cwd,
        startedAt: target.startedAt,
        lastTurns: p.lastTurns,
        ...(target.cliSessionId !== undefined ? { cliSessionId: target.cliSessionId } : {}),
        ...(target.transcriptPath !== undefined ? { transcriptPath: target.transcriptPath } : {}),
        ...(target.hostPid !== undefined ? { hostPid: target.hostPid } : {}),
      },
      this.transcriptEnv,
    );
    if (!res.ok) {
      this.log.note(`peek found nothing (${res.reason}): ${who}`);
      throw new ConvenoError(
        res.reason === "unsupported" ? RpcErrorCode.InvalidParams : RpcErrorCode.NotFound,
        res.message,
      );
    }
    const out = preparePeek(res.entries, res.more, p.maxChars);
    this.log.note(`peek: ${who}, ${out.turns.length} turns, ${out.redactions} redactions`);
    return {
      session: { id: target.id, name: target.name as Session["name"], cli: target.cli },
      turns: out.turns as PeekTurn[],
      truncated: out.truncated,
      redacted: true as const,
      redactions: out.redactions,
    };
  }

  private forgetRows(rows: SessionRow[]): void {
    if (rows.length === 0) return;
    this.store.tx(() => {
      for (const r of rows) this.store.deleteSession(r.id);
    });
    for (const r of rows) this.listeners.delete(r.id);
  }

  /**
   * An offline session whose working folder (or repository root) has been missing for
   * PRUNE_MISSING_FOLDER_AFTER_MS is forgotten. One with unread messages is left to the unread
   * rule, so queued mail is never dropped early. One whose host process still runs is kept,
   * because it can come back with a heartbeat.
   */
  private workspaceGone(row: SessionRow, nowMs: number): boolean {
    if (nowMs - Date.parse(row.lastSeenAt) < PRUNE_MISSING_FOLDER_AFTER_MS) return false;
    if (this.store.unreadCount(row.id) > 0) return false;
    if (row.hostPid !== undefined && this.isAlive(row.hostPid)) return false;
    return (
      !this.pathExists(row.cwd) || (row.repoRoot !== undefined && !this.pathExists(row.repoRoot))
    );
  }

  /* ---- orchestrator ---- */

  private claim(sessionId: SessionId) {
    this.requireSession(sessionId);
    const rows = this.store.allSessions();
    const holder = this.store.holder();
    const res = claimOrchestrator(holder, sessionId, this.named(rows));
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

  private clearLead(conn: Conn) {
    this.requireCli(conn, "clear the lead");
    const holder = this.store.holder();
    const res = clearOrchestrator(holder, this.named(this.store.allSessions()));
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
    return this.deliverFrom(
      {
        id: sender.id,
        name: sender.name,
        cli: sender.cli,
        hops: sender.status === "busy" ? sender.turnHops : 0,
      },
      p,
    );
  }

  /** The recipient names the owner: `you`, or the id of a message the owner sent. */
  private isOwnerRecipient(to: string): boolean {
    return to === OWNER_ALIAS || to === OWNER_SESSION_ID;
  }

  /**
   * Route one message from `sender` (a session, or the owner) to a session, the owner, or a
   * session on another device. The owner is not a session: a message to `you` waits in the owner's
   * mailbox, which no hook or wake ever reads.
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
      if (sender.id === OWNER_SESSION_ID) {
        throw new ConvenoError(
          RpcErrorCode.InvalidParams,
          "You cannot send a message to yourself.",
        );
      }
      const message = make(OWNER_ALIAS);
      this.store.tx(() =>
        this.queueMessage(message, { id: OWNER_SESSION_ID, name: OWNER_ALIAS }, true),
      );
      this.notifier.notify({
        from: sender.name,
        text: ownerNoticeText(message.body),
        kind: "message",
      });
      return {
        message,
        delivery: "inbox" as const,
        deliveredTo: { id: OWNER_SESSION_ID, name: OWNER_ALIAS },
      };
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
      return this.sendToRemote(make(p.to), remote);
    }
    const targetRow = rows.find((r) => r.id === target.id) as SessionRow;
    if (this.store.unreadCount(targetRow.id) >= MAX_UNREAD_PER_SESSION) {
      throw new ConvenoError(
        RpcErrorCode.LimitExceeded,
        tooManyUnreadMessage(targetRow.name, MAX_UNREAD_PER_SESSION),
      );
    }
    const message = make(p.to);
    // Work from the orchestrator turns auto mode on, unless the owner chose a setting for the
    // session with `conveno auto`.
    const fromOrchestrator =
      sender.id !== targetRow.id &&
      effectiveHolder(this.store.holder(), this.named(rows))?.id === sender.id;
    const enableAuto = fromOrchestrator && !targetRow.auto && !targetRow.autoExplicit;
    this.store.tx(() => {
      this.store.insertMessage(message, targetRow.id, at, sender.hops);
      if (enableAuto) this.store.updateSession(targetRow.id, { auto: true });
    });
    if (enableAuto) {
      targetRow.auto = true;
      this.emitSession(targetRow.id, "updated");
    }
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

  private ownerInbox(conn: Conn, p: IpcParams<"owner.inbox">) {
    this.requireCli(conn, "read the owner's messages");
    return this.readInboxOf(OWNER_SESSION_ID, p.unreadOnly, p.limit, true);
  }

  private messageHistory(conn: Conn, p: IpcParams<"message.history">) {
    this.requireCli(conn, "read a session's message history");
    const known =
      p.session === OWNER_SESSION_ID ||
      this.store.getSession(p.session) !== undefined ||
      (this.relay?.remoteSessions?.() ?? []).some((s) => s.id === p.session);
    if (!known) {
      throw new ConvenoError(RpcErrorCode.NotFound, `No session with id ${p.session}.`);
    }
    const rows = this.store.messagesOf(p.session, p.limit + 1, p.before);
    const more = rows.length > p.limit;
    // The query returns newest first; the page is the newest `limit`, shown oldest first.
    return { messages: rows.slice(0, p.limit).reverse(), more };
  }

  private ownerAck(conn: Conn, p: IpcParams<"owner.ack">) {
    this.requireCli(conn, "mark the owner's messages as handled");
    return this.ackFor(OWNER_SESSION_ID, p.ids);
  }

  private ownerSend(conn: Conn, p: IpcParams<"owner.send">) {
    this.requireCli(conn, "send as the owner");
    // The owner is not published to other devices, so they would bounce the message.
    if (!this.isOwnerRecipient(p.to) && this.relay?.resolveRemote(p.to)) {
      let local = true;
      try {
        resolveRecipient(p.to, this.named(this.store.allSessions()), this.store.holder());
      } catch {
        local = false;
      }
      if (!local) {
        throw new ConvenoError(
          RpcErrorCode.InvalidParams,
          "Sending to another machine from the app isn't supported yet. Message a session on this machine instead.",
        );
      }
    }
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

  /** `live` for a session in auto mode whose CLI can be woken; otherwise the CLI's own tier. */
  private tierFor(row: SessionRow): DeliveryTier {
    const running = row.auto && row.autoPausedBy === undefined;
    // An ACP host prompts its session with the message itself; paused or off, it waits in the inbox.
    if (row.deliveryTier === "acp") return running ? "acp" : "inbox";
    if (running && CLI_WAKE.has(row.cli)) return "live";
    return row.deliveryTier;
  }

  /* ---- auto mode and turns ---- */

  /**
   * Change auto mode. The owner (no `sessionId`) may do anything. A session may only resume a paused
   * session, only while it is the orchestrator, and only once per window for that session, so two
   * agents cannot keep each other going without the owner.
   */
  private setAuto(p: IpcParams<"session.setAuto">) {
    // A name is reused once its session goes offline, so a name means the online session that has
    // it; only when none is online does it fall back to the newest offline one.
    const all = this.store.allSessions();
    const row =
      all.find((r) => r.id === p.session) ??
      all.find((r) => r.name === p.session && r.status !== "offline") ??
      all.findLast((r) => r.name === p.session);
    if (!row) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `No session named "${p.session}". Run conveno status to see the sessions.`,
      );
    }
    const at = this.iso();
    const byOrchestrator = p.sessionId !== undefined;
    if (p.sessionId !== undefined) {
      const caller = this.requireOnline(p.sessionId);
      if (this.orchestratorNow() !== caller.id) {
        throw new ConvenoError(
          RpcErrorCode.PermissionRequired,
          "Only the orchestrator can resume auto mode for another session. The owner can run: conveno auto resume <session>",
        );
      }
      if (p.auto !== undefined || p.limit !== undefined) {
        throw new ConvenoError(
          RpcErrorCode.PermissionRequired,
          "A session can only resume auto mode. Turning it on or off and changing the limit is up to the owner: conveno auto",
        );
      }
      if (row.autoPausedBy === undefined) {
        throw new ConvenoError(
          RpcErrorCode.PermissionRequired,
          `Auto mode for "${row.name}" is not paused.`,
        );
      }
      const last = row.autoOrchResumedAt ? Date.parse(row.autoOrchResumedAt) : Number.NaN;
      if (this.now().getTime() - last < this.autoLimits.windowMs) {
        const minutes = Math.round(this.autoLimits.windowMs / 60_000);
        throw new ConvenoError(
          RpcErrorCode.PermissionRequired,
          `The orchestrator already resumed auto mode for "${row.name}" within the last ${minutes} minutes. Only the owner can resume it now: conveno auto resume ${row.name}`,
        );
      }
    }
    // Turning auto mode on, or resuming it, lifts a pause: a fresh window, and the queued messages
    // start a new chain, or the same message would pause the session again at once.
    const lift = p.resume === true || p.auto === true;
    this.store.tx(() => {
      this.store.updateSession(row.id, {
        ...(p.auto !== undefined ? { auto: p.auto, autoExplicit: true } : {}),
        ...(p.limit !== undefined ? { autoLimit: p.limit } : {}),
        ...(lift ? { autoPausedAt: null, autoPausedBy: null, autoRuns: [] } : {}),
        ...(byOrchestrator ? { autoOrchResumedAt: at } : {}),
      });
      if (lift) this.store.resetQueuedHops(row.id);
    });
    this.emitSession(row.id, "updated");
    return { session: this.view(this.requireSession(row.id)) };
  }

  /**
   * The user typed a prompt: the session is busy, and messages it sends start a new chain (0 hops).
   * A pause stays until the owner or the orchestrator resumes it.
   */
  private turnStart(sessionId: SessionId) {
    this.requireOnline(sessionId);
    this.store.updateSession(sessionId, { status: "busy", turnHops: 0 });
    this.emitSession(sessionId, "updated");
    return { session: this.view(this.requireSession(sessionId)) };
  }

  /** The notice a session gets when its auto mode pauses. It waits for the next prompt. */
  private pauseNotice(row: SessionRow, reason: AutoPauseReason, at: string): Message {
    const minutes = Math.round(this.autoLimits.windowMs / 60_000);
    const limit = row.autoLimit ?? this.autoLimits.limit;
    const detail = `Conveno paused auto mode for this session (${pauseLabel(reason)}): ${limit} automatic turns within ${minutes} minutes, or a message that ${limit} automatic turns led to with no person in between (sessions answering each other). Messages still arrive at the next prompt. The owner can resume it with: conveno auto resume ${row.name}; the orchestrator can once per ${minutes} minutes.`;
    return {
      id: newMessageId(),
      from: DAEMON_SENDER_ID,
      to: row.id,
      kind: "system",
      body: { event: "auto.paused", detail },
      urgent: false,
      createdAt: at,
    };
  }

  /**
   * Hand the session its waiting messages to continue with, if auto mode and its limit allow it.
   * On a hand-over the session is busy and its turn carries the hops. With `endOfTurn`, nothing
   * handed over means the session is now idle. One transaction.
   */
  private continueWith(row: SessionRow, allow: boolean, endOfTurn: boolean): TurnDelivery {
    const nowMs = this.now().getTime();
    const at = this.iso();
    const orchestrator = this.orchestratorNow();
    let pausedBy = row.autoPausedBy;
    let notice: Message | undefined;
    const res = this.store.tx(() => {
      const queued = this.store.entries(row.id, { states: ["queued"] });
      const candidates = allow ? autoCandidates(queued, row.id) : [];
      const decision = decideAutoContinue(
        {
          auto: row.auto,
          ...(row.autoPausedBy !== undefined ? { pausedBy: row.autoPausedBy } : {}),
          ...(row.autoLimit !== undefined ? { limit: row.autoLimit } : {}),
          runs: row.autoRuns,
        },
        candidates,
        nowMs,
        this.autoLimits,
      );
      if (decision.continue) {
        const taken = takeWithinBytes(
          candidates.slice(0, DELIVER_DEFAULT_LIMIT),
          RESPONSE_BUDGET_BYTES,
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
          turnHops: turnHops(taken),
        });
        return { messages: updated.map((e) => e.message), remaining: queued.length - taken.length };
      }
      if (decision.pause !== undefined) {
        pausedBy = decision.pause;
        notice = this.pauseNotice(row, decision.pause, at);
        this.store.insertMessage(notice, row.id, at);
        this.store.updateSession(row.id, { autoPausedAt: at, autoPausedBy: decision.pause });
      }
      if (endOfTurn) this.store.updateSession(row.id, { status: "idle", turnHops: 0 });
      return { messages: [] as Message[], remaining: queued.length + (notice ? 1 : 0) };
    });
    if (notice) this.emitMessage(notice, row.id);
    const statusChanged =
      res.messages.length > 0 ? row.status !== "busy" : endOfTurn && row.status !== "idle";
    if (statusChanged || notice) this.emitSession(row.id, "updated");
    return {
      ...res,
      auto: row.auto,
      paused: pausedBy !== undefined,
      ...(pausedBy !== undefined ? { pausedBy } : {}),
      orchestrator,
    };
  }

  private turnEnd(p: IpcParams<"turn.end">): TurnDelivery {
    const row = this.requireOnline(p.sessionId);
    // A session waiting on a question stays that way; only a busy turn ends.
    if (row.status === "waiting_on_question") return this.continueWith(row, false, false);
    return this.continueWith(row, p.allowContinue, true);
  }

  /**
   * An idle-wake listener asks for work. The newest listener of a session wins: an older one gets
   * `superseded` and stops. A busy session is not woken; its messages wait for the end of the turn.
   */
  private turnWake(p: IpcParams<"turn.wake">) {
    const row = this.requireOnline(p.sessionId);
    const known = this.listeners.get(row.id);
    if (known?.retired.includes(p.listenerId)) {
      return {
        messages: [],
        remaining: this.store.unreadCount(row.id),
        auto: row.auto,
        paused: row.autoPausedBy !== undefined,
        ...(row.autoPausedBy !== undefined ? { pausedBy: row.autoPausedBy } : {}),
        orchestrator: this.orchestratorNow(),
        superseded: true,
      };
    }
    if (known?.current !== p.listenerId) {
      const retired = known ? [...known.retired, known.current].slice(-RETIRED_LISTENERS_MAX) : [];
      this.listeners.set(row.id, { current: p.listenerId, retired });
      // Tell the replaced listener, which waits for events of this session, to ask again and stop.
      if (known) {
        this.emit(
          { event: "session.updated", data: { session: this.view(row), change: "updated" } },
          row.id,
        );
      }
    }
    return { ...this.continueWith(row, row.status === "idle", false), superseded: false };
  }

  private inbox(p: IpcParams<"message.inbox">) {
    this.requireSession(p.sessionId);
    return this.readInboxOf(p.sessionId, p.unreadOnly, p.limit);
  }

  /** A mailbox's messages, oldest first, marked read. The owner's mailbox has no session row. */
  private readInboxOf(id: SessionId, unreadOnly: boolean, limit: number, newest = false) {
    const at = this.iso();
    return this.store.tx(() => {
      const entries = this.store.entries(id, unreadOnly ? { states: ["queued"] } : {});
      const res = readInbox(
        entries,
        { unreadOnly, limit, maxBytes: RESPONSE_BUDGET_BYTES, newest },
        at,
      );
      const changed = new Set(res.returned.map((e) => e.message.id));
      for (const e of res.entries) if (changed.has(e.message.id)) this.store.saveEntry(id, e);
      // With unreadOnly only unread entries were loaded, so unreadCount is complete either way.
      return { messages: res.returned.map((e) => e.message), unreadCount: res.unreadCount };
    });
  }

  private deliver(p: IpcParams<"message.deliver">) {
    this.requireSession(p.sessionId);
    const at = this.iso();
    return this.store.tx(() => {
      const pending = pendingForInjection(this.store.entries(p.sessionId, { states: ["queued"] }));
      const taken = takeWithinBytes(pending.slice(0, p.limit), RESPONSE_BUDGET_BYTES);
      const updated = markDelivered(
        taken,
        taken.map((e) => e.message.id),
        at,
      );
      for (const e of updated) this.store.saveEntry(p.sessionId, e);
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

  private sendToRemote(message: Message, target: Session) {
    (this.relay as RelayHub).sendRemote(target, message);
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
          .map((r) => this.view(r)),
      deliverLocal: (m: Message, to: SessionId): BounceReason | undefined => {
        if (m.kind === "system") return "not_allowed";
        const row = this.store.getSession(to);
        if (!row) return "session_gone";
        if (row.status === "offline") return "session_offline";
        if (this.store.hasMessage(m.id)) return undefined;
        if (this.store.unreadCount(row.id) >= MAX_UNREAD_PER_SESSION) return "mailbox_full";
        this.store.insertMessage(m, row.id, this.iso());
        this.emitMessage(m, row.id);
        return undefined;
      },
      notify: (to: SessionId, event: string, detail: string): void => {
        // The owner has no session row; its mailbox still takes notices, so none is dropped.
        if (to !== OWNER_SESSION_ID && !this.store.getSession(to)) return;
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

  /**
   * Prune rules for an offline session, in order:
   * 1. With unread messages waiting, keep it for PRUNE_UNREAD_AFTER_MS, then delete it and its mail.
   * 2. Replaced by a newer live session with the same name, CLI and repo: delete after
   *    PRUNE_SUPERSEDED_AFTER_MS.
   * 3. Otherwise delete after PRUNE_OFFLINE_AFTER_MS.
   * Besides these rules, `workspaceGone` forgets an offline session whose folder has been gone a while.
   */
  private shouldPrune(row: SessionRow, all: SessionRow[], nowMs: number): boolean {
    const offlineMs = nowMs - Date.parse(row.lastSeenAt);
    if (this.store.unreadCount(row.id) > 0) return offlineMs >= PRUNE_UNREAD_AFTER_MS;
    const place = (r: SessionRow) => r.repoRoot ?? r.cwd;
    const superseded = all.some(
      (o) =>
        o.id !== row.id &&
        o.status !== "offline" &&
        o.name === row.name &&
        o.cli === row.cli &&
        place(o) === place(row) &&
        Date.parse(o.startedAt) > Date.parse(row.startedAt),
    );
    return offlineMs >= (superseded ? PRUNE_SUPERSEDED_AFTER_MS : PRUNE_OFFLINE_AFTER_MS);
  }

  sweep(): void {
    this.tickets.sweep();
    const nowMs = this.now().getTime();
    if (nowMs - this.ownerPrunedMs >= OWNER_PRUNE_EVERY_MS) {
      this.ownerPrunedMs = nowMs;
      this.store.pruneMailbox(
        OWNER_SESSION_ID,
        OWNER_KEEP_MESSAGES,
        new Date(nowMs - OWNER_READ_KEEP_MS).toISOString(),
      );
    }
    let online = 0;
    const rows = this.store.allSessions();
    for (const row of rows) {
      if (row.status === "offline") {
        if (this.shouldPrune(row, rows, nowMs) || this.workspaceGone(row, nowMs)) {
          this.forgetRows([row]);
        }
        continue;
      }
      // Sessions that outlived a daemon restart get one full window to heartbeat again.
      const lastSeenMs = Math.max(Date.parse(row.lastSeenAt), this.startedMs);
      const verdict = evaluateLiveness({ lastSeenMs, hostPid: row.hostPid }, nowMs, this.isAlive);
      if (statusAfterLiveness(row.status, verdict) === "offline") this.depart(row.id, "offline");
      else online++;
    }
    if (online > 0) {
      this.idleSince = nowMs;
    } else if (nowMs - this.idleSince >= this.idleExitMs) {
      this.requestIdleExit();
    }
  }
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
    const hub = new RelayHub({ ...relayOpts, dataDir: opts.dataDir, host: daemon.relayHost() });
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
      opts.pathExists ?? existsSync,
      opts.autoLimits ?? autoLimitsFromEnv(process.env),
      opts.transcripts,
      opts.transcriptEnv,
      processIo,
      opts.notifier ??
        createNotifier({
          settingsPath: paths.settings,
          onError: (what, e) => daemonLog.error(`notify: ${what}`, e),
        }),
    );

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
        walker?.close();
        daemon.closeNotifier();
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
          daemon.relay = relay as RelayHub | undefined;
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
