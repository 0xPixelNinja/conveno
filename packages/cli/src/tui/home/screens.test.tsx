import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { ConvenoError } from "@conveno/core";
import { RpcErrorCode } from "@conveno/protocol";
import { Box, Text } from "ink";
import { render } from "ink-testing-library";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit, renderAt } from "../kit/harness.js";
import { cellWidth, DialogProvider, useDialog } from "../kit/index.js";
import { type MouseEvent, MouseHub } from "../mouse.js";
import { LINK_TEXT, type LinkView } from "../pair.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { MouseProvider } from "../ui.js";
import { WorkerAccessScreen } from "./access.js";
import { AccountScreen, planText } from "./account.js";
import { ComputersScreen, machinesOf, needsSignIn } from "./computers.js";
import type { HomeDeps } from "./deps.js";
import { FixScreen } from "./fix.js";
import { fakeRequest, fakeStore } from "./fixtures.js";
import { WorkerModelsScreen } from "./models.js";
import { SignIn } from "./signin.js";
import { UninstallScreen } from "./uninstall.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const LEFT = "\x1b[D";

function fakeDeps(over: Partial<HomeDeps> = {}): HomeDeps {
  return {
    signIn: async () => undefined,
    signOut: async () => undefined,
    stopService: async () => undefined,
    startService: async () => undefined,
    restartService: async () => undefined,
    loginStart: async () => true,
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

const ADDED = "2026-12-01T10:00:00.000Z";

const pro: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 12 },
  relay: {
    state: "connected",
    device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
    peers: [],
  } as never,
  devices: {
    devices: [device("desk", { self: true, addedAt: ADDED }), device("laptop", { addedAt: ADDED })],
  } as never,
};

/** This computer, signed in, not in the list yet: the new one. */
const notLinked: Partial<AppState> = {
  ...pro,
  account: { signedIn: true, checked: true, plan: "free" },
  relay: { ...(pro.relay as object), state: "unpaired" } as never,
  devices: { devices: [device("desk", { self: true })] } as never,
};

function mount(
  node: (s: ReturnType<typeof fakeStore>) => React.ReactElement,
  state: Partial<AppState>,
  actions: Partial<AppActions> = {},
) {
  const store = fakeStore(state, actions);
  // A provider, as home has, for the questions the screens ask in dialogs of their own.
  const r = render(
    <Kit>
      <DialogProvider>{node(store)}</DialogProvider>
    </Kit>,
  );
  const frame = (): string => r.lastFrame() ?? "";
  return { r, store, frame, press: (k: string, c: () => void) => pressUntil(r.stdin, k, c) };
}

describe("other computers", () => {
  it("lists this computer first, then yours, with their state", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
    );
    const f = m.frame();
    expect(f).toContain("Your computers");
    expect(f).toContain("Signed in · Pro, 12 days of trial left");
    expect(f.indexOf("desk (this one)")).toBeLessThan(f.indexOf("laptop"));
    expect(f).toContain("online · 2 sessions");
  });

  it("says this computer is not linked yet when it is the only one, and keeps offline for others", () => {
    const alone = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      { ...pro, devices: { devices: [device("desk", { self: true, online: false })] } as never },
    );
    expect(alone.frame()).toContain("not linked yet");
    expect(alone.frame()).not.toContain("offline");
    expect(alone.frame()).not.toContain("list code");
    const two = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        ...pro,
        devices: {
          devices: [device("desk", { self: true }), device("laptop", { online: false })],
        } as never,
      },
    );
    expect(two.frame()).toContain("offline");
    expect(two.frame()).not.toContain("not linked yet");
  });

  it("marks a computer whose person signed out, quietly, instead of offline", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        ...pro,
        devices: {
          devices: [
            device("desk", { self: true }),
            device("laptop", { online: false, signedOut: true, sessions: 0 }),
          ],
        } as never,
      },
    );
    expect(m.frame()).toContain("signed out");
    expect(m.frame()).not.toContain("offline");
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

  it("asks to sign in when signed out, with a Sign in button", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        account: { signedIn: false, checked: true },
      },
    );
    const f = m.frame().replace(/\s+/g, " ");
    expect(f).toContain("Link your other computers. Free links 2, Pro links up to 64.");
    expect(f).toContain("We only see names");
    expect(f).toContain("[ Sign in ]");
    expect(f).not.toContain("this one");
  });

  it("shows the list to a signed-in free account, which links 2 computers", () => {
    const state = {
      ...pro,
      account: { signedIn: true, checked: true, plan: "free" },
      relay: { ...(pro.relay as object), state: "unpaired" } as never,
    };
    expect(needsSignIn(fakeStore(state).getState())).toBe(false);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      state,
    );
    const f = m.frame().replace(/\s+/g, " ");
    expect(f).toContain("Signed in · Free, links 2 computers");
    expect(f).toContain("Your computers");
    expect(f).toContain("Add a computer");
    expect(f).not.toContain("Start 14-day trial");
  });

  it("turns a computer away with the plan's limit and offers the trial", async () => {
    const startTrial = vi.fn(async () => undefined);
    const startLink = vi.fn(async () => {
      throw new ConvenoError(RpcErrorCode.Conflict, "limit", "device_limit");
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startTrial, startLink, refreshAccount: vi.fn(async () => undefined) },
    );
    expect(m.frame()).not.toContain("Start 14-day trial");
    await m.press("l", () => expect(startLink).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame().replace(/\s+/g, " ")).toContain(LINK_TEXT.limit));
    expect(m.frame()).toContain("Start 14-day trial");
  });

  it("offers Subscribe, not a second trial, once a Pro plan has ended", async () => {
    const startLink = vi.fn(async () => {
      throw new ConvenoError(RpcErrorCode.Conflict, "limit", "device_limit");
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        ...notLinked,
        account: { signedIn: true, checked: true, plan: "free", status: "canceled" },
      },
      { startLink, refreshAccount: vi.fn(async () => undefined) },
    );
    await m.press("l", () => expect(startLink).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Subscribe"));
    expect(m.frame()).not.toContain("14-day");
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
        account: { signedIn: false, checked: true },
      },
      { refreshAccount },
    );
    await m.press("\r", () => expect(m.frame()).toContain("ABCD-1234"));
    expect(m.frame()).toContain("Approve in your browser");
    finish();
    await vi.waitFor(() => expect(refreshAccount).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Link your other computers"));
  });

  it("says why signing in failed and tries again on enter", async () => {
    const signIn = vi
      .fn<HomeDeps["signIn"]>()
      .mockRejectedValueOnce(new Error("Can't reach Conveno. Check your internet."))
      .mockImplementation((onCode) => {
        onCode({ url: "https://example.test", code: "WXYZ-0000" });
        return new Promise(() => undefined);
      });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps({ signIn })} onBack={() => undefined} />,
      {
        account: { signedIn: false, checked: true },
      },
    );
    await m.press("\r", () => expect(m.frame()).toContain("Can't reach Conveno. Check"));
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
    // A yes/no dialog over the screen, Keep the default.
    expect(m.frame()).toContain("╭─ Remove a computer");
    expect(m.frame()).toContain("[ Keep it (n) ]");
    // Esc closes only the question; the screen stays.
    await m.press(ESC, () => expect(m.frame()).not.toContain("Remove laptop?"));
    expect(m.frame()).toContain("Your computers");
    expect(revokeDevice).not.toHaveBeenCalled();
    await m.press("x", () => expect(m.frame()).toContain("Remove laptop?"));
    await m.press(RIGHT, () => expect(m.frame()).toContain("[ Remove it (y) ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(revokeDevice).toHaveBeenCalledWith("id-laptop"));
    await vi.waitFor(() => expect(m.frame()).toContain("Removed laptop."));
    expect(m.frame()).not.toContain("Remove laptop?");
  });

  it("Add a computer opens the hint and starts nothing", async () => {
    const startLink = vi.fn(async () => undefined);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
      { startLink },
    );
    await m.press("a", () => expect(m.frame()).toContain("╭─ Add a computer"));
    expect(m.frame()).toContain("Install Conveno on the new computer");
    await m.press("\r", () => expect(m.frame()).not.toContain("╭─ Add a computer"));
    expect(startLink).not.toHaveBeenCalled();
  });

  it("a linked computer has no join key, no code prompt and no roles", async () => {
    const startLink = vi.fn(async () => undefined);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      pro,
      { startLink },
    );
    m.r.stdin.write("j");
    await flush();
    expect(m.frame()).not.toContain("Join with a code");
    expect(m.frame()).not.toContain("type this code");
    expect(startLink).not.toHaveBeenCalled();
  });

  it("shows Link this computer to a computer that is not in the list, not Add a computer", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
    );
    expect(m.frame()).toContain("[ Link this computer ]");
    expect(m.frame()).not.toContain("Add a computer");
    expect(m.frame()).not.toContain("Web approval");
    expect(m.frame()).toContain("not linked yet");
  });

  it("asks the linked computers from the Link button, and esc cancels", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({ status: { linkId: "l1", state: "waiting", online: 2 }, sawNumber: false });
    });
    const answerLink = vi.fn(async () => undefined);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startLink, answerLink },
    );
    await m.press("\r", () => expect(startLink).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain(LINK_TEXT.waiting));
    await m.press(ESC, () => expect(answerLink).toHaveBeenCalledWith(false));
  });

  it("says when none of the other computers is on, and that the passkey also works", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({
        status: { linkId: "l1", state: "waiting", online: 0, web: true },
        sawNumber: false,
      });
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startLink },
    );
    await m.press("l", () => expect(m.frame().replace(/\s+/g, " ")).toContain(LINK_TEXT.none));
    expect(m.frame().replace(/\s+/g, " ")).toContain(LINK_TEXT.web);
  });

  it("points to Reset all computers when none is on and the web cannot approve", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({ status: { linkId: "l1", state: "waiting", online: 0 }, sawNumber: false });
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startLink },
    );
    await m.press("l", () => expect(m.frame().replace(/\s+/g, " ")).toContain(LINK_TEXT.none));
    expect(m.frame().replace(/\s+/g, " ")).toContain(LINK_TEXT.reachNone);
  });

  it("shows the number, answers No by default, and Yes only after moving to it", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({
        status: {
          linkId: "l1",
          state: "confirm",
          sas: "4821 0937",
          peer: { deviceId: "id-laptop" as never, name: "Office laptop" },
        },
        sawNumber: true,
      });
    });
    const answerLink = vi.fn(async () => undefined);
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startLink, answerLink },
    );
    await m.press("l", () => expect(m.frame()).toContain("4821 0937"));
    expect(m.frame()).toContain("Office laptop");
    expect(m.frame()).toContain("[ No ]");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(answerLink).toHaveBeenLastCalledWith(false));
    await m.press(LEFT, () => expect(m.frame()).toContain("[ Yes, same number ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(answerLink).toHaveBeenLastCalledWith(true));
  });

  it("says who it is linked to when it is done, and goes back to the list on enter", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({
        status: {
          linkId: "l1",
          state: "done",
          peer: { deviceId: "id-laptop" as never, name: "Office laptop" },
        },
        sawNumber: true,
      });
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startLink },
    );
    await m.press("l", () => expect(m.frame()).toContain("Office laptop"));
    expect(m.frame()).toContain("Linked");
    await m.press("\r", () => expect(m.frame()).toContain("Your computers"));
  });

  it("says how it ended and tries again from the first button", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({
        status: { linkId: "l1", state: "failed", reason: "declined" },
        sawNumber: false,
      });
    });
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      notLinked,
      { startLink },
    );
    await m.press("l", () => expect(m.frame()).toContain("said no"));
    m.r.stdin.write(LEFT);
    await flush();
    await m.press("\r", () => expect(startLink).toHaveBeenCalledTimes(2));
  });

  it("lists a request as a row, and c opens its dialog", async () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      { ...pro, requests: [fakeRequest("r1")] },
    );
    expect(m.frame()).toContain("Dev-PC wants to link");
    m.r.stdin.write(DOWN);
    await flush();
    m.r.stdin.write(DOWN);
    await flush();
    await m.press("c", () => expect(m.frame()).toContain("╭─ New computer"));
    expect(m.frame()).toContain("Dev-PC (Windows) wants to link");
  });

  describe("web approval", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("asks first, opens the setup, then adds the passkey that came back", async () => {
      let step: "waiting" | "confirm" = "waiting";
      const webApproval = vi.fn(async (action: string) => {
        if (action === "start") {
          return { state: "waiting" as const, url: "https://x.test/setup", approvers: [] };
        }
        if (action === "status") return { state: step, ticket: "t1", approvers: [] };
        return { state: "on" as const, approvers: [] };
      });
      const m = mount(
        (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
        pro,
        { webApproval },
      );
      await m.press("w", () => expect(m.frame()).toContain("less secure"));
      expect(webApproval).not.toHaveBeenCalled();
      await m.press("y", () => expect(webApproval).toHaveBeenCalledWith("start"));
      await vi.waitFor(() => expect(m.frame()).toContain("https://x.test/setup"));
      step = "confirm";
      await vi.advanceTimersByTimeAsync(1100);
      await vi.waitFor(() => expect(m.frame()).toContain("Add this passkey?"));
      m.r.stdin.write(LEFT);
      await flush();
      m.r.stdin.write("\r");
      await vi.waitFor(() => expect(webApproval).toHaveBeenCalledWith("add", "t1"));
      await vi.waitFor(() => expect(m.frame()).toContain("Web approval is on."));
    });
  });

  it("web approval that is on shows it, and turning it off removes each passkey", async () => {
    const webApproval = vi.fn(async () => ({ state: "off" as const, approvers: [] }));
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        ...pro,
        devices: {
          ...(pro.devices as object),
          approvers: [{ approverId: "p1", name: "Passkey", addedAt: ADDED, addedBy: "id-desk" }],
        } as never,
      },
      { webApproval },
    );
    expect(m.frame()).toContain("Web approval: on");
    await m.press("w", () => expect(m.frame()).toContain("Turn it off"));
    await m.press("y", () => expect(webApproval).toHaveBeenCalledWith("remove", "p1"));
  });

  it("says plainly when Conveno needs an update or the lists do not match", () => {
    const m = mount(
      (s) => <ComputersScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      {
        ...pro,
        relay: {
          ...(pro.relay as object),
          state: "upgrade_required",
          detail: "min 9.9.9",
        } as never,
        devices: { devices: [device("desk", { self: true })], conflict: {} } as never,
      },
    );
    const f = m.frame().replace(/\s+/g, " ");
    expect(f).toContain("Update Conveno to keep");
    expect(f).not.toContain("min 9.9.9");
    expect(f).toContain("Your computers' lists don't");
    expect(f).not.toMatch(/\bwords\b/);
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
      { account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 1 } },
      { refreshAccount },
    );
    expect(m.frame()).toContain("You're signed in.");
    expect(m.frame()).toContain("Plan: Pro, 1 day of trial left");
    expect(m.frame()).toContain("[ Open account page ]");
    await m.press(RIGHT, () => expect(m.frame()).toContain("[ Sign out ]"));
    m.r.stdin.write("\r");
    // Asked first, Stay the default: enter changes nothing.
    await vi.waitFor(() => expect(m.frame()).toContain("Sign out of Conveno?"));
    expect(m.frame()).toContain("[ Stay signed in (n) ]");
    await m.press("\r", () => expect(m.frame()).not.toContain("Sign out of Conveno?"));
    expect(signOut).not.toHaveBeenCalled();
    await m.press("\r", () => expect(m.frame()).toContain("Sign out of Conveno?"));
    await m.press("y", () => expect(signOut).toHaveBeenCalled());
    await vi.waitFor(() => expect(refreshAccount).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("You're signed out."));
  });

  it("wraps its text with no space at the start of a row", async () => {
    // 66 columns: the line breaks right after "other", where Ink would start the row with a space.
    const store = fakeStore({ account: { signedIn: false, checked: true } });
    const m = inDialog(
      <AccountScreen store={store} deps={fakeDeps()} onBack={() => undefined} />,
      "Account",
      66,
      24,
    );
    await vi.waitFor(() => expect(m.frame()).toContain("to link more."));
    const row = m
      .frame()
      .split("\n")
      .find((l) => l.includes("to link more."));
    expect(row).toMatch(/│ \S/);
  });

  it("offers the trial when signed in without Pro, and reads the account again after", async () => {
    const startTrial = vi.fn(async () => undefined);
    const refreshAccount = vi.fn(async () => undefined);
    const m = mount(
      (s) => <AccountScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      { account: { signedIn: true, checked: true, plan: "free" } },
      { startTrial, refreshAccount },
    );
    expect(m.frame()).toContain("Plan: Free");
    expect(m.frame()).toContain("[ Start 14-day trial ]");
    expect(refreshAccount).toHaveBeenCalled();
    await m.press("\r", () => expect(startTrial).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Opened the trial page"));
    const before = refreshAccount.mock.calls.length;
    await m.press("r", () => expect(refreshAccount.mock.calls.length).toBeGreaterThan(before));
    m.store.set({ account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 14 } });
    await vi.waitFor(() => expect(m.frame()).toContain("Plan: Pro, 14 days of trial left"));
    expect(m.frame()).not.toContain("Start 14-day trial");
    expect(m.frame()).toContain("[ Open account page ]");
  });

  it("opens the account page on a trial or Pro", async () => {
    const openAccountPage = vi.fn(async () => undefined);
    const m = mount(
      (s) => <AccountScreen store={s} deps={fakeDeps()} onBack={() => undefined} />,
      { account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 3 } },
      { openAccountPage },
    );
    expect(m.frame()).toContain("Plan: Pro, 3 days of trial left");
    expect(m.frame()).not.toContain("Start 14-day trial");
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
        account: { signedIn: false, checked: true },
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
      account: { signedIn: false, checked: true },
    });
    await m.press(ESC, () => expect(onBack).toHaveBeenCalled());
  });

  it("shows a revoked login as signed out with a sign-in button and no trial offer", async () => {
    const m = mount((s) => <AccountScreen store={s} deps={fakeDeps()} onBack={() => {}} />, {
      account: { signedIn: false, checked: true, expired: true },
    });
    expect(m.frame()).toContain("[ Sign in ]");
    expect(m.frame()).not.toContain("trial");
    expect(m.frame()).not.toContain("You're signed in.");
  });

  it("shows the plan as unknown, with no trial offer, before the server answered", async () => {
    const m = mount((s) => <AccountScreen store={s} deps={fakeDeps()} onBack={() => {}} />, {
      account: { signedIn: true, checked: false },
    });
    expect(m.frame()).toContain("Plan unknown");
    expect(m.frame()).not.toContain("Free");
    expect(m.frame()).not.toContain("Start 14-day trial");
  });

  it("words the plan", () => {
    expect(planText({ signedIn: true, checked: true, plan: "pro" })).toBe("Pro");
    expect(planText({ signedIn: true, checked: true, plan: "pro", trialDaysLeft: 12 })).toBe(
      "Pro, 12 days of trial left",
    );
    expect(planText({ signedIn: true, checked: true, plan: "free" })).toBe("Free");
  });
});

