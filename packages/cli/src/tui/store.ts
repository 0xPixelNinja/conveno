/**
 * The app's data layer: one daemon connection, the state the screens read, and every action they
 * can take. It loads once, then follows `events.subscribe` and polls what has no event (sync and
 * devices). When the daemon goes away it says so and reconnects with a growing wait.
 */

import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { probeModelMenu } from "@conveno/acp";
import {
  AccountError,
  appUrl,
  type ConvenoClient,
  dataPaths,
  fetchAccountStatus,
  findOnPath,
  planTerminal,
  readAccountTokens,
  readModelMenus,
  readSettings,
  realSpawnDeps,
  SPAWN_TABLE,
  SpawnError,
  signedInAccountApi,
  spawnSession,
  UPDATING,
  writeModelMenu,
  writeSettings,
} from "@conveno/core";
import type { EventPayload, Session, SessionId } from "@conveno/protocol";
import { openInBrowser } from "../account.js";
import { type Ctx, connectOpts } from "../ctx.js";
import { tilde } from "../fmt.js";
import { readWorkerAccess, saveWorkerAccess } from "../helper-access.js";
import { readLimits, saveLimits } from "../limits.js";
import { chosenTools } from "../tools.js";
import { isNewer, latestVersion } from "../update.js";
import { installUpdate as installNow, updateDeps } from "../update-run.js";
import { VERSION } from "../version.js";
import { ACTIVITY_MAX, appendActivity, createActivityTracker } from "./activity.js";
import {
  type AppActions,
  type AppState,
  type DeviceList,
  HelperStartError,
  type RelayStatus,
  type Store,
} from "./contract.js";
import { answerErrorText } from "./needs.js";
import { answerRequest, type LinkRun, startLink } from "./pair.js";
import { applyFix, getExtras, loadCheckup, loadSetup, planFix, setHelpers } from "./setup-data.js";

/** Where Pro is bought: the billing page of the web app (`CONVENO_APP_URL`, else production). */
export const billingUrl = (env: NodeJS.ProcessEnv): string => `${appUrl(env)}/billing?start=pro`;

const POLL_MS = 15_000;
const WATCH_MS = 5_000;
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
  requests: [],
  activity: [],
});

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** `stopped` when `conveno uninstall` stopped the service, so the app waits instead of starting it. */
const downState = (e: unknown): "daemon-down" | "stopped" => {
  const kind = (e as { kind?: unknown } | null)?.kind;
  return kind === "uninstalled" || kind === "stopped" ? "stopped" : "daemon-down";
};

/** What a failed connect changes: the state, and for a held stop, that Start is what brings it back. */
const downPatch = (e: unknown, service: AppState["service"]): Partial<AppState> => ({
  connection: downState(e),
  connectionDetail: reason(e),
  ...((e as { kind?: unknown } | null)?.kind === "stopped"
    ? { service: { ...service, heldStopped: true } }
    : {}),
});

