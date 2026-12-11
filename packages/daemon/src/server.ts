import { chmodSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AutoLimits,
  autoLimitsOf,
  cleanStaleWmiScripts,
  createWmiWalker,
  type DaemonObserver,
  type DaemonWake,
  type DaemonWakeHost,
  dataPaths,
  defaultProcessIo,
  type ProcessIo,
  readSettings,
  type Usage,
} from "@conveno/core";
import {
  type CliKind,
  defaultSocketPath,
  isSocketPathTooLong,
  socketPathTooLongMessage,
} from "@conveno/protocol";
import {
  acquireLock,
  clearStaleSocket,
  DaemonAlreadyRunningError,
  defaultIsAlive,
  ensureDir,
  loadOrCreateToken,
} from "./lifecycle.js";
import { createDaemonLog } from "./log.js";
import type { RelayHub, RelayHubOptions } from "./relay/hub.js";
import { AUTH_TIMEOUT_MS, Daemon, type WindowCheck, type WindowThreads } from "./server/context.js";
import { restoreWatches } from "./server/done.js";
import { stopHosted } from "./server/hosted.js";
import { attach } from "./server/ipc.js";
import { pruneRetention, sweep } from "./server/liveness.js";
import { restoreNeeds } from "./server/needs.js";
import { startObservers, stopObservers } from "./server/observe.js";
import { relayHost, startRelay } from "./server/relay.js";
import { startDailyUsage } from "./server/usage.js";
import { Store } from "./store.js";

export { DAEMON_VERSION } from "./server/context.js";
export {
  KEEP_REPLACED_MS,
  KEEP_WITH_MAIL_MS,
  KEEP_WITHOUT_MAIL_MS,
  STUCK_BUSY_MS,
} from "./server/liveness.js";

const DEFAULT_IDLE_EXIT_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 15_000;

export interface DaemonOptions {
  dataDir: string;
  socketPath?: string;
  /**
   * Exit after this long with no online sessions, no app connected (a client that follows every
   * event) and no pairing running. Default 10 minutes; `Infinity` disables.
   */
  idleExitMs?: number;
  now?: () => Date;
  isAlive?: (pid: number) => boolean;
  /** A monotonic clock in ms, to tell a sleep or clock step from time passing. Default `performance.now`. */
  mono?: () => number;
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
   * daemon's environment, else 300 automatic turns per hour per session, and 100 in a chain.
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
  /**
   * Per-CLI check that a window of the CLI is open in a folder (Codex). The sweep runs it for the
   * CLI's idle sessions: no window takes them offline, a window back brings them back and delivers
   * what waited. A wake runs it first too, so a message for a quit window stays stored.
   */
  windowChecks?: Partial<Record<CliKind, WindowCheck>>;
  /**
   * Per-CLI list of the conversations its open windows were started to resume (`codex resume
   * <id>`). A closed session comes back only when its own conversation is on it, never because
   * some other window is open in its folder.
   */
  windowThreads?: Partial<Record<CliKind, WindowThreads>>;
  /**
   * Per-CLI observers of the CLI's own background server (Codex app-server), read only. They
   * confirm daemon wakes and report a conversation waiting on the person. See `DaemonObserver`.
   */
  observers?: Partial<Record<CliKind, DaemonObserver>>;
  /**
   * Per-CLI hosts of a window's own wake, which the window hands over with `wake.host`
   * (Antigravity's relay). See `DaemonWakeHost`.
   */
  wakeHosts?: Partial<Record<CliKind, DaemonWakeHost>>;
  /** Anonymous usage data (the daily event). Not set: nothing is sent. Set by convenod's `main`. */
  usage?: Usage;
}

export interface DaemonHandle {
  socketPath: string;
  close(): Promise<void>;
  /** Run one liveness and idle check now. Meant for tests with a fake clock. */
  sweep(): void;
  /** Tests only: the daemon's side of the relay, and a way to put a stand-in relay in place. */
  testRelay: {
    host: () => ReturnType<typeof relayHost>;
    set: (
      relay:
        | (Pick<RelayHub, "resolveRemote" | "stop"> &
            Partial<Pick<RelayHub, "sendRemote" | "sessionsChanged" | "unreachable">>)
        | undefined,
    ) => void;
  };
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
  // Older versions left one query script per process walk in the temp folder.
  if (platform === "win32" && opts.processIo === undefined) void cleanStaleWmiScripts();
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
      opts.autoLimits ?? (() => autoLimitsOf(process.env, readSettings(paths.settings))),
      processIo,
      opts.platform,
      opts.wakers ?? {},
    );
    if (opts.mono) daemon.mono = opts.mono;
    if (opts.usage) daemon.usage = opts.usage;
    daemon.windowChecks = opts.windowChecks ?? {};
    daemon.windowThreads = opts.windowThreads ?? {};
    // Nothing is wiped at start: sessions, their mail, open questions and done watches
    // stay, and only the normal retention applies.
    restoreNeeds(daemon);
    restoreWatches(daemon);
    pruneRetention(daemon);
    daemon.observers = opts.observers ?? {};
    daemon.wakeHosts = opts.wakeHosts ?? {};
    daemon.hostAt = { socketPath, dataDir: opts.dataDir };

    const srv = createServer((socket) => attach(daemon, socket));
    server = srv;
    await new Promise<void>((resolve, reject) => {
      srv.once("error", (e: NodeJS.ErrnoException) =>
        reject(e.code === "EADDRINUSE" ? new DaemonAlreadyRunningError(`socket ${socketPath}`) : e),
      );
      srv.listen(socketPath, () => resolve());
    });
    if (platform !== "win32" && !socketPath.startsWith("\\\\")) chmodSync(socketPath, 0o600);

    if (opts.relay !== false) startRelay(daemon, opts, opts.relay ?? {});
    startObservers(daemon);
    const usageTimers = opts.usage ? startDailyUsage(daemon, opts.usage, opts.dataDir) : undefined;

    const sweepMs = opts.sweepIntervalMs ?? SWEEP_INTERVAL_MS;
    timer = setInterval(() => sweep(daemon, sweepMs), sweepMs);
    timer.unref();

    const liveStore = store;
    function close(): Promise<void> {
      closing ??= (async () => {
        if (timer) clearInterval(timer);
        daemon.stopping = true;
        // Save the day's counters before the daemon goes.
        await usageTimers?.stop();
        walker?.close();
        await stopObservers(daemon);
        await stopHosted(daemon);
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
      sweep: () => sweep(daemon, sweepMs),
      testRelay: {
        host: () => relayHost(daemon),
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
