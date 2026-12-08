// Read-only observer of the Codex app-server daemon. It reports what the daemon says about the
// watched threads and queues wakes through `thread/queue/add`, confirming them by looking for the
// queued text's `clientId` in the thread's recent turns. It never resumes, starts or answers
// anything.

import type {
  ConfirmableWake,
  DaemonObserver,
  ObservedThread,
  ObserverSink,
  WakeOutcome,
} from "@conveno/core";
import { RpcClient, RpcClosedError, RpcError, RpcTimeoutError } from "./app-server/rpc.js";
import { connectDefault, defaultConnectEnv } from "./app-server/transport.js";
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
  const firstMs = deps.backoff?.firstMs ?? 15_000;
  const maxMs = deps.backoff?.maxMs ?? 300_000;
  const reqMs = deps.requestTimeoutMs ?? 10_000;

  let sink: ObserverSink | undefined;
  let stopped = false;
  let watched = new Set<string>();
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
  const noteState = (state: string, line: string) => {
    if (state === lastState) return;
    lastState = state;
    log(line);
  };
  let wakesInFlight = 0;
  const hasPending = () => pending.size > 0 || wakesInFlight > 0;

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
    safe((s) => s.thread(t));
  }
  function gone(nativeId: string) {
    reported.delete(nativeId);
    safe((s) => s.threadGone(nativeId));
  }

  function closeConn(c: Conn) {
    if (conn === c) conn = undefined;
    c.rpc.close();
  }

  function maybeIdle() {
    if (conn && watched.size === 0 && !hasPending()) {
      reported.clear();
      closeConn(conn);
    }
  }

  function scheduleRetry() {
    if (retryTimer || stopped || watched.size === 0) return;
    const delay = Math.min(firstMs * 2 ** Math.max(0, failures - 1), maxMs);
    retryTimer = unref(
      setT(() => {
        retryTimer = undefined;
        if (stopped || watched.size === 0 || conn) return;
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
      noteState("unreachable", `codex app-server: cannot connect (${errText(e)})`);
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
    noteState("connected", "codex app-server: connected");
    rpc.onNotification((m, p) => onNotification(c, m, p));
    rpc.onClose(() => lost(c));
    if (watched.size === 0 && !hasPending()) {
      closeConn(c);
      return c;
    }
    if (watched.size > 0) void syncIds(c, [...watched]);
    if (hasPending()) schedulePoll();
    return c;
  }

  function lost(c: Conn) {
    if (conn !== c) return;
    conn = undefined;
    noteState("lost", "codex app-server: connection lost");
    for (const id of [...reported]) gone(id);
    failures = Math.max(failures, 1);
    scheduleRetry();
  }

  async function syncIds(c: Conn, ids: string[]) {
    if (ids.length === 0) return;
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
      for (const id of ids) {
        if (conn !== c || !watched.has(id) || !loaded.has(id)) continue;
        try {
          const r = obj(await c.rpc.request("thread/read", { threadId: id }, reqMs));
          if (conn !== c || !watched.has(id)) continue;
          report(id, obj(obj(r.thread).status));
        } catch (e) {
          if (e instanceof RpcClosedError) return;
          log(`codex app-server: thread/read failed (${errText(e)})`);
        }
      }
    } catch (e) {
      if (!(e instanceof RpcClosedError)) {
        log(`codex app-server: thread/loaded/list failed (${errText(e)})`);
      }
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
    } else if (method === "thread/closed") {
      const id = p.threadId;
      if (typeof id === "string" && watched.has(id)) gone(id);
    } else if (method === "thread/started") {
      const t = obj(p.thread);
      if (typeof t.id === "string" && watched.has(t.id) && t.status) report(t.id, obj(t.status));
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

    watch(ids) {
      if (stopped) return;
      const next = new Set(ids);
      const added = [...next].filter((id) => !watched.has(id));
      for (const id of [...reported]) if (!next.has(id)) reported.delete(id);
      watched = next;
      if (next.size === 0) {
        if (retryTimer) {
          clearT(retryTimer);
          retryTimer = undefined;
        }
        failures = 0;
        maybeIdle();
        return;
      }
      if (conn) {
        void syncIds(conn, added);
      } else if (!connecting && !retryTimer) {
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
      retryTimer = undefined;
      pollTimer = undefined;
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