/* ---------- inside a dialog, as the home screen opens them ---------- */

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

/** A stand-in home screen that opens `node` in a dialog the way the menu does. */
function Opener({
  node,
  title,
  columns,
  rows,
}: {
  node: ReactNode;
  title: string;
  columns: number;
  rows: number;
}) {
  const dialog = useDialog();
  // biome-ignore lint/correctness/useExhaustiveDependencies: open once, on mount
  useEffect(() => {
    dialog.push(node, { title, size: "large", dismissable: false, label: "esc back" });
  }, []);
  return (
    <Box flexDirection="column" width={columns}>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: filler rows
        <Text key={i}>{"·".repeat(columns)}</Text>
      ))}
    </Box>
  );
}

function inDialog(node: ReactNode, title: string, columns: number, rows: number, hub?: MouseHub) {
  const tree = (
    <Kit colour={false}>
      <DialogProvider>
        <Opener node={node} title={title} columns={columns} rows={rows} />
      </DialogProvider>
    </Kit>
  );
  const r = renderAt(hub ? <MouseProvider value={hub}>{tree}</MouseProvider> : tree, columns, rows);
  mounted.push(r);
  const frame = (): string => stripVTControlCharacters(r.lastFrame() ?? "");
  return { r, frame };
}

/** Where `text` is on screen. */
function find(frame: string, text: string): { x: number; y: number } {
  const ls = frame.split("\n");
  const y = ls.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen:\n${frame}`);
  return { x: (ls[y] as string).indexOf(text), y };
}

const click = (x: number, y: number): MouseEvent => ({
  kind: "press",
  button: "left",
  x,
  y,
  delta: 0,
  shift: false,
  alt: false,
  ctrl: false,
});

/** `CONVENO_RENDER_DIR=dir` keeps each screen's 100x30 render there, for review. */
function keep(name: string, frame: string): void {
  const dir = process.env.CONVENO_RENDER_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `screen-${name}.txt`), `${frame}\n`);
}

const never = <T,>(): Promise<T> => new Promise<T>(() => undefined);

const SCREENS: { name: string; title: string; ready: string; node: () => ReactNode }[] = [
  {
    name: "access",
    title: "Helper access",
    ready: "What may background helpers do?",
    node: () => (
      <WorkerAccessScreen
        actions={fakeStore().actions}
        onBack={() => undefined}
        onSaved={() => undefined}
        onFailed={() => undefined}
      />
    ),
  },
  {
    name: "models",
    title: "Helper models",
    ready: "Codex",
    node: () => (
      <WorkerModelsScreen
        actions={
          fakeStore(
            {},
            {
              getWorkerModels: async () => ({
                clis: [
                  { cli: "claude", name: "Claude Code" },
                  { cli: "codex", name: "Codex" },
                  { cli: "opencode", name: "OpenCode" },
                ],
                choices: { codex: { model: "gpt-5", effort: "high" } },
                menus: {},
              }),
            },
          ).actions
        }
        height={20}
        onBack={() => undefined}
        onSaved={() => undefined}
        onFailed={() => undefined}
      />
    ),
  },
  {
    name: "computers",
    title: "Other computers",
    ready: "laptop",
    node: () => (
      <ComputersScreen store={fakeStore(pro)} deps={fakeDeps()} onBack={() => undefined} />
    ),
  },
  {
    name: "account",
    title: "Account",
    ready: "Open account page",
    node: () => (
      <AccountScreen
        store={fakeStore({
          account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 12 },
        })}
        deps={fakeDeps()}
        onBack={() => undefined}
      />
    ),
  },
  {
    name: "signin",
    title: "Sign in",
    ready: "ABCD-1234",
    node: () => (
      <SignIn
        deps={{
          signIn: (onCode) => {
            onCode({ url: "https://conveno.example/device?code=ABCD1234", code: "ABCD-1234" });
            return never();
          },
        }}
        onSignedIn={() => undefined}
        onCancel={() => undefined}
      />
    ),
  },
  {
    name: "fix",
    title: "Fix",
    ready: "Some fixes failed.",
    node: () => (
      <FixScreen
        problems={[
          { fixId: "codex", label: "Codex" },
          { fixId: "grok", label: "Grok Build" },
        ]}
        actions={{
          applyFix: async (id: string) => {
            if (id === "grok") throw new Error("Its settings file is locked.");
          },
        }}
        onBack={() => undefined}
      />
    ),
  },
  {
    name: "uninstall",
    title: "Uninstall",
    ready: "Conveno is removed.",
    node: () => <UninstallScreen deps={fakeDeps()} onFinish={() => undefined} />,
  },
];

describe("the screens inside a dialog", () => {
  for (const s of SCREENS) {
    for (const [columns, rows] of [
      [60, 24],
      [100, 30],
    ] as const) {
      it(`${s.name} fits a dialog at ${columns} columns`, async () => {
        const m = inDialog(s.node(), s.title, columns, rows);
        await vi.waitFor(() => expect(m.frame()).toContain(s.ready));
        await flush();
        const f = m.frame();
        const lines = f.split("\n");
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const l of lines) expect(cellWidth(l)).toBeLessThanOrEqual(columns);
        // The dialog's own border and title, with the screen inside it.
        expect(f).toContain(`╭─ ${s.title} `);
        expect(f).toContain("╰");
        if (columns === 100) keep(s.name, f);
      });
    }
  }

  it("picks a row with two clicks and goes back with a click on esc", async () => {
    const hub = new MouseHub();
    const onBack = vi.fn();
    const m = inDialog(
      <WorkerAccessScreen
        actions={fakeStore().actions}
        onBack={onBack}
        onSaved={() => undefined}
        onFailed={() => undefined}
      />,
      "Helper access",
      100,
      30,
      hub,
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Read only"));
    const read = find(m.frame(), "Read only");
    await hubReady(hub, "click", read.x, read.y);
    hub.dispatch(click(read.x, read.y));
    // Busy CI runners (Windows above all) can take over a second to redraw after a click.
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Read only/), { timeout: 5000 });
    hub.dispatch(click(read.x, read.y));
    await vi.waitFor(() => expect(m.frame()).toContain("Wait for an answer"), { timeout: 5000 });
    // The dialog's top border says "esc back" too; click the key bar's, the lower one.
    const lines = m.frame().split("\n");
    const y = lines.findLastIndex((l) => l.includes("esc back"));
    const x = lines[y]?.indexOf("esc back") ?? 0;
    await hubReady(hub, "click", x, y);
    hub.dispatch(click(x, y));
    await vi.waitFor(() => expect(m.frame()).toContain("What may background helpers do?"), {
      timeout: 5000,
    });
    expect(onBack).not.toHaveBeenCalled();
  });

  it("works by keys with the mouse off", async () => {
    const hub = new MouseHub({ enabled: false });
    const setWorkerAccess = vi.fn(async () => undefined);
    const m = inDialog(
      <WorkerAccessScreen
        actions={fakeStore({}, { setWorkerAccess }).actions}
        onBack={() => undefined}
        onSaved={() => undefined}
        onFailed={() => undefined}
      />,
      "Helper access",
      100,
      30,
      hub,
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Everything"));
    const at = find(m.frame(), "Everything");
    hub.dispatch(click(at.x, at.y));
    hub.dispatch(click(at.x, at.y));
    await flush();
    expect(setWorkerAccess).not.toHaveBeenCalled();
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› Everything/));
    m.r.stdin.write("\r");
    await vi.waitFor(() =>
      expect(setWorkerAccess).toHaveBeenCalledWith({
        access: "full",
        unanswered: "deny",
        waitSec: 120,
      }),
    );
  });
});
