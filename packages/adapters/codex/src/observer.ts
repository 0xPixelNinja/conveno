// Read-only observer of the Codex app-server daemon. It reports what the daemon says about the
// watched threads, tells the daemon which windows are open (even before their first prompt: the
// shared server loads a window's thread at launch), and queues wakes through `thread/queue/add`,
// confirming them by looking for the queued text's `clientId` in the thread's recent turns. It
// never resumes, starts or answers anything.

import type {
  ConfirmableWake,
  DaemonObserver,
  ObservedThread,
  ObserverSink,
  OpenedThread,
  WakeOutcome,
} from "@conveno/core";
import { RpcClient, RpcClosedError, RpcError, RpcTimeoutError } from "./app-server/rpc.js";
import {
  connectDefault,
  defaultConnectEnv,
  SocketPathTooLongError,
} from "./app-server/transport.js";
import type { Transport } from "./app-server/ws.js";
import { fitQueueText } from "./queue-text.js";

export interface CodexObserverDeps {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  home?: string;
  /** Returns a transport, or undefined when there is no daemon to talk to. */
  connect?: () => Promise<Transport | undefined>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
  pollMs?: number;
  /** How often a connection lists the loaded threads again, to catch a server that restarted. */
  syncMs?: number;
  backoff?: { firstMs: number; maxMs: number };
  requestTimeoutMs?: number;
}

export type CodexObserver = DaemonObserver & {
  wake(a: ConfirmableWake): Promise<WakeOutcome | undefined>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_THREAD = 64;
const WAKE_CONNECT_GAP_MS = 1000;
const MAX_LIST_PAGES = 20;

interface Conn {
  rpc: RpcClient;
}
interface PendingWake {
  wakeId: string;
  at: number;
}

type Status = { type?: unknown; activeFlags?: unknown };

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};

function toObserved(nativeId: string, status: Status): ObservedThread {
  const flags = Array.isArray(status.activeFlags) ? status.activeFlags : [];
  const waitingOn: ("approval" | "question")[] = [];
  if (flags.includes("waitingOnApproval")) waitingOn.push("approval");
  if (flags.includes("waitingOnUserInput")) waitingOn.push("question");
  return { nativeId, active: status.type === "active", waitingOn };
}

/**
 * The window a thread object describes, or undefined for what is not one: an ephemeral thread
 * (title helpers), a subagent or other child thread, a thread another tool started (an IDE), or
 * one with no folder.
 */
function windowOf(t: Record<string, unknown>): OpenedThread | undefined {
  if (typeof t.id !== "string" || t.id === "") return undefined;
  if (typeof t.cwd !== "string" || t.cwd === "") return undefined;
  if (t.ephemeral !== false || t.threadSource !== "user") return undefined;
  if (t.parentThreadId !== null && t.parentThreadId !== undefined) return undefined;
  if (t.originator !== "codex-tui") return undefined;
  return { nativeId: t.id, cwd: t.cwd };
}

const IGNORED_MAX = 500;

const clientIdOf = (wakeId: string) => `conveno-${wakeId}`;

