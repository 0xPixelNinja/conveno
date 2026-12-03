/** Fake sessions and a fake store for the home tests and the preview script. Not used by the app. */
import type { Session } from "@conveno/protocol";
import type { AppActions, AppState, Store } from "../contract.js";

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
): FakeStore {
  let state = fakeState(initial);
  const listeners = new Set<() => void>();
  const all: AppActions = {
    send: none,
    setLead: none,
    clearLead: none,
    stop: none,
    rename: none,
    remove: none,
    spawn: async () => ({}),
    refreshSetup: none,
    planFix: async () => ({ files: [] }),
    applyFix: none,
    getExtras: async () => ({ helpers: false }),
    setHelpers: none,
    pair: async () => ({ words: ["amber", "river", "stone"], expiresAt: "2999-01-01T00:00:00Z" }),
    pairStatus: async () => undefined,
    confirmPair: none,
    cancelPair: none,
    revokeDevice: none,
    getWorkerAccess: async () => ({ access: "edit", unanswered: "deny", waitSec: 120 }),
    setWorkerAccess: none,
    getWorkerModels: async () => ({ clis: [], choices: {}, menus: {} }),
    setWorkerModels: none,
    probeModelMenu: async () => ({ ok: false, message: "No probe in this test." }),
    rememberModelMenu: none,
    openAccountPage: none,
    refreshAccount: none,
    ...actions,
  };
  return {
    getState: () => state,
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
