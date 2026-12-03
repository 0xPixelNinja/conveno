/**
 * The app's data layer: one daemon connection, the state the screens read, and every action they
 * can take. It loads once, then follows `events.subscribe` and polls what has no event (sync and
 * devices). When the daemon goes away it says so and reconnects with a growing wait.
 */

import { writeFileSync } from "node:fs";
import { killProcessTree, probeModelMenu, stopRequestPath } from "@conveno/acp";
import {
  type ConvenoClient,
  dataPaths,
  fetchAccountStatus,
  findOnPath,
  readAccountTokens,
  readModelMenus,
  readSettings,
  readSpawnRecord,
  realSpawnDeps,
  SPAWN_TABLE,
  spawnRecordPath,
  spawnSession,
  writeModelMenu,
  writeSettings,
} from "@conveno/core";
import type { EventPayload, Session } from "@conveno/protocol";
import { openInBrowser } from "../account.js";
import { type Ctx, connectOpts } from "../ctx.js";
import { chosenTools } from "../tools.js";
import { readWorkerAccess, saveWorkerAccess } from "../worker-access.js";
import { ACTIVITY_MAX, appendActivity, createActivityTracker } from "./activity.js";
import type { AppActions, AppState, DeviceList, RelayStatus, Store } from "./contract.js";
import { cancelPair, confirmPair, pairStatus, startPair } from "./pair.js";
import { applyFix, getExtras, loadSetup, planFix, setHelpers } from "./setup-data.js";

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
  activity: [],
});

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

/** Only sessions that are online show in the app. */
const online = (list: Session[]): Session[] => list.filter((s) => s.status !== "offline");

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
  const tracker = createActivityTracker();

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

  function applyEvent(e: EventPayload): void {
    // The activity list reads the sessions as they were before this event.
    const seen = tracker.handle(e, state.sessions, ctx.now().getTime());
    const patch: Partial<AppState> = {};
    if (seen.entries.length > 0) patch.activity = appendActivity(state.activity, seen.entries);
    if (seen.message) patch.lastMessage = seen.message;
    switch (e.event) {
      case "session.updated": {
        const s = e.data.session;
        if (e.data.change === "unregistered" || s.status === "offline") {
          patch.sessions = state.sessions.filter((x) => x.id !== s.id);
        } else patch.sessions = upsert(state.sessions, s);
        break;
      }
      case "orchestrator.changed": {
        const id = e.data.orchestrator;
        patch.sessions = state.sessions.map((s) => ({ ...s, isOrchestrator: s.id === id }));
        break;
      }
    }
    set(patch);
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
    const r = await c["session.list"]({});
    const sessions = online(r.sessions as Session[]);
    set({ sessions });
    // The messages from before the app opened, once: after a reconnect the list goes on as it was.
    if (state.activity.length > 0) return;
    const recent = await c["message.recent"]({ limit: ACTIVITY_MAX }).catch(() => undefined);
    if (!recent || recent.messages.length === 0 || state.activity.length > 0) return;
    set({ activity: appendActivity([], tracker.history(recent.messages, sessions)) });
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
      const r = await c["session.list"]({});
      set({ sessions: online(r.sessions as Session[]) });
    } catch {
      void reconnect();
    }
  }

  /* ---------- actions ---------- */

  const nameOf = (id: string): string | undefined => state.sessions.find((s) => s.id === id)?.name;

  const actions: AppActions = {
    async send(to, text) {
      await live()["owner.send"]({ to, text });
    },
    async setLead(sessionId) {
      await live()["orchestrator.claim"]({ sessionId: sessionId as never, via: "home" });
      set({ sessions: state.sessions.map((s) => ({ ...s, isOrchestrator: s.id === sessionId })) });
    },
    async clearLead() {
      await live()["orchestrator.clear"]({});
      set({ sessions: state.sessions.map((s) => ({ ...s, isOrchestrator: false })) });
    },
    async stop(sessionId) {
      const name = nameOf(sessionId);
      const rec = name ? readSpawnRecord(spawnRecordPath(ctx.dataDir, name)) : undefined;
      if (!name || !rec) {
        throw new Error("Only sessions started from Conveno on this machine can be stopped here.");
      }
      if (!rec.acp) throw new Error(`${name} runs in a window. Close it there.`);
      const alive = (): boolean => rec.pid !== undefined && ctx.isAlive(rec.pid);
      writeFileSync(stopRequestPath(spawnRecordPath(ctx.dataDir, rec.name)), "", { mode: 0o600 });
      const end = Date.now() + STOP_WAIT_MS;
      while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      if (alive() && rec.pid !== undefined) killProcessTree(rec.pid, ctx.platform);
      if (rec.agentPid !== undefined && ctx.isAlive(rec.agentPid)) {
        killProcessTree(rec.agentPid, ctx.platform);
      }
    },
    async rename(sessionId, name) {
      const res = await live()["session.rename"]({ sessionId: sessionId as never, name });
      set({ sessions: upsert(state.sessions, res.session as Session) });
    },
    async remove(sessionId) {
      await live()["session.remove"]({ sessionId: sessionId as never });
      set({ sessions: state.sessions.filter((s) => s.id !== sessionId) });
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
        window: p.window,
        confineToHome: false,
      });
      return { sessionId: res.id };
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
    async revokeDevice(deviceId) {
      await live()["devices.revoke"]({ device: deviceId });
      await pollRelay(live());
    },
    async getWorkerAccess() {
      return readWorkerAccess(ctx);
    },
    async setWorkerAccess(choice) {
      saveWorkerAccess(ctx, choice);
    },
    async getWorkerModels() {
      const paths = dataPaths(ctx.platform, ctx.dataDir);
      const settings = readSettings(paths.settings);
      const tools = await chosenTools(ctx);
      return {
        clis: tools
          .filter((cli) => SPAWN_TABLE[cli]?.acp)
          .map((cli) => ({
            cli,
            name: ctx.adapters.find((a) => a.cli === cli)?.displayName ?? cli,
          })),
        choices: settings.workerModels ?? {},
        menus: readModelMenus(paths.workerModels),
      };
    },
    async setWorkerModels(choices) {
      const paths = dataPaths(ctx.platform, ctx.dataDir);
      writeSettings(paths.settings, {
        workerModels: Object.keys(choices).length > 0 ? choices : null,
      });
    },
    probeModelMenu: (cli, signal) =>
      probeModelMenu({
        cli,
        ...(signal ? { signal } : {}),
        env: ctx.env,
        platform: ctx.platform,
        home: ctx.home,
        npxConsent:
          readSettings(dataPaths(ctx.platform, ctx.dataDir).settings).acpAdapterNpx === true,
        which: (name) => findOnPath(name, ctx.env, ctx.platform),
      }),
    async rememberModelMenu(cli, menu) {
      writeModelMenu(dataPaths(ctx.platform, ctx.dataDir).workerModels, cli, menu);
    },
    async openAccountPage() {
      const base = ctx.env.CONVENO_API_URL || "https://api.conveno.dev";
      openInBrowser(ctx.platform, `${base}/account`);
    },
    async refreshAccount() {
      await loadAccount();
      if (client) await pollRelay(client);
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
