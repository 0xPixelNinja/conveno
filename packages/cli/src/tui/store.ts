/**
 * The app's data layer: one daemon connection, the state the screens read, and every action they
 * can take. It loads once, then follows `events.subscribe` and polls what has no event (sync and
 * devices). When the daemon goes away it says so and reconnects with a growing wait.
 */

import { writeFileSync } from "node:fs";
import { killProcessTree, stopRequestPath } from "@conveno/acp";
import {
  type ConvenoClient,
  dataPaths,
  fetchAccountStatus,
  readAccountTokens,
  readSpawnRecord,
  realSpawnDeps,
  spawnRecordPath,
  spawnSession,
} from "@conveno/core";
import {
  ACK_MAX_IDS,
  type EventPayload,
  isLeadAlias,
  type Message,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  PERMISSION_ANSWERS,
  type Session,
  type Ticket,
} from "@conveno/protocol";
import { openInBrowser } from "../account.js";
import { type Ctx, connectOpts } from "../ctx.js";
import type {
  AppActions,
  AppState,
  DeviceList,
  PeekResult,
  RelayStatus,
  Store,
} from "./contract.js";
import { cancelPair, confirmPair, pairStatus, startPair } from "./pair.js";
import { applyFix, getExtras, loadSetup, planFix, setHelpers, setNotify } from "./setup-data.js";

/** How many messages the app keeps per session, and in the owner's inbox. */
const KEEP = 100;
/** How many messages the app holds in memory per session's chat. */
export const HISTORY_KEEP = 1_000;
/** Page size when loading a session's chat from the daemon. */
const HISTORY_PAGE = 100;
const POLL_MS = 15_000;
const WATCH_MS = 5_000;
const STOP_WAIT_MS = 10_000;
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000];

export interface StoreOptions {
  /** Open a daemon connection. Default: `ctx.connect` with auto-start, as `conveno spawn` does. */
  connect?: () => Promise<ConvenoClient>;
  pollMs?: number;
  watchMs?: number;
  backoffMs?: number[];
  /** Test hook: skip the slow account and setup loads. */
  skipExtras?: boolean;
}

const initial = (): AppState => ({
  connection: "connecting",
  sessions: [],
  inbox: [],
  unread: 0,
  tickets: [],
  history: {},
  historyMore: {},
});

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The tickets the owner can act on: addressed to them, or a permission request. */
const forOwner = (t: Ticket): boolean =>
  t.toSession === OWNER_SESSION_ID || t.kind === "permission";

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

/** Time order; the id (a ULID) breaks ties. */
const byTime = (a: Message, b: Message): number =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const byCreated = (a: Message, b: Message): number => a.createdAt.localeCompare(b.createdAt);

