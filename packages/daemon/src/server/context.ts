import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";
import {
  type AutoLimits,
  autoLimitsFromEnv,
  type DaemonObserver,
  type DaemonWake,
  type DaemonWakeHost,
  defaultProcessIo,
  type HostedWake,
  type ProcessIo,
  type Usage,
} from "@conveno/core";
import {
  type ClientKind,
  type CliKind,
  type EventName,
  type IpcResult,
  type MessageId,
  type NeedAnswer,
  type NeedsYou,
  SessionId,
} from "@conveno/protocol";
import manifest from "../../package.json" with { type: "json" };
import type { DaemonLog } from "../log.js";
import type { RelayHub } from "../relay/hub.js";
import type { Store } from "../store.js";

export const DAEMON_VERSION: string = manifest.version;

/** A connection that has not finished the handshake by then is closed. */
export const AUTH_TIMEOUT_MS = 5_000;

/** Sender id on `system` messages made by the daemon itself (no session sent them). */
export const DAEMON_SENDER_ID = SessionId.parse("0".repeat(26));

interface Subscription {
  /** Absent: the subscriber gets every event (a `cli` connection that gave no session). */
  sessionId?: SessionId;
  topics: Set<EventName>;
}

export interface Conn {
  socket: Socket;
  /** Set once `hello` has succeeded: the challenge the client must sign in `auth`. */
  challenge?: string;
  authed: boolean;
  /** What the client said it is in `hello`. */
  client?: ClientKind;
  sub?: Subscription;
  queue: Promise<void>;
}

/** Is a window of the CLI open in `folder`? Undefined when it cannot be told. */
export type WindowCheck = (folder: string) => Promise<boolean | undefined>;

/** The conversations open windows were started to resume (lower case ids). Undefined when it cannot be told. */
export type WindowThreads = () => Promise<string[] | undefined>;

/** Where the window sets (`windowSeen`, `windowClosed`, `closedThreads`) are kept. */
const WINDOW_STATE_KEY = "window_state";

/** A set of ids that calls `changed` when it changes, so its owner can save it. */
class StoredSet extends Set<string> {
  private readonly changed?: () => void;

  constructor(changed: () => void) {
    super();
    this.changed = changed;
  }

  /** Fill it without counting as a change. */
  load(ids: Iterable<string>): void {
    for (const id of ids) super.add(id);
  }

  override add(id: string): this {
    if (!this.has(id)) {
      super.add(id);
      this.changed?.();
    }
    return this;
  }

  override delete(id: string): boolean {
    const had = super.delete(id);
    if (had) this.changed?.();
    return had;
  }

  override clear(): void {
    const had = this.size > 0;
    super.clear();
    if (had) this.changed?.();
  }
}

