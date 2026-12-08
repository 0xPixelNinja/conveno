/** Fake sessions and a fake store for the home tests and the preview script. Not used by the app. */
import type { Session } from "@conveno/protocol";
import type { ActivityEntry, AppActions, AppState, Store } from "../contract.js";

export const sid = (n: number): string => `1${String(n).padStart(25, "0")}`;

export function fakeSession(n: number, over: Partial<Session> = {}): Session {
  return {
    id: sid(n),
    name: `worker-${n}`,
    cli: "claude",
    deviceId: "dev",
    cwd: "/work",
    status: "idle",
    isOrchestrator: false,
    deliveryTier: "live",
    spawned: false,
    spawnDepth: 0,
    startedAt: `2026-11-27T14:${String(n % 60).padStart(2, "0")}:00.000Z`,
    lastSeenAt: "2026-11-27T14:00:00.000Z",
    ...over,
  } as unknown as Session;
}

/**
 * A team of `n` sessions (at least 2; 2, 5, 6, 12 or 14 read best) like the design mockups: a
 * lead on this computer with workers under it (one waiting for permission, one denied), loose sessions, and at 14 two on
 * other computers.
 */
const by = (n: number): Session["id"] => sid(n) as Session["id"];

export function fleet(n: number): Session[] {
  const all: Session[] = [
    fakeSession(1, {
      name: "boss",
      isOrchestrator: true,
      status: "busy",
      statusText: "reviewing api/auth",
      model: "sonnet · high",
      cwd: "/code/api",
    }),
    fakeSession(2, {
      cli: "codex",
      name: "api-fix",
      status: "waiting_on_question",
      statusText: "waiting for permission: pnpm test --filter api",
      model: "gpt-5 · high",
      spawnedBy: by(1),
      spawned: true,
      unreadCount: 2,
      cwd: "/code/api",
    }),
    fakeSession(3, {
      cli: "opencode",
      name: "login-page",
      status: "busy",
      model: "kimi-k2",
      spawnedBy: by(1),
    }),
    fakeSession(4, {
      cli: "antigravity",
      name: "web-1",
      statusText: "denied: rm -rf dist",
      model: "gemini-3",
      spawnedBy: by(1),
    }),
    fakeSession(5, { cli: "grok", name: "docs", unreadCount: 1, model: "grok-4" }),
    fakeSession(6, {
      cli: "claude",
      name: "job-7",
      status: "busy",
      model: "haiku",
      spawnedBy: by(2),
    }),
    fakeSession(7, { cli: "codex", name: "job-8", model: "gpt-5 · med", spawnedBy: by(2) }),
    fakeSession(8, { cli: "opencode", name: "job-9", model: "kimi-k2", spawnedBy: by(2) }),
    fakeSession(9, { cli: "antigravity", name: "job-10", status: "busy", model: "gemini-3" }),
    fakeSession(10, {
      cli: "grok",
      name: "job-11",
      status: "waiting_on_question",
      statusText: "waiting for permission: write src/auth/session.ts",
      model: "grok-4",
    }),
    fakeSession(11, { cli: "claude", name: "job-12", model: "sonnet" }),
    fakeSession(12, { cli: "antigravity", name: "job-14", model: "gemini-3" }),
    fakeSession(13, {
      name: "studio-linux:review",
      status: "busy",
      model: "sonnet · high",
      remote: true,
      deviceName: "studio-linux",
    } as Partial<Session>),
    fakeSession(14, {
      cli: "codex",
      name: "work-laptop:job-13",
      status: "busy",
      model: "gpt-5 · high",
      remote: true,
      deviceName: "work-laptop",
    } as Partial<Session>),
  ];
  return all.slice(0, Math.max(2, n));
}

/** A few activity lines to go with `fleet`. */
export function fleetActivity(): ActivityEntry[] {
  const lines = [
    'Claude Code (boss) → Codex (api-fix) "run the tests in api/"',
    "Codex (api-fix) is waiting for permission: pnpm test --filter api",
    'Claude Code (boss) → OpenCode (login-page) "start on the login page"',
    "Antigravity (web-1) was denied: rm -rf dist",
    'OpenCode (login-page) → Claude Code (boss) "login form done, needs review"',
    "Claude Code (review) joined from studio-linux",
    'Codex (api-fix) → Claude Code (boss) "3 tests fail in api/auth"',
    "OpenCode woke up",
  ];
  return lines.map((text, i) => ({
    id: i + 1,
    at: new Date(2026, 10, 27, 12, 3 + i).getTime(),
    text,
  }));
}

export function fakeState(over: Partial<AppState> = {}): AppState {
  return { connection: "ready", sessions: [], activity: [], ...over };
}

export interface FakeStore extends Store {
  /** Change the state and tell the screens. */
  set(patch: Partial<AppState>): void;
}

const none = async (): Promise<void> => undefined;

export function fakeStore(
  initial: Partial<AppState> = {},
  actions: Partial<AppActions> = {},
  /** The clock the screens read. Default: the system's. */
  now?: () => number,
): FakeStore {
  let state = fakeState(initial);
  const listeners = new Set<() => void>();
  const all: AppActions = {
    send: none,
    setLead: none,
    clearLead: none,
    rename: none,
    remove: none,
    spawn: async () => ({}),
    canOpenWindow: () => false,
    workFolder: () => "~/code",
    stop: none,
    getCheckup: async () => ({ groups: [] }),
    refreshSetup: none,
    planFix: async () => ({ files: [] }),
    applyFix: none,
    getExtras: async () => ({ helpers: false }),
    setHelpers: none,
    pair: async () => ({ words: ["1234", "5678"], expiresAt: "2999-01-01T00:00:00Z" }),
    pairStatus: async () => undefined,
    confirmPair: none,
    cancelPair: async () => "stopped" as const,
    revokeDevice: none,
    renameDevice: async (name) => name,
    acceptDeviceList: async () => ({ member: true }),
    resetDeviceList: async () => ({ newIdentity: false }),
    getWorkerAccess: async () => ({ access: "edit", unanswered: "deny", waitSec: 120 }),
    setWorkerAccess: none,
    getLimits: async () => ({ turns: 300, hops: 100 }),
    setLimits: async () => undefined,
    getLeadAnswers: async () => false,
    setLeadAnswers: none,
    answerNeed: none,
    getWorkerModels: async () => ({ clis: [], choices: {}, menus: {} }),
    setWorkerModels: none,
    probeModelMenu: async () => ({ ok: false, message: "No probe in this test." }),
    rememberModelMenu: none,
    openAccountPage: none,
    startTrial: none,
    checkUpdate: async () => ({ current: "0.2.1" }),
    installUpdate: async () => ({ kind: "done" }),
    refreshAccount: none,
    ...actions,
  };
  return {
    getState: () => state,
    ...(now ? { now } : {}),
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(patch) {
      state = { ...state, ...patch };
      for (const l of [...listeners]) l();
    },
    actions: all,
    close: none,
  };
}