export async function createStore(ctx: Ctx, opts: StoreOptions = {}): Promise<Store> {
  const open = opts.connect ?? (() => ctx.connect(connectOpts(ctx, true)));
  const backoff = opts.backoffMs ?? BACKOFF_MS;
  let state = initial();
  const listeners = new Set<() => void>();
  let client: ConvenoClient | undefined;
  let offEvent: (() => void) | undefined;
  let closed = false;
  let reconnecting = false;
  const timers = new Set<ReturnType<typeof setInterval>>();

  const set = (patch: Partial<AppState>): void => {
    state = { ...state, ...patch };
    for (const l of [...listeners]) l();
  };

  const live = (): ConvenoClient => {
    if (!client || state.connection === "daemon-down") {
      throw new Error(
        "Conveno's background service is not running right now. Trying to reconnect.",
      );
    }
    return client;
  };

  /* ---------- events ---------- */

  /** Which session a message belongs to in the chat view: the other side of the conversation. */
  /** Every session whose chat shows this message: the sender and the recipient (not `you`). */
  function historyKeys(m: Message): string[] {
    const keys = new Set<string>();
    if (m.from !== OWNER_SESSION_ID) keys.add(m.from);
    const to = m.to as string;
    const target = isLeadAlias(to)
      ? state.sessions.find((s) => s.isOrchestrator)
      : state.sessions.find((s) => s.id === to || s.name === to);
    if (target) keys.add(target.id);
    return [...keys];
  }

  /** Merge messages into a session's chat: no duplicates, oldest first, at most HISTORY_KEEP. */
  function mergeHistory(cur: Message[], add: Message[], keep: "newest" | "oldest"): Message[] {
    const seen = new Set(cur.map((x) => x.id));
    const fresh = add.filter((x) => !seen.has(x.id));
    if (fresh.length === 0) return cur;
    const all = [...cur, ...fresh].sort(byTime);
    if (all.length <= HISTORY_KEEP) return all;
    return keep === "newest" ? all.slice(-HISTORY_KEEP) : all.slice(0, HISTORY_KEEP);
  }

  function addMessage(m: Message): void {
    const patch: Partial<AppState> = {};
    if ((m.to as string) === OWNER_ALIAS && !state.inbox.some((x) => x.id === m.id)) {
      patch.inbox = [...state.inbox, m].sort(byCreated).slice(-KEEP);
      patch.unread = state.unread + 1;
    }
    for (const key of historyKeys(m)) {
      const cur = (patch.history ?? state.history)[key] ?? [];
      if (cur.some((x) => x.id === m.id)) continue;
      patch.history = {
        ...(patch.history ?? state.history),
        [key]: mergeHistory(cur, [m], "newest"),
      };
      // Dropping the oldest one means there is older history to load again.
      if (cur.length >= HISTORY_KEEP) {
        patch.historyMore = { ...(patch.historyMore ?? state.historyMore), [key]: true };
      }
    }
    if (patch.inbox || patch.history) set(patch);
  }

  function applyEvent(e: EventPayload): void {
    switch (e.event) {
      case "message.received":
        addMessage(e.data.message);
        break;
      case "ticket.created":
      case "ticket.answered": {
        const t = e.data.ticket;
        if (forOwner(t)) set({ tickets: upsert(state.tickets, t) });
        break;
      }
      case "session.updated": {
        const s = e.data.session;
        if (e.data.change === "unregistered") {
          set({ sessions: state.sessions.filter((x) => x.id !== s.id) });
        } else set({ sessions: upsert(state.sessions, s) });
        break;
      }
      case "orchestrator.changed": {
        const id = e.data.orchestrator;
        set({ sessions: state.sessions.map((s) => ({ ...s, isOrchestrator: s.id === id })) });
        break;
      }
    }
  }

  /* ---------- loading ---------- */

  async function pollRelay(c: ConvenoClient): Promise<void> {
    // A daemon with the relay off answers MethodNotFound (or an error): leave both undefined.
    const [relay, devices] = await Promise.all([
      c["relay.status"]({}).catch(() => undefined),
      c["devices.list"]({}).catch(() => undefined),
    ]);
    const patch: Partial<AppState> = {};
    if (relay) patch.relay = relay as RelayStatus;
    if (devices) patch.devices = devices as DeviceList;
    if (relay || devices || state.relay || state.devices) set(patch);
  }

  async function loadAccount(): Promise<void> {
    const file = dataPaths(ctx.platform, ctx.dataDir).account;
    const tokens = await readAccountTokens(file).catch(() => undefined);
    if (!tokens) return set({ account: { signedIn: false } });
    set({ account: { signedIn: true } });
    try {
      const s = await fetchAccountStatus(tokens.refreshToken, {
        apiBase: ctx.env.CONVENO_API_URL || "https://api.conveno.dev",
        now: () => ctx.now().getTime(),
      });
      set({
        account: {
          signedIn: true,
          plan: s.plan,
          ...(s.status === "trialing" && s.trialDaysLeft !== null && s.trialDaysLeft !== undefined
            ? { trialDaysLeft: s.trialDaysLeft }
            : {}),
        },
      });
    } catch {
      // Offline or expired: the signed-in line is enough.
    }
  }

  async function loadSetupData(): Promise<void> {
    try {
      set({ setup: await loadSetup(ctx) });
    } catch {
      // Setup checks failing must not take the app down; the screen shows its own empty state.
    }
  }

  /** Everything the screens need, in one pass. Safe to call again after a reconnect. */
  async function load(c: ConvenoClient): Promise<void> {
    const [sessions, inbox, open, answered] = await Promise.all([
      c["session.list"]({ includeOffline: true }),
      c["owner.inbox"]({ limit: 200 }),
      c["ticket.list"]({ status: "open", limit: 200 }),
      c["ticket.list"]({ status: "answered", limit: 50 }).catch(() => ({
        tickets: [] as Ticket[],
      })),
    ]);
    const tickets = [...open.tickets, ...answered.tickets].filter(forOwner);
    const history: Record<string, Message[]> = { ...state.history };
    for (const m of inbox.messages) {
      history[m.from] = mergeHistory(history[m.from] ?? [], [m], "newest");
    }
    set({
      sessions: sessions.sessions as Session[],
      inbox: inbox.messages.slice(-KEEP),
      unread: inbox.unreadCount,
      tickets,
      history,
    });
  }

  async function attach(c: ConvenoClient): Promise<void> {
    client = c;
    offEvent?.();
    offEvent = c.onEvent(applyEvent);
    // No sessionId on a `cli` connection: every event, not just one session's.
    await c["events.subscribe"]({});
    await load(c);
    await pollRelay(c);
    set({ connection: "ready" });
  }

  /* ---------- connection ---------- */

  async function reconnect(): Promise<void> {
    if (reconnecting || closed) return;
    reconnecting = true;
    if (state.connection !== "daemon-down") {
      set({
        connection: "daemon-down",
        connectionDetail: "The background service stopped. Trying again.",
      });
    }
    const old = client;
    client = undefined;
    offEvent?.();
    offEvent = undefined;
    old?.close().catch(() => undefined);
    for (let attempt = 0; !closed; attempt++) {
      await new Promise((r) =>
        setTimeout(r, backoff[Math.min(attempt, backoff.length - 1)] ?? 1000),
      );
      if (closed) break;
      try {
        await attach(await open());
        const { connectionDetail: _gone, ...rest } = state;
        state = rest;
        set({});
        break;
      } catch (e) {
        set({ connection: "daemon-down", connectionDetail: reason(e) });
      }
    }
    reconnecting = false;
  }

  /** A cheap call that tells us the daemon is still there, and fixes any events we missed. */
  async function watch(): Promise<void> {
    const c = client;
    if (!c || reconnecting || closed) return;
    try {
      const r = await c["session.list"]({ includeOffline: true });
      set({ sessions: r.sessions as Session[] });
    } catch {
      void reconnect();
    }
  }

  /* ---------- actions ---------- */

  const nameOf = (id: string): string | undefined => state.sessions.find((s) => s.id === id)?.name;

  const actions: AppActions = {
    async send(to, text) {
      const res = await live()["owner.send"]({ to, text });
      addMessage(res.message);
    },
    async answerTicket(ticketId, response) {
      const res = await live()["ticket.answer"]({ ticketId, response });
      set({ tickets: upsert(state.tickets, res.ticket) });
    },
    async decide(ticketId, allow) {
      const res = await live()["ticket.answer"]({
        ticketId,
        response: allow ? PERMISSION_ANSWERS[0] : PERMISSION_ANSWERS[1],
      });
      set({ tickets: upsert(state.tickets, res.ticket) });
    },
    async setAuto(sessionId, on) {
      const res = await live()["session.setAuto"]({ session: sessionId as never, auto: on });
      set({ sessions: upsert(state.sessions, res.session as Session) });
    },
    async stop(sessionId) {
      const name = nameOf(sessionId);
      const rec = name ? readSpawnRecord(spawnRecordPath(ctx.dataDir, name)) : undefined;
      if (!name || !rec) {
        throw new Error("Only sessions started from Conveno on this machine can be stopped here.");
      }
      if (!rec.headless) throw new Error(`${name} runs in a window. Close it there.`);
      const alive = (): boolean => rec.pid !== undefined && ctx.isAlive(rec.pid);
      if (rec.acp) {
        writeFileSync(stopRequestPath(spawnRecordPath(ctx.dataDir, rec.name)), "", { mode: 0o600 });
        const end = Date.now() + STOP_WAIT_MS;
        while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      }
      if (alive() && rec.pid !== undefined) killProcessTree(rec.pid, ctx.platform);
      if (rec.agentPid !== undefined && ctx.isAlive(rec.agentPid)) {
        killProcessTree(rec.agentPid, ctx.platform);
      }
    },
    async rename(sessionId, name) {
      const res = await live()["session.rename"]({ sessionId: sessionId as never, name });
      set({ sessions: upsert(state.sessions, res.session as Session) });
    },
    async forget(sessionId) {
      await live()["session.forget"]({ ids: [sessionId as never] });
      set({ sessions: state.sessions.filter((s) => s.id !== sessionId) });
    },
    async peek(sessionId) {
      const r = await live()["session.peek"]({ target: sessionId as never });
      // Same data as `peek.request`, which is for sessions: only the turn field names differ.
      return {
        session: r.session.id,
        mode: "recent",
        turns: r.turns.map((t) => ({
          role: t.role,
          text: t.text,
          ...(t.at ? { ts: t.at } : {}),
        })),
        truncated: r.truncated,
        redacted: true,
      } as PeekResult;
    },
    async spawn(p) {
      const c = live();
      const runner = ctx.spawnRunner ?? [process.execPath, process.argv[1] ?? "conveno"];
      const deps = realSpawnDeps({
        platform: ctx.platform,
        env: ctx.env,
        home: ctx.home,
        dataDir: ctx.dataDir,
        client: c,
        runner,
      });
      const res = await spawnSession(deps, {
        cli: p.cli,
        callerCwd: ctx.cwd,
        cwd: p.cwd,
        name: p.name,
        task: p.prompt,
        headless: p.mode !== "visible",
        acp: p.mode === "acp" ? "require" : undefined,
        confineToHome: false,
      });
      if (p.auto) {
        await c["session.setAuto"]({ session: res.id, auto: true }).catch(() => undefined);
      }
      return { sessionId: res.id };
    },
    async loadHistory(sessionId) {
      const res = await live()["message.history"]({
        session: sessionId as never,
        limit: HISTORY_PAGE,
      });
      const cur = state.history[sessionId] ?? [];
      set({
        history: { ...state.history, [sessionId]: mergeHistory(cur, res.messages, "newest") },
        // Anything older than this page is still on the daemon.
        historyMore: { ...state.historyMore, [sessionId]: res.more },
      });
    },
    async loadOlder(sessionId) {
      const cur = state.history[sessionId] ?? [];
      const oldest = cur[0];
      if (!oldest) {
        await actions.loadHistory(sessionId);
        return (state.history[sessionId]?.length ?? 0) > 0;
      }
      // Holding the cap already: loading more would only drop what was just loaded.
      if (state.historyMore[sessionId] === false || cur.length >= HISTORY_KEEP) return false;
      const res = await live()["message.history"]({
        session: sessionId as never,
        limit: HISTORY_PAGE,
        before: oldest.id,
      });
      const now = state.history[sessionId] ?? [];
      const merged = mergeHistory(now, res.messages, "oldest");
      set({
        history: { ...state.history, [sessionId]: merged },
        historyMore: {
          ...state.historyMore,
          [sessionId]: res.more && merged.length < HISTORY_KEEP,
        },
      });
      return merged.length > now.length;
    },
    async refreshSetup() {
      await loadSetupData();
    },
    planFix: (fixId) => planFix(ctx, fixId),
    async applyFix(fixId) {
      await applyFix(ctx, fixId);
      await loadSetupData();
    },
    getExtras: () => getExtras(ctx),
    async setHelpers(on) {
      setHelpers(ctx, on);
    },
    async setNotify(on) {
      setNotify(ctx, on);
    },
    pair: async () => {
      const r = await startPair(live());
      return { words: r.words, expiresAt: r.expiresAt };
    },
    async pairStatus() {
      const s = await pairStatus(live());
      return s ? { state: s.state, ...(s.error ? { error: s.error } : {}) } : undefined;
    },
    async confirmPair(code) {
      await confirmPair(live(), true, code);
      await pollRelay(live());
    },
    async cancelPair() {
      await cancelPair(live());
    },
    async markRead(ids) {
      const c = live();
      let acked = 0;
      for (let i = 0; i < ids.length; i += ACK_MAX_IDS) {
        const res = await c["owner.ack"]({ ids: ids.slice(i, i + ACK_MAX_IDS) as never });
        acked += res.acked;
      }
      if (acked > 0) set({ unread: Math.max(0, state.unread - acked) });
    },
    async revokeDevice(deviceId) {
      await live()["devices.revoke"]({ device: deviceId });
      await pollRelay(live());
    },
    async openAccountPage() {
      const base = ctx.env.CONVENO_API_URL || "https://api.conveno.dev";
      openInBrowser(ctx.platform, `${base}/account`);
    },
  };

  /* ---------- start ---------- */

  try {
    await attach(await open());
  } catch (e) {
    set({ connection: "daemon-down", connectionDetail: reason(e) });
    void reconnect();
  }
  if (!opts.skipExtras) {
    void loadAccount();
    void loadSetupData();
  }
  timers.add(setInterval(() => client && void pollRelay(client), opts.pollMs ?? POLL_MS));
  timers.add(setInterval(() => void watch(), opts.watchMs ?? WATCH_MS));
  for (const t of timers) t.unref();

  return {
    getState: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    actions,
    async close() {
      closed = true;
      for (const t of timers) clearInterval(t);
      offEvent?.();
      await client?.close().catch(() => undefined);
    },
  };
}
