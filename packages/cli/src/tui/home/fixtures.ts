/** Fake sessions and a fake store for the home tests and the preview script. Not used by the app. */
import type { LinkRequest, Session } from "@conveno/protocol";
import type { ActivityEntry, AppActions, AppState, Store } from "../contract.js";

export const sid = (n: number): string => `1${String(n).padStart(25, "0")}`;

export function fakeSession(n: number, over: Partial<Session> = {}): Session {
  return {
    id: sid(n),
    name: `helper-${n}`,
    cli: "claude",
    deviceId: "dev",
    cwd: "/work",
    status: "idle",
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
 * session on this computer with helpers under it (one waiting for permission, one denied), a
 * window another session started, a helper the person started, loose sessions in a second folder,
 * and at 14 two on other computers (one waiting for you there).
 */
const by = (n: number, name: string): Partial<Session> => ({
  startedBy: sid(n) as Session["id"],
  startedByName: name as never,
});
const helper = (n: number, name: string): Partial<Session> => ({
  helper: true,
  deliveryTier: "acp",
  spawned: true,
  ...by(n, name),
});

export function fleet(n: number): Session[] {
  const all: Session[] = [
    fakeSession(1, {
      name: "main",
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
      ...helper(1, "main"),
      unreadCount: 2,
      cwd: "/code/api",
    }),
    fakeSession(3, {
      cli: "opencode",
      name: "login-page",
      status: "busy",
      model: "kimi-k2",
      ...helper(1, "main"),
      cwd: "/code/api",
    }),
    fakeSession(4, {
      cli: "antigravity",
      name: "web-1",
      statusText: "denied: rm -rf dist",
      model: "gemini-3",
      ...helper(1, "main"),
      cwd: "/code/api",
    }),
    fakeSession(5, {
      cli: "grok",
      name: "docs",
      unreadCount: 1,
      model: "grok-4",
      spawned: true,
      ...by(1, "main"),
      cwd: "/code/api",
    }),
    fakeSession(6, {
      cli: "claude",
      name: "notes",
      status: "busy",
      model: "haiku",
      helper: true,
      deliveryTier: "acp",
      spawned: true,
      cwd: "/code/docs",
    }),
    fakeSession(7, {
      cli: "codex",
      name: "job-8",
      model: "gpt-5 · med",
      ...helper(2, "api-fix"),
      cwd: "/code/api",
    }),
    fakeSession(8, {
      cli: "opencode",
      name: "job-9",
      model: "kimi-k2",
      ...helper(2, "api-fix"),
      cwd: "/code/api",
    }),
    fakeSession(9, {
      cli: "antigravity",
      name: "job-10",
      status: "busy",
      model: "gemini-3",
      ...helper(2, "api-fix"),
      cwd: "/code/api",
    }),
    fakeSession(10, {
      cli: "grok",
      name: "job-11",
      status: "waiting_on_question",
      statusText: "waiting for permission: write src/auth/session.ts",
      model: "grok-4",
      cwd: "/code/docs",
    }),
    fakeSession(11, { cli: "claude", name: "job-12", model: "sonnet", cwd: "/code/docs" }),
    fakeSession(12, { cli: "antigravity", name: "job-14", model: "gemini-3", cwd: "/code/docs" }),
    fakeSession(13, {
      name: "studio-linux:review",
      status: "busy",
      model: "sonnet · high",
      remote: true,
      deviceName: "studio-linux",
      waitingForYou: true,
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
    'Claude Code (main) → Codex (api-fix) "run the tests in api/"',
    "Codex (api-fix) is waiting for permission: pnpm test --filter api",
    'Claude Code (main) → OpenCode (login-page) "start on the login page"',
    "Antigravity (web-1) was denied: rm -rf dist",
    'OpenCode (login-page) → Claude Code (main) "login form done, needs review"',
    "Claude Code (review) joined from studio-linux",
    'Codex (api-fix) → Claude Code (main) "3 tests fail in api/auth"',
    "OpenCode woke up",
  ];
  return lines.map((text, i) => ({
    id: i + 1,
    at: new Date(2026, 10, 27, 12, 3 + i).getTime(),
    text,
  }));
}

/** A new computer's request, as a linked computer sees it. */
export function fakeRequest(requestId = "r1", over: Partial<LinkRequest> = {}): LinkRequest {
  return {
    requestId,
    deviceId: "01KB0000000000000000000009" as LinkRequest["deviceId"],
    name: "Dev-PC",
    platform: "windows",
    since: "2026-12-12T10:00:00.000Z",
    state: "new",
    ...over,
  };
}

function fakeState(over: Partial<AppState> = {}): AppState {
  return { connection: "ready", sessions: [], requests: [], activity: [], ...over };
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
    rename: none,
    remove: none,
    spawn: async () => ({}),
    canOpenWindow: () => false,
    workFolder: () => "~/code",
    resolveFolder: async (text) => (text.startsWith("/") ? text : `/home/me/${text}`),
    pauseService: none,
    resumeService: none,
    stop: none,
    lastAnswer: async () => undefined,
    getCheckup: async () => ({ groups: [] }),
    refreshSetup: none,
    planFix: async () => ({ files: [] }),
    applyFix: none,
    getExtras: async () => ({ helpers: false }),
    setHelpers: none,
    startLink: none,
    answerLink: none,
    stopLink: () => undefined,
    answerRequest: async (requestId) => fakeRequest(requestId),
    keepDevice: none,
    webApproval: async () => ({ state: "off", approvers: [] }),
    revokeDevice: none,
    renameDevice: async (name) => name,
    acceptDeviceList: async () => ({ member: true }),
    resetDeviceList: async () => ({ newIdentity: false }),
    getWorkerAccess: async () => ({ access: "edit", unanswered: "deny", waitSec: 120 }),
    setWorkerAccess: none,
    getLimits: async () => ({ turns: 300, hops: 100 }),
    setLimits: async () => undefined,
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