export class Daemon {
  readonly conns = new Set<Conn>();
  /** Anonymous usage data client. Set by startDaemon; not set means nothing is sent. */
  usage?: Usage;
  /** Counts for the anonymous `daily` usage event since the last save (see server/usage.ts). */
  readonly usageStats = {
    messages: 0,
    spawned: 0,
    peakSessions: 0,
    tui: false,
    clis: new Set<CliKind>(),
  };
  /** Reaches the owner's other devices; set by startDaemon unless disabled. */
  relay?: RelayHub;
  readonly deviceId;
  /**
   * The newest idle-wake listener of each session, the ids it replaced, and the connection it
   * asked on. The session counts as wakeable while that connection is open. In memory only.
   */
  readonly listeners = new Map<string, { current: string; retired: string[]; conn?: Conn }>();
  /**
   * Messages the last wake handed each session, until its turn starts or ends. A requeue of
   * these makes the session idle again. In memory only.
   */
  readonly woken = new Map<string, Set<string>>();
  /** Sessions a daemon waker is working on, so one session gets one wake at a time. */
  readonly daemonWaking = new Set<string>();
  /** Daemon wakes to try again (after \`failed\` or the wake limit), by session. In memory only. */
  readonly wakeRetry = new Map<string, { atMs: number; delayMs: number }>();
  /** Set when the daemon shuts down: closing connections must not touch the store any more. */
  stopping = false;
  /**
   * Sessions whose daemon waker answered \`unsupported\` (no \`queue\` in that binary, an ephemeral
   * thread), with when and the CLI version then: not asked again until a cooldown passed or the
   * CLI's version changed (see \`wakersBackOn\`). After the cooldown \`retrying\` is set: the waker is
   * asked again, but the session is not live until a wake goes through. Other sessions of the same
   * CLI are still woken.
   */
  readonly wakersOff = new Map<string, { atMs: number; version?: string; retrying: boolean }>();
  /** When each session's last daemon wake was handed over, to tell a wake that never became a turn. */
  readonly wokenAt = new Map<string, number>();
  /**
   * Sessions whose last turn the person interrupted. Codex then keeps queued input until the
   * person continues, so no daemon wake is tried until a turn starts again. In memory only.
   */
  readonly interrupted = new Set<string>();
  /** Per-CLI observers of the CLI's own server (Codex app-server). Set once at start. */
  observers: Partial<Record<CliKind, DaemonObserver>> = {};
  /**
   * Windows an observer reported open, by conversation id, with their folder. A session holding
   * one of these ids is alive while it is listed, whatever its MCP server says. In memory only.
   */
  readonly windows = new Map<string, { cli: CliKind; cwd: string }>();
  /** Per-CLI check that a window is open in a folder (see `DaemonOptions.windowChecks`). Set at start. */
  windowChecks: Partial<Record<CliKind, WindowCheck>> = {};
  /** Per-CLI list of resumed conversations (see `DaemonOptions.windowThreads`). Set at start. */
  windowThreads: Partial<Record<CliKind, WindowThreads>> = {};
  /** A window check of the sweep is running: the next sweep does not start another. */
  windowSweeping = false;
  /**
   * Sessions whose window a check has seen: only those are taken offline when it later finds none.
   * Kept across a daemon restart (`WINDOW_STATE_KEY`).
   */
  readonly windowSeen = new StoredSet(() => this.saveWindowState());
  /** Windows being given a session right now, so one is made once. */
  readonly adopting = new Set<string>();
  /** Chats of agy's serve host being given a session right now, by host pid and conversation. */
  readonly chatsMaking = new Map<string, Promise<unknown>>();
  /**
   * What wakes the chats of one `agy remote-control serve` process, by its pid: the program and
   * variables a relay handed over (language server address and CSRF token, good for the whole
   * process). In memory only, never logged.
   */
  readonly serveRoutes = new Map<
    number,
    { exe: string; env: Record<string, string>; instance: string }
  >();
  /**
   * Why a session's hosted wake ended on a stale route, with the route instance it used, until a
   * listener of the session connects again. Shown as \`Session.wakeIssue\`. In memory only.
   */
  readonly wakeIssues = new Map<string, { reason: string; instance?: string }>();
  /** Serve hosts whose route is being read from the CLI's own record right now. */
  readonly serveResolving = new Set<number>();
  /** Per-CLI hosts of a window's own wake (`wake.host`, Antigravity). Set once at start. */
  wakeHosts: Partial<Record<CliKind, DaemonWakeHost>> = {};
  /** Random per daemon process, in the `hello` answer: a new value means a restart. */
  readonly instance = randomBytes(8).toString("hex");
  /** The wakes this daemon runs for windows, by window. In memory only, with what they hold. */
  readonly hosted = new Map<string, HostedWake>();
  /** Window tokens by the window's process (`wake.token`), with the connection that gave each. */
  readonly windowTokens = new Map<number, { token: string; conn: Conn }>();
  /** Where a hosted wake connects back to this daemon. Set at start. */
  hostAt?: { socketPath: string; dataDir: string };
  /** The last watch list given to each observer, to call it only on a change. */
  readonly observedWatch = new Map<string, string>();
  /** Daemon wakes an observer may confirm, by wake id, oldest first. In memory only. */
  readonly wakeIds = new Map<string, { sessionId: SessionId; ids: MessageId[]; atMs: number }>();
  readonly startedMs: number;
  /** When each session last sent a message (since this daemon started). */
  readonly lastSent = new Map<string, string>();
  /** The model label a helper host reported at registration. Memory only. */
  readonly modelLabels = new Map<string, string>();
  /** Permission requests of helpers that wait for the person, by request id. In memory only. */
  readonly asks = new Map<
    string,
    {
      worker: string;
      /** The need that shows this request to the person. */
      needId: string;
      resolve: (r: IpcResult<"permission.ask">) => void;
      /** Unset when the request waits until the person answers. */
      timer?: NodeJS.Timeout;
    }
  >();
  /** Why Conveno stopped waking a session by itself, until a turn starts. In memory only. */
  readonly wakeStopped = new Map<
    string,
    { reason: "quick_wakes" | "chain" | "hourly"; since: string }
  >();
  /**
   * When the daemon last took a turn end with an outcome for each session (ms; for a replayed one,
   * when the CLI said it ended). A spooled turn end from before it was taken already. Memory only.
   */
  readonly turnEndTaken = new Map<string, number>();
  /** The back-and-forth limit when a `chain` pause began: a higher limit chosen since lifts it. */
  readonly pausedAtChain = new Map<string, number>();
  /** Quick idle wakes in a row per session, for CLIs that cap them (see loop.ts). */
  readonly quickWakes = new Map<string, number>();
  /** When the current listener of each session first asked (`turn.wake`), in ms. */
  readonly listenerSince = new Map<string, number>();
  /** Helpers that sent their starter a finished note since they last became busy. In memory only. */
  readonly finishedSent = new Set<string>();
  /** Helpers asked to stop: they send no finished note. In memory only. */
  readonly stoppingHelpers = new Set<string>();
  /** Sessions to tell when a session finishes, by the session they wait on. In memory only. */
  readonly doneWatch = new Map<string, Set<string>>();
  /** Open "needs you" items of each session, oldest first. In memory only. */
  readonly needs = new Map<string, NeedsYou[]>();
  /** Answers the person gave, by `<session>/<need id>`, until `untilMs`. In memory only. */
  readonly needAnswers = new Map<
    string,
    { answer: NeedAnswer; at: string; untilMs: number; request: string }
  >();
  /** Adapters waiting in `needs.wait`, by `<session>/<need id>`. */
  readonly needWaiters = new Map<
    string,
    Set<{
      resolve: (r: IpcResult<"needs.wait">) => void;
      timer: NodeJS.Timeout;
      peek: boolean;
      conn?: Conn;
    }>
  >();
  /** Sessions whose window can show a question box for another session's need. In memory only. */
  readonly forms = new Set<string>();
  /**
   * Needs shown as a question box in a starter's window, by presentation id. Each belongs to the MCP
   * connection that asked for it and ends with an answer, a release, or that connection closing.
   */
  readonly presentations = new Map<
    string,
    { conn: Conn; asker: string; helper: string; needId: string }
  >();
  /** When each session went offline, for retention. In memory only; `lastSeenAt` stands in after a restart. */
  readonly offlineSince = new Map<string, number>();
  /** The monotonic clock, to tell a sleep or a clock step from time passing. Injected in tests. */
  mono: () => number = () => performance.now();
  /** The wall and monotonic clocks at the last sweep. */
  lastSweep?: { wallMs: number; monoMs: number };
  /** When the last sleep or clock step was noticed: sessions get a fresh window from then. */
  resumedMs = 0;
  /**
   * Windows whose CLI said the session ended (a Codex SessionEnd: unregister without a pid). Their
   * heartbeats and calls are refused, so a leftover MCP process cannot bring them back, but the same
   * conversation resumed later (`codex resume`) takes the row back with its mail.
   * In memory only.
   */
  readonly ended = new Set<string>();
  /**
   * The MCP processes attached to each session (a window can have several: a reconnect, a thread's
   * second server). In memory only: a daemon that restarted learns them again, because every
   * process sends its pid with each heartbeat, and the session's own `pid` seeds the set.
   */
  readonly attached = new Map<string, Set<number>>();
  /**
   * The window (its process id) that holds each session of a CLI that tells the windows of a
   * folder apart (`session.window`). In memory only: a window asks again with its next call.
   */
  readonly windowPids = new Map<string, number>();
  /**
   * Sessions whose window closed while an MCP process of a shared server still runs (OpenCode's
   * background service outlives its windows). They are offline and stay so: that process's
   * heartbeats, calls and wake listeners do not bring them back, so no turn runs with no window.
   * The next window of the folder (or the same conversation resumed) takes the row back. Kept across
   * a daemon restart.
   */
  readonly windowClosed = new StoredSet(() => this.saveWindowState());
  /**
   * Conversations whose window the window check found gone (Codex's server keeps them loaded). Such
   * a conversation is not a window: the observer reporting it again, as it does when a new window
   * opens, neither brings its session back nor makes a new one. Only its own `codex resume`, or its
   * own hooks, take it out. Kept across a daemon restart.
   */
  readonly closedThreads = new StoredSet(() => this.saveWindowState());
  /**
   * Conversations the observer lost with their server (it ended): their sessions went offline for
   * that, not because a person quit the window, so the server listing them again brings them back.
   * In memory only.
   */
  readonly droppedThreads = new Set<string>();
  /** When a hook last touched each session (a turn start or end, a delivery, a bind). In memory only. */
  readonly hookAt = new Map<string, number>();
  /** When each session's latest turn started (epoch ms). In memory only. */
  readonly turnStartedAt = new Map<string, number>();
  /**
   * Sessions the app removed while their window was still open: the name they had, kept for a
   * while so the window keeps it when it registers again. In memory only.
   */
  readonly removedNames = new Map<
    string,
    { cli: string; cwd: string; pids: Set<number>; name: string; until: number }
  >();

