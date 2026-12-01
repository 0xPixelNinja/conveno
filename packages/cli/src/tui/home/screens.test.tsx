import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit } from "../kit/harness.js";
import { flush, pressUntil } from "../test-helpers.js";
import { AccountScreen, planText } from "./account.js";
import { ComputersScreen, machinesOf, needsPro } from "./computers.js";
import type { HomeDeps } from "./deps.js";
import { fakeStore } from "./fixtures.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";

function fakeDeps(over: Partial<HomeDeps> = {}): HomeDeps {
  return {
    signIn: async () => undefined,
    signOut: async () => undefined,
    stopService: async () => undefined,
    removeSetup: async () => undefined,
    ...over,
  };
}

const device = (name: string, over: Record<string, unknown> = {}) => ({
  deviceId: `id-${name}`,
  name,
  fingerprint: "ab:cd",
  self: false,
  online: true,
  sessions: 2,
  ...over,
});

const pro: Partial<AppState> = {
  account: { signedIn: true, plan: "pro", trialDaysLeft: 12 },
  relay: {
    state: "connected",
    device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
    peers: [],
  } as never,
  devices: { devices: [device("desk", { self: true }), device("laptop")] } as never,
};

function mount(
  node: (s: ReturnType<typeof fakeStore>) => React.ReactElement,
  state: Partial<AppState>,
  actions: Partial<AppActions> = {},
) {
  const store = fakeStore(state, actions);
  const r = render(<Kit>{node(store)}</Kit>);
  const frame = (): string => r.lastFrame() ?? "";
  return { r, store, frame, press: (k: string, c: () => void) => pressUntil(r.stdin, k, c) };
}

async function type(m: { r: { stdin: { write(s: string): void } } }, text: string): Promise<void> {
  for (const ch of text) {
    m.r.stdin.write(ch);
    await flush(2);
  }
}

describe("other computers", () => {
  it("lists this computer first, then yours, with their state", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
    );
    const f = m.frame();
    expect(f).toContain("Other computers");
    expect(f).toContain("Signed in · Pro, 12 days of trial left");
    expect(f.indexOf("desk (this one)")).toBeLessThan(f.indexOf("laptop"));
    expect(f).toContain("online · 2 sessions");
  });

  it("sorts this computer first, and builds a list from the relay when devices are missing", () => {
    expect(machinesOf({ devices: pro.devices } as never).map((d) => d.name)).toEqual([
      "desk",
      "laptop",
    ]);
    const fromRelay = machinesOf({
      relay: { device: { deviceId: "me", name: "me", fingerprint: "x" }, peers: [device("p")] },
    } as never);
    expect(fromRelay.map((d) => d.name)).toEqual(["me", "p"]);
    expect(machinesOf({})).toEqual([]);
  });

  it("pitches in two lines without Pro, with a Sign in button", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        account: { signedIn: false },
      },
    );
    const f = m.frame().replace(/\s+/g, " ");
    expect(f).toContain(
      "Got another computer or a server? Sign in to Conveno and their AI tools join this team.",
    );
    expect(f).toContain("We only see computer names and message sizes.");
    expect(f).toContain("[ Sign in ]");
    expect(f).not.toContain("this one");
  });

  it("pitches when signed in without Pro, and opens the plans instead", async () => {
    const openAccountPage = vi.fn(async () => undefined);
    const state = {
      ...pro,
      account: { signedIn: true, plan: "free" },
      relay: { state: "not_pro" } as never,
    };
    expect(needsPro(fakeStore(state).getState())).toBe(true);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      state,
      {
        openAccountPage,
      },
    );
    expect(m.frame()).toContain("[ See plans ]");
    await m.press("\r", () => expect(openAccountPage).toHaveBeenCalled());
  });

  it("signs in from the pitch: shows the code, then reads the account again", async () => {
    let finish: () => void = () => undefined;
    const refreshAccount = vi.fn(async () => undefined);
    const signIn = vi.fn(
      (onCode: (c: { url: string; code: string }) => void) =>
        new Promise<void>((resolve) => {
          onCode({ url: "https://example.test/device?code=ABCD1234", code: "ABCD-1234" });
          finish = resolve;
        }),
    );
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps({ signIn })} onBack={() => undefined} />,
      {
        account: { signedIn: false },
      },
      { refreshAccount },
    );
    await m.press("\r", () => expect(m.frame()).toContain("ABCD-1234"));
    expect(m.frame()).toContain("Waiting for you to approve it in your browser");
    finish();
    await vi.waitFor(() => expect(refreshAccount).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Other computers"));
  });

  it("says why signing in failed and tries again on enter", async () => {
    const signIn = vi
      .fn<HomeDeps["signIn"]>()
      .mockRejectedValueOnce(new Error("Could not reach the Conveno account server."))
      .mockImplementation((onCode) => {
        onCode({ url: "https://example.test", code: "WXYZ-0000" });
        return new Promise(() => undefined);
      });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps({ signIn })} onBack={() => undefined} />,
      {
        account: { signedIn: false },
      },
    );
    await m.press("\r", () =>
      expect(m.frame()).toContain("Could not reach the Conveno account server."),
    );
    await m.press("\r", () => expect(m.frame()).toContain("WXYZ-0000"));
    expect(signIn).toHaveBeenCalledTimes(2);
  });

  it("removes another computer after a confirm, but not this one", async () => {
    const revokeDevice = vi.fn(async () => undefined);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
      {
        revokeDevice,
      },
    );
    await m.press("x", () => expect(m.frame()).toContain("That's this computer."));
    m.r.stdin.write(DOWN);
    await flush();
    await m.press("x", () => expect(m.frame()).toContain("Remove laptop?"));
    // Keep is the default.
    expect(m.frame()).toContain("[ Keep it ]");
    m.r.stdin.write(RIGHT);
    await vi.waitFor(() => expect(m.frame()).toContain("[ Remove it ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(revokeDevice).toHaveBeenCalledWith("id-laptop"));
    await vi.waitFor(() => expect(m.frame()).toContain("Removed laptop."));
  });

  it("adds a computer with pairing words", async () => {
    const confirmPair = vi.fn(async () => undefined);
    const pair = vi.fn(async () => ({
      words: ["amber", "river", "stone"],
      expiresAt: "2999-01-01T00:00:00Z",
    }));
    const pairStatus = vi.fn(async () => ({ state: "done" }));
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
      {
        pair,
        confirmPair,
        pairStatus,
      },
    );
    await m.press("a", () => expect(m.frame()).toContain("amber   river   stone"));
    await flush(10);
    expect(m.frame()).toContain("conveno devices join");
    await type(m, "fox owl pine");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(confirmPair).toHaveBeenCalledWith("fox owl pine"));
    await vi.waitFor(() => expect(m.frame()).toContain("Linked."));
    await m.press("\r", () => expect(m.frame()).toContain("Signed in"));
  });

  it("stops pairing on esc and says nothing got linked", async () => {
    const cancelPair = vi.fn(async () => undefined);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
      {
        cancelPair,
      },
    );
    await m.press("a", () => expect(m.frame()).toContain("amber   river   stone"));
    await m.press(ESC, () => expect(cancelPair).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Nothing got linked."));
  });

  it("shows a wrong code's reason and lets you type again", async () => {
    const confirmPair = vi.fn(async () => {
      throw new Error("Those are not the words the other computer shows.");
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
      {
        confirmPair,
      },
    );
    await m.press("a", () => expect(m.frame()).toContain("amber   river   stone"));
    await flush(10);
    await type(m, "nope");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Those are not the words"));
  });

  it("goes back on esc", async () => {
    const onBack = vi.fn();
    const m = mount((s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={onBack} />, pro);
    await m.press(ESC, () => expect(onBack).toHaveBeenCalled());
  });
});