export function createCodexObserver(deps: CodexObserverDeps = {}): CodexObserver {
  const ce = defaultConnectEnv();
  const connectEnv = {
    env: deps.env ?? ce.env,
    platform: deps.platform ?? ce.platform,
    home: deps.home ?? ce.home,
  };
  const connectFn = deps.connect ?? (() => connectDefault(connectEnv));
  const now = deps.now ?? Date.now;
  const setT = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimer ?? ((t) => clearTimeout(t));
  const pollMs = deps.pollMs ?? 10_000;
  const syncMs = deps.syncMs ?? 30_000;
  const firstMs = deps.backoff?.firstMs ?? 15_000;
  const maxMs = deps.backoff?.maxMs ?? 300_000;
  const reqMs = deps.requestTimeoutMs ?? 10_000;

  let sink: ObserverSink | undefined;
  let stopped = false;
  let watched = new Set<string>();
  /** Sessions of Codex that are online, with or without a thread: the reason to stay connected. */
  let online = 0;
  /** Windows the sink has been told about and not told are closed. */
  const windows = new Map<string, string>();
  /** Threads found not to be windows, so a status change does not read them again. */
  const ignored = new Set<string>();
  const learning = new Set<string>();
  let conn: Conn | undefined;
  let connecting: Promise<Conn | undefined> | undefined;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let lastWakeAttempt = Number.NEGATIVE_INFINITY;
  let lastState = "";
  /** Threads whose state the sink has been given and not told are gone. */
  const reported = new Set<string>();
  const pending = new Map<string, PendingWake[]>();
  /** Threads last reported as waiting on the person: read again while they wait (see `recheck`). */
  const waiting = new Set<string>();
  let recheckTimer: ReturnType<typeof setTimeout> | undefined;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  const checking = new Map<string, boolean>();

  const safe = (fn: (s: ObserverSink) => void) => {
    if (!sink) return;
    try {
      fn(sink);
    } catch {
      // a throwing sink never breaks the observer
    }
  };
  const log = (line: string) => safe((s) => s.log(line));
  let pathTooLong = false;
  const noteState = (state: string, line: string) => {
    if (state === lastState) return;
    lastState = state;
    log(line);
  };
  let wakesInFlight = 0;
  const hasPending = () => pending.size > 0 || wakesInFlight > 0;
  const interested = () => watched.size > 0 || online > 0;

  const unref = (t: ReturnType<typeof setTimeout>) => {
    (t as { unref?: () => void }).unref?.();
    return t;
  };

  function report(nativeId: string, status: Status) {
    if (status.type === "notLoaded") {
      gone(nativeId);
      return;
    }
    reported.add(nativeId);
    const t = toObserved(nativeId, status);
    if (t.active && t.waitingOn.length > 0) {
      waiting.add(nativeId);
      scheduleRecheck();
    } else waiting.delete(nativeId);
    safe((s) => s.thread(t));
  }
  function gone(nativeId: string) {
    reported.delete(nativeId);
    waiting.delete(nativeId);
    safe((s) => s.threadGone(nativeId));
  }

  function closeConn(c: Conn) {
    if (conn === c) conn = undefined;
    c.rpc.close();
  }

  /**
   * While a thread waits on the person, read it again every poll. Codex's shared server can
   * restart (it updates itself) behind the `app-server proxy` this observer talks to; the proxy
   * stays up, no close or status change comes, and the wait would stay on screen after the person
   * answered. A thread the new server has not loaded reads as `notLoaded` and is reported gone.
   */
  function scheduleRecheck() {
    if (recheckTimer || stopped) return;
    recheckTimer = unref(
      setT(() => {
        recheckTimer = undefined;
        void recheck();
      }, pollMs),
    );
  }

  async function recheck() {
    const c = conn;
    if (!c || waiting.size === 0) return;
    await Promise.all(
      [...waiting].map(async (id) => {
        try {
          const r = obj(await c.rpc.request("thread/read", { threadId: id }, reqMs));
          if (conn !== c) return;
          if (waiting.has(id) && watched.has(id)) report(id, obj(obj(r.thread).status));
        } catch (e) {
          if (e instanceof RpcClosedError) return;
          // The new server does not know the thread: the wait is over.
          if (e instanceof RpcError && watched.has(id)) gone(id);
        }
      }),
    );
    if (waiting.size > 0) scheduleRecheck();
  }

  /**
   * While connected, list the loaded threads again every `syncMs`. Codex's shared server restarts
   * when it updates itself, behind the `app-server proxy` on Windows: the proxy stays up, and no
   * close, `thread/started` or status change comes for the new server's windows. A list that comes
   * back shows them; one that fails or gets no answer means the connection no longer reaches a
   * server, so the observer connects again, which reaches the new one and lists everything afresh.
   */
  function scheduleSync() {
    if (syncTimer || stopped) return;
    syncTimer = unref(
      setT(() => {
        syncTimer = undefined;
        void resync();
      }, syncMs),
    );
  }

  async function resync() {
    const c = conn;
    if (!c || stopped) return;
    if (!interested()) return;
    const ok = await syncAll(c);
    if (conn !== c) return;
    if (ok) {
      scheduleSync();
      return;
    }
    log(
      "codex app-server: the shared server did not answer (it may have restarted); connecting again",
    );
    closeConn(c);
    failures = 0;
    // So the new connection is logged too.
    lastState = "";
    void connectOnce();
  }

  function maybeIdle() {
    if (conn && !interested() && !hasPending()) {
      reported.clear();
      waiting.clear();
      for (const id of [...windows.keys()]) windowClosed(id);
      closeConn(conn);
    }
  }

  function scheduleRetry() {
    if (retryTimer || stopped || !interested()) return;
    const delay = Math.min(firstMs * 2 ** Math.max(0, failures - 1), maxMs);
    retryTimer = unref(
      setT(() => {
        retryTimer = undefined;
        if (stopped || !interested() || conn) return;
        void connectOnce();
      }, delay),
    );
  }

  function connectOnce(): Promise<Conn | undefined> {
    if (conn) return Promise.resolve(conn);
    if (connecting) return connecting;
    const p = doConnect().finally(() => {
      if (connecting === p) connecting = undefined;
    });
    connecting = p;
    return p;
  }

  async function doConnect(): Promise<Conn | undefined> {
    let transport: Transport | undefined;
    try {
      transport = await connectFn();
    } catch (e) {
      failures++;
      pathTooLong = e instanceof SocketPathTooLongError;
      noteState(
        pathTooLong ? "too-long" : "unreachable",
        pathTooLong
          ? `codex app-server: ${errText(e)}`
          : `codex app-server: cannot connect (${errText(e)})`,
      );
      scheduleRetry();
      return undefined;
    }
    if (!transport) {
      failures++;
      noteState("none", "codex app-server: no daemon running");
      scheduleRetry();
      return undefined;
    }
    let rpc: RpcClient | undefined;
    try {
      rpc = await RpcClient.connect(transport, reqMs);
      await rpc.request(
        "initialize",
        {
          clientInfo: { name: "conveno", title: "Conveno", version: "0" },
          capabilities: { experimentalApi: true, requestAttestation: false },
        },
        reqMs,
      );
      rpc.notify("initialized");
    } catch (e) {
      rpc?.close();
      transport.close();
      failures++;
      // On Windows the proxy ends at once when there is no shared server behind it.
      const closed = e instanceof Error && e.message === "connection closed";
      noteState(
        "failed",
        `codex app-server: handshake failed (${errText(e)})${closed ? "; usually no shared server is running, so Codex waits are not visible" : ""}`,
      );
      scheduleRetry();
      return undefined;
    }
    if (stopped) {
      rpc.close();
      return undefined;
    }
    const c: Conn = { rpc };
    conn = c;
    failures = 0;
    pathTooLong = false;
    noteState("connected", "codex app-server: connected");
    rpc.onNotification((m, p) => onNotification(c, m, p));
    rpc.onClose(() => lost(c));
    if (!interested() && !hasPending()) {
      closeConn(c);
      return c;
    }
    void syncAll(c);
    scheduleSync();
    if (hasPending()) schedulePoll();
    return c;
  }

  function lost(c: Conn) {
    if (conn !== c) return;
    conn = undefined;
    noteState("lost", "codex app-server: connection lost");
    for (const id of [...reported]) gone(id);
    // With the server gone its windows are gone too: they are listed again on the next connect.
    for (const id of [...windows.keys()]) windowClosed(id);
    ignored.clear();
    failures = Math.max(failures, 1);
    scheduleRetry();
  }

  /**
   * After a connect: every loaded thread is read once. Watched ones report their state; those that
   * are a person's window are announced together (the daemon decides which session each one is
   * after seeing them all); windows seen before that are gone are closed.
   */
  async function syncAll(c: Conn, only?: readonly string[]): Promise<boolean> {
    try {
      const loaded = new Set<string>();
      let cursor: string | null = null;
      for (let i = 0; i < MAX_LIST_PAGES; i++) {
        const res: Record<string, unknown> = obj(
          await c.rpc.request("thread/loaded/list", cursor ? { cursor } : {}, reqMs),
        );
        if (Array.isArray(res.data))
          for (const d of res.data) if (typeof d === "string") loaded.add(d);
        cursor = typeof res.nextCursor === "string" ? res.nextCursor : null;
        if (!cursor) break;
      }
      const found: OpenedThread[] = [];
      for (const id of loaded) {
        const wantStatus = watched.has(id) && (only === undefined || only.includes(id));
        const wantWindow = only === undefined && !windows.has(id) && !ignored.has(id);
        if (!wantStatus && !wantWindow) continue;
        try {
          const r = obj(await c.rpc.request("thread/read", { threadId: id }, reqMs));
          if (conn !== c) return true;
          const t = obj(r.thread);
          if (wantStatus && watched.has(id)) report(id, obj(t.status));
          if (wantWindow) {
            const w = windowOf({ ...t, id });
            if (w) found.push(w);
            else noteIgnored(id);
          }
        } catch (e) {
          if (e instanceof RpcClosedError) return true;
          log(`codex app-server: thread/read failed (${errText(e)})`);
        }
      }
      if (conn !== c) return true;
      if (only === undefined) {
        for (const id of [...windows.keys()]) if (!loaded.has(id)) windowClosed(id);
      }
      for (const w of found) windowOpened(w);
      return true;
    } catch (e) {
      if (e instanceof RpcClosedError) return true;
      log(`codex app-server: thread/loaded/list failed (${errText(e)})`);
      return false;
    }
  }

  function noteIgnored(id: string) {
    if (ignored.size >= IGNORED_MAX) ignored.clear();
    ignored.add(id);
  }
  function windowOpened(w: OpenedThread) {
    if (windows.get(w.nativeId) === w.cwd) return;
    windows.set(w.nativeId, w.cwd);
    safe((s) => s.threadOpened(w));
  }
  function windowClosed(id: string) {
    ignored.delete(id);
    if (!windows.delete(id)) return;
    safe((s) => s.threadClosed(id));
  }

  /** A thread this connection has not described yet (a resume, or a start it missed). */
  async function learn(c: Conn, id: string) {
    if (learning.has(id)) return;
    learning.add(id);
    try {
      const r = obj(await c.rpc.request("thread/read", { threadId: id }, reqMs));
      if (conn !== c) return;
      const w = windowOf({ ...obj(r.thread), id });
      if (w) windowOpened(w);
      else noteIgnored(id);
    } catch (e) {
      if (!(e instanceof RpcClosedError))
        log(`codex app-server: thread/read failed (${errText(e)})`);
    } finally {
      learning.delete(id);
    }
  }

  function onNotification(c: Conn, method: string, params: unknown) {
    if (conn !== c) return;
    const p = obj(params);
    if (method === "thread/status/changed") {
      const id = p.threadId;
      if (typeof id !== "string") return;
      if (watched.has(id)) report(id, obj(p.status));
      if (pending.has(id)) void checkPending(id);
      // A window that was closed and comes back (`codex resume`) sends only a status change.
      if (obj(p.status).type !== "notLoaded" && !windows.has(id) && !ignored.has(id)) {
        void learn(c, id);
      }
    } else if (method === "thread/closed") {
      const id = p.threadId;
      if (typeof id !== "string") return;
      if (watched.has(id)) gone(id);
      windowClosed(id);
    } else if (method === "thread/started") {
      const t = obj(p.thread);
      if (typeof t.id !== "string") return;
      if (watched.has(t.id) && t.status) report(t.id, obj(t.status));
      const w = windowOf(t);
      if (w) windowOpened(w);
      else noteIgnored(t.id);
    }
  }

  function schedulePoll() {
    if (pollTimer || stopped) return;
    pollTimer = unref(
      setT(() => {
        pollTimer = undefined;
        void pollPending();
      }, pollMs),
    );
  }

  async function pollPending() {
    const t = now();
    for (const [id, list] of [...pending]) {
      const keep = list.filter((w) => t - w.at < DAY_MS);
      if (keep.length === 0) pending.delete(id);
      else pending.set(id, keep);
    }
    if (hasPending() && conn) await Promise.all([...pending.keys()].map((id) => checkPending(id)));
    if (hasPending()) schedulePoll();
    else maybeIdle();
  }

  async function checkPending(id: string): Promise<void> {
    if (checking.has(id)) {
      checking.set(id, true);
      return;
    }
    const c = conn;
    if (!c) return;
    checking.set(id, false);
    try {
      const res = obj(
        await c.rpc.request(
          "thread/turns/list",
          { threadId: id, limit: 5, sortDirection: "desc", itemsView: "summary" },
          reqMs,
        ),
      );
      const seen = new Set<string>();
      for (const turn of Array.isArray(res.data) ? res.data : []) {
        for (const item of Array.isArray(obj(turn).items) ? (obj(turn).items as unknown[]) : []) {
          const it = obj(item);
          if (it.type === "userMessage" && typeof it.clientId === "string") seen.add(it.clientId);
        }
      }
      const list = pending.get(id) ?? [];
      const rest: PendingWake[] = [];
      for (const w of list) {
        if (seen.has(clientIdOf(w.wakeId))) safe((s) => s.wakeStarted(id, w.wakeId));
        else rest.push(w);
      }
      if (rest.length === 0) pending.delete(id);
      else pending.set(id, rest);
    } catch {
      // the next status change or poll tries again
    } finally {
      const again = checking.get(id);
      checking.delete(id);
      if (again && pending.has(id)) void checkPending(id);
    }
    if (!hasPending()) maybeIdle();
  }

  function addPending(nativeId: string, wakeId: string) {
    const list = pending.get(nativeId) ?? [];
    list.push({ wakeId, at: now() });
    while (list.length > MAX_PENDING_PER_THREAD) list.shift();
    pending.set(nativeId, list);
    schedulePoll();
  }

  return {
    start(s) {
      sink = s;
    },

    pathTooLong: () => pathTooLong,

    watch(ids, ctx) {
      if (stopped) return;
      const next = new Set(ids);
      const added = [...next].filter((id) => !watched.has(id));
      for (const id of [...reported]) if (!next.has(id)) reported.delete(id);
      watched = next;
      const before = online;
      online = ctx?.online ?? 0;
      if (!interested()) {
        if (retryTimer) {
          clearT(retryTimer);
          retryTimer = undefined;
        }
        failures = 0;
        maybeIdle();
        return;
      }
      if (conn) {
        if (added.length > 0) void syncAll(conn, added);
      } else if (!connecting) {
        // A window just opened (a new Codex session): look for the server now, not after a backoff.
        if (online > before && retryTimer) {
          clearT(retryTimer);
          retryTimer = undefined;
          failures = 0;
        }
        if (retryTimer) return;
        if (failures > 0) scheduleRetry();
        else void connectOnce();
      }
    },

    async wake(a) {
      if (stopped) return undefined;
      wakesInFlight++;
      try {
        return await doWake(a);
      } finally {
        wakesInFlight--;
        if (!hasPending()) maybeIdle();
      }
    },

    async stop() {
      stopped = true;
      if (retryTimer) clearT(retryTimer);
      if (pollTimer) clearT(pollTimer);
      if (recheckTimer) clearT(recheckTimer);
      if (syncTimer) clearT(syncTimer);
      syncTimer = undefined;
      retryTimer = undefined;
      pollTimer = undefined;
      recheckTimer = undefined;
      waiting.clear();
      pending.clear();
      reported.clear();
      const c = conn;
      conn = undefined;
      c?.rpc.close();
    },
  };

  async function doWake(a: ConfirmableWake): Promise<WakeOutcome | undefined> {
    let c = conn;
    if (!c) {
      const t = now();
      if (t - lastWakeAttempt < WAKE_CONNECT_GAP_MS) return undefined;
      lastWakeAttempt = t;
      c = await connectOnce();
      if (!c) return undefined;
    }
    try {
      if (a.interrupted) {
        // After an interrupt Codex keeps queued input until the person types, so a turn is started
        // directly: the window shows it like any turn.
        await c.rpc.request(
          "turn/start",
          {
            threadId: a.nativeId,
            input: [{ type: "text", text: fitQueueText(a.text), text_elements: [] }],
          },
          reqMs,
        );
        return "queued";
      }
      await c.rpc.request(
        "thread/queue/add",
        {
          threadId: a.nativeId,
          input: [{ type: "text", text: fitQueueText(a.text), text_elements: [] }],
          clientUserMessageId: clientIdOf(a.wakeId),
        },
        reqMs,
      );
    } catch (e) {
      if (e instanceof RpcTimeoutError) {
        addPending(a.nativeId, a.wakeId);
        return "unknown";
      }
      if (e instanceof RpcError && /ephemeral thread does not support/i.test(e.message)) {
        return "unsupported";
      }
      return undefined;
    }
    addPending(a.nativeId, a.wakeId);
    unref(setT(() => void checkPending(a.nativeId), 0));
    return "queued";
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