  constructor(
    readonly store: Store,
    readonly token: string,
    readonly now: () => Date,
    readonly isAlive: (pid: number) => boolean,
    readonly requestShutdown: () => void,
    readonly log: DaemonLog,
    readonly authTimeoutMs: number = AUTH_TIMEOUT_MS,
    private readonly autoLimitsSource: AutoLimits | (() => AutoLimits) = autoLimitsFromEnv({}),
    readonly processIo: ProcessIo = defaultProcessIo,
    readonly platform: NodeJS.Platform = process.platform,
    readonly wakers: Partial<Record<CliKind, DaemonWake>> = {},
  ) {
    this.deviceId = store.deviceId();
    this.startedMs = now().getTime();
    this.loadWindowState();
  }

  private windowStateDirty = false;

  /** Save the window sets once the current changes are done (one write for many changes). */
  private saveWindowState(): void {
    if (this.windowStateDirty) return;
    this.windowStateDirty = true;
    queueMicrotask(() => {
      this.windowStateDirty = false;
      try {
        this.store.setMeta(
          WINDOW_STATE_KEY,
          JSON.stringify({
            seen: [...this.windowSeen],
            closed: [...this.windowClosed],
            threads: [...this.closedThreads],
          }),
        );
      } catch {
        // The store closed (the daemon is stopping): the last saved state stands.
      }
    });
  }

  /** The window sets as the last daemon left them, for the sessions that are still there. */
  private loadWindowState(): void {
    let saved: { seen?: unknown; closed?: unknown; threads?: unknown };
    try {
      saved = JSON.parse(this.store.meta(WINDOW_STATE_KEY) ?? "{}");
    } catch {
      return;
    }
    const rows = this.store.allSessions();
    const ids = new Set(rows.map((r) => r.id as string));
    const threads = new Set(rows.flatMap((r) => (r.nativeId === undefined ? [] : [r.nativeId])));
    const strings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    this.windowSeen.load(strings(saved.seen).filter((id) => ids.has(id)));
    this.windowClosed.load(strings(saved.closed).filter((id) => ids.has(id)));
    this.closedThreads.load(strings(saved.threads).filter((id) => threads.has(id)));
  }

  /** The wake limits now: read each time, so a choice made in the app applies at once. */
  get autoLimits(): AutoLimits {
    const s = this.autoLimitsSource;
    return typeof s === "function" ? s() : s;
  }

  iso = () => this.now().toISOString();
}