describe("account", () => {
  it("says the plan when signed in, and signs out", async () => {
    const signOut = vi.fn(async () => undefined);
    const refreshAccount = vi.fn(async () => undefined);
    const m = mount(
      (s) => <AccountScreen store={s} deps={fakeDeps({ signOut })} onBack={() => undefined} />,
      { account: { signedIn: true, plan: "pro", trialDaysLeft: 1 } },
      { refreshAccount },
    );
    expect(m.frame()).toContain("You're signed in.");
    expect(m.frame()).toContain("Plan: Pro, 1 day of trial left");
    expect(m.frame()).toContain("[ Open account page ]");
    m.r.stdin.write(RIGHT);
    await vi.waitFor(() => expect(m.frame()).toContain("[ Sign out ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(signOut).toHaveBeenCalled());
    await vi.waitFor(() => expect(refreshAccount).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("You're signed out."));
  });

  it("opens the account page", async () => {
    const openAccountPage = vi.fn(async () => undefined);
    const m = mount(
      (s) => <AccountScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      { account: { signedIn: true, plan: "free" } },
      { openAccountPage },
    );
    expect(m.frame()).toContain("Plan: Free");
    await m.press("\r", () => expect(openAccountPage).toHaveBeenCalled());
  });

  it("offers to sign in when signed out, and uses the login flow", async () => {
    const signIn = vi.fn((onCode: (c: { url: string; code: string }) => void) => {
      onCode({ url: "https://example.test", code: "QRST-5678" });
      return new Promise<void>(() => undefined);
    });
    const m = mount(
      (s) => <AccountScreen store={s} deps={fakeDeps({ signIn })} onBack={() => undefined} />,
      {
        account: { signedIn: false },
      },
    );
    expect(m.frame()).toContain("You're not signed in.");
    await m.press("\r", () => expect(m.frame()).toContain("QRST-5678"));
    // Esc stops and comes back.
    await m.press(ESC, () => expect(m.frame()).toContain("You're not signed in."));
  });

  it("goes back on Back and on esc", async () => {
    const onBack = vi.fn();
    const m = mount((s) => <AccountScreen store={s} deps={fakeDeps()} onBack={onBack} />, {
      account: { signedIn: false },
    });
    await m.press(ESC, () => expect(onBack).toHaveBeenCalled());
  });

  it("words the plan", () => {
    expect(planText({ signedIn: true, plan: "pro" })).toBe("Pro");
    expect(planText({ signedIn: true, plan: "pro", trialDaysLeft: 12 })).toBe(
      "Pro, 12 days of trial left",
    );
    expect(planText({ signedIn: true })).toBe("Free");
  });
});