function upsertBy<T>(list: T[], item: T, key: (x: T) => string): T[] {
  const i = list.findIndex((x) => key(x) === key(item));
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

const upsert = <T extends { id: string }>(list: T[], item: T): T[] =>
  upsertBy(list, item, (x) => x.id);

/** Open and away sessions show in the app. */
const shown = (s: Session): boolean => s.status !== "offline";
const online = (list: Session[]): Session[] => list.filter(shown);

/** What the daemon cares about in the account: a change means it looks at the sign-in again. */
const accountKey = (a: AppState["account"]): string =>
  `${a?.signedIn}|${a?.expired}|${a?.plan}|${a?.status}`;

export async function createStore(ctx: Ctx, opts: StoreOptions = {}): Promise<Store> {
  // Trying again by itself, the app never starts a service that `conveno uninstall` stopped.
  const open =
    opts.connect ?? (() => ctx.connect({ ...connectOpts(ctx, true), keepStopped: true }));
  const backoff = opts.backoffMs ?? BACKOFF_MS;
  let state = initial();
  const listeners = new Set<() => void>();
  let client: ConvenoClient | undefined;
  let offEvent: (() => void) | undefined;
  let closed = false;
  let reconnecting = false;
  /** The person stopped the service from the app: nothing connects again until they start it. */
  let held = false;
  let link: LinkRun | undefined;
  const timers = new Set<ReturnType<typeof setInterval>>();
  const tracker = createActivityTracker();

  const set = (patch: Partial<AppState>): void => {
    state = { ...state, ...patch };
    for (const l of [...listeners]) l();
  };

  const live = (): ConvenoClient => {
    if (held || (state.connection === "stopped" && state.service?.heldStopped)) {
      throw new Error(
        "Conveno's background service is stopped. Start it from Stop or start Conveno in the menu.",
      );
    }
    if (state.connection === "stopped") {
      throw new Error(
        "Conveno's background service is stopped. Run conveno setup to start it again.",
      );
    }
    if (state.connection === "daemon-down" && state.connectionDetail === UPDATING) {
      throw new Error(UPDATING);
    }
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
    if (seen.entries.length > 0 || seen.retract) {
      const kept = seen.retract
        ? state.activity.filter((a) => !seen.retract?.includes(a.id))
        : state.activity;
      patch.activity = appendActivity(kept, seen.entries);
    }
    if (seen.message) patch.lastMessage = seen.message;
    switch (e.event) {
      case "session.updated": {
        const s = e.data.session;
        if (e.data.change === "unregistered" || !shown(s)) {
          patch.sessions = state.sessions.filter((x) => x.id !== s.id);
        } else patch.sessions = upsert(state.sessions, s);
        break;
      }
      case "devices.request": {
        const r = e.data.request;
        const next = upsertBy(state.requests, r, (x) => x.requestId);
        patch.requests = next;
        break;
      }
    }
    set(patch);
  }

  /* ---------- loading ---------- */

  async function pollRelay(c: ConvenoClient): Promise<void> {
    // A daemon with the relay off answers MethodNotFound (or an error): leave both undefined.
    const [relay, devices, requests] = await Promise.all([
      c["relay.status"]({}).catch(() => undefined),
      c["devices.list"]({}).catch(() => undefined),
      c["devices.requests"]({}).catch(() => undefined),
    ]);
    const patch: Partial<AppState> = {};
    if (relay) patch.relay = relay as RelayStatus;
    if (devices) patch.devices = devices as DeviceList;
    if (requests) patch.requests = requests.requests;
    if (relay || devices || state.relay || state.devices) set(patch);
  }

  async function loadAccount(): Promise<void> {
    const file = dataPaths(ctx.platform, ctx.dataDir).account;
    const tokens = await readAccountTokens(file).catch(() => undefined);
    if (!tokens) return set({ account: { signedIn: false, checked: true } });
    if (!state.account?.signedIn) set({ account: { signedIn: true, checked: false } });
    try {
      const s = await fetchAccountStatus(tokens.refreshToken, {
        apiBase: signedInAccountApi(file, ctx.env),
        now: () => ctx.now().getTime(),
      });
      set({
        account: {
          signedIn: true,
          checked: true,
          plan: s.plan,
          ...(s.status ? { status: s.status } : {}),
          ...(s.status === "trialing" && s.trialDaysLeft !== null && s.trialDaysLeft !== undefined
            ? { trialDaysLeft: s.trialDaysLeft }
            : {}),
        },
      });
    } catch (e) {
      if (e instanceof AccountError && e.code === "session_expired") {
        set({ account: { signedIn: false, checked: true, expired: true } });
      } else set({ account: { signedIn: true, checked: false } });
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
    const r = await c["session.list"]({ includeOffline: true });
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
    set({
      connection: "ready",
      service: {
        ...(typeof c.daemonVersion === "string" ? { version: c.daemonVersion } : {}),
        ...(typeof c.daemonStartedAt === "string" ? { startedAt: c.daemonStartedAt } : {}),
      },
    });
  }

  /* ---------- connection ---------- */

  async function reconnect(): Promise<void> {
    if (reconnecting || closed || held) return;
    reconnecting = true;
    if (state.connection !== "daemon-down" && state.connection !== "stopped") {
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
      if (closed || held) break;
      try {
        const c = await open();
        if (held) {
          await c.close().catch(() => undefined);
          break;
        }
        await attach(c);
        const { connectionDetail: _gone, ...rest } = state;
        state = rest;
        set({});
        break;
      } catch (e) {
        set(downPatch(e, state.service));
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
      set({ sessions: online(r.sessions as Session[]) });
    } catch {
      void reconnect();
    }
  }

  /* ---------- actions ---------- */

  const actions: AppActions = {
    async send(to, text) {
      await live()["owner.send"]({ to, text });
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
      try {
        const res = await spawnSession(deps, {
          cli: p.cli,
          callerCwd: ctx.cwd,
          cwd: p.cwd,
          name: p.name,
          task: p.prompt,
          window: p.window,
          access: p.access,
          model: p.model,
          effort: p.effort,
          confineToHome: false,
        });
        return { sessionId: res.id, name: res.name };
      } catch (e) {
        // A SpawnError carries what happened and what to do; the screens show one line.
        if (e instanceof SpawnError) {
          throw new HelperStartError(e.fix ? `${e.message} ${e.fix}` : e.message, e.code);
        }
        throw e;
      }
    },
    canOpenWindow: () =>
      planTerminal({
        platform: ctx.platform,
        env: ctx.env,
        cwd: ctx.cwd,
        title: "conveno",
        runner: ctx.spawnRunner ?? [process.execPath, process.argv[1] ?? "conveno"],
        which: (name) => findOnPath(name, ctx.env, ctx.platform),
      }).ok,
    workFolder: () => tilde(ctx.cwd, ctx.home),
    async resolveFolder(text) {
      const typed = text.trim();
      if (typed === "") throw new Error("Type a folder.");
      const expanded =
        typed === "~"
          ? ctx.home
          : typed.startsWith("~/") || typed.startsWith("~\\")
            ? join(ctx.home, typed.slice(2))
            : typed;
      const full = resolve(ctx.cwd, expanded);
      const info = await stat(full).catch(() => undefined);
      if (!info) throw new Error(`There is no folder called ${typed}.`);
      if (!info.isDirectory()) throw new Error(`${typed} is a file, not a folder.`);
      return full;
    },
    async pauseService() {
      held = true;
      const old = client;
      client = undefined;
      offEvent?.();
      offEvent = undefined;
      set({
        connection: "stopped",
        service: { ...state.service, heldStopped: true },
      });
      await old?.close().catch(() => undefined);
    },
    async resumeService() {
      let c: ConvenoClient | undefined;
      try {
        c = await open();
        await attach(c);
      } catch (e) {
        offEvent?.();
        offEvent = undefined;
        client = undefined;
        await c?.close().catch(() => undefined);
        set({ connection: "stopped", connectionDetail: reason(e) });
        throw new Error(reason(e));
      }
      held = false;
      const { connectionDetail: _gone, ...rest } = state;
      state = rest;
      set({});
    },
    async stop(sessionId) {
      const s = state.sessions.find((x) => x.id === sessionId);
      if (!s) throw new Error("That one is gone already.");
      if (s.remote) throw new Error("That one is on another computer. Stop it there.");
      if (!s.helper)
        throw new Error("That one runs in its own window. Close the window to stop it.");
      await live()["helper.stop"]({ target: s.id });
    },
    async lastAnswer(sessionId) {
      const r = await live()["helper.lastAnswer"]({ sessionId: sessionId as SessionId });
      return r.answer;
    },
    getCheckup: () => loadCheckup(ctx),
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
    async startLink(onView) {
      link?.stop();
      link = undefined;
      link = await startLink(live(), {
        onView: (v) => {
          onView(v);
          // Linked: show the computers at once, not at the next poll.
          if (v.status.state === "done") void pollRelay(live()).catch(() => undefined);
        },
      });
    },
    async answerLink(accept) {
      if (!link) throw new Error("Nothing is being linked.");
      await link.answer(accept);
    },
    stopLink() {
      link?.stop();
      link = undefined;
    },
    async answerRequest(requestId, answer) {
      const r = await answerRequest(live(), requestId, answer);
      set({ requests: upsertBy(state.requests, r, (x) => x.requestId) });
      if (r.state === "done") await pollRelay(live());
      return r;
    },
    async keepDevice(deviceId) {
      await live()["devices.keep"]({ device: deviceId as never });
      await pollRelay(live());
    },
    async webApproval(action, id) {
      const r = await live()["devices.webApproval"]({
        action,
        ...(id && action === "add" ? { ticket: id } : {}),
        ...(id && action === "remove" ? { approverId: id as never } : {}),
      });
      if (action === "start" && r.url) openInBrowser(ctx.platform, r.url);
      if (action !== "status") await pollRelay(live());
      return r;
    },
    async revokeDevice(deviceId) {
      await live()["devices.revoke"]({ device: deviceId });
      await pollRelay(live());
    },
    async renameDevice(name) {
      const r = await live()["devices.rename"]({ name });
      await pollRelay(live());
      return r.name;
    },
    async acceptDeviceList(head) {
      const r = await live()["devices.accept"]({ head });
      await pollRelay(live());
      return { member: r.member };
    },
    async resetDeviceList() {
      const r = await live()["devices.reset"]({});
      await pollRelay(live());
      return { newIdentity: r.newIdentity === true };
    },
    async getWorkerAccess() {
      return readWorkerAccess(ctx);
    },
    async setWorkerAccess(choice) {
      saveWorkerAccess(ctx, choice);
    },
    async getLimits() {
      return readLimits(ctx);
    },
    async setLimits(choice) {
      saveLimits(ctx, choice);
    },
    async answerNeed(sessionId, needId, answer) {
      try {
        // `via: "tui"`: only this screen answers for the person (PROTOCOL.md 5.10).
        await live()["needs.answer"]({
          sessionId: sessionId as SessionId,
          id: needId,
          answer,
          via: "tui",
        });
      } catch (e) {
        throw new Error(answerErrorText(e));
      }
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
      const base = signedInAccountApi(dataPaths(ctx.platform, ctx.dataDir).account, ctx.env);
      openInBrowser(ctx.platform, `${base}/account`);
    },
    async getPro() {
      openInBrowser(ctx.platform, billingUrl(ctx.env));
    },
    async checkUpdate() {
      const latest = await latestVersion(updateDeps(ctx), { force: true });
      if (latest && isNewer(latest, VERSION)) set({ update: { current: VERSION, latest } });
      return { current: VERSION, ...(latest ? { latest } : {}) };
    },
    async installUpdate(version, onLine) {
      let stopped = false;
      try {
        const out = await installNow(ctx, version, {
          retry: "press u",
          ...(onLine ? { onLine } : {}),
          // This app's own connection would start the service again at once: let go of it first.
          async release() {
            stopped = true;
            const old = client;
            client = undefined;
            offEvent?.();
            offEvent = undefined;
            await old?.close().catch(() => undefined);
          },
          // The service runs again, so the app can now end the way the signal asked.
          onSignal: (s) => process.kill(process.pid, s),
        });
        const u = state.update;
        if (out.kind === "done" && u) set({ update: { ...u, installed: true } });
        return out;
      } finally {
        if (stopped) void reconnect();
      }
    },
    async refreshAccount(o) {
      const before = accountKey(state.account);
      await loadAccount();
      if (client && (o?.signedIn || accountKey(state.account) !== before)) {
        await client["relay.recheck"]({}).catch(() => undefined);
      }
      if (client) await pollRelay(client);
    },
  };

  /* ---------- updates ---------- */

  /** Once a day at most, in the background, and silent when it cannot ask. */
  async function loadUpdate(): Promise<void> {
    const latest = await latestVersion(updateDeps(ctx));
    if (latest && isNewer(latest, VERSION) && !closed)
      set({ update: { current: VERSION, latest } });
  }

  /* ---------- start ---------- */

  try {
    await attach(await open());
  } catch (e) {
    set(downPatch(e, state.service));
    void reconnect();
  }
  if (!opts.skipExtras) {
    void loadUpdate();
    void loadAccount();
    void loadSetupData();
  }
  timers.add(setInterval(() => client && void pollRelay(client), opts.pollMs ?? POLL_MS));
  timers.add(setInterval(() => void watch(), opts.watchMs ?? WATCH_MS));
  for (const t of timers) t.unref();

  return {
    getState: () => state,
    now: () => ctx.now().getTime(),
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
