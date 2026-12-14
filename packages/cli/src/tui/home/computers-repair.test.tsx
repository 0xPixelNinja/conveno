import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit } from "../kit/harness.js";
import { DialogProvider } from "../kit/index.js";
import { LINK_TEXT, type LinkView } from "../pair.js";
import { flush, pressUntil } from "../test-helpers.js";
import { ComputersScreen, listCode, matchListCode, nameProblem } from "./computers.js";
import type { HomeDeps } from "./deps.js";
import { fakeStore } from "./fixtures.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const HEAD = `${"1a2b3c4d5e6f7a8b"}${"0".repeat(48)}`;
const deps: HomeDeps = {
  signIn: async () => undefined,
  signOut: async () => undefined,
  stopService: async () => undefined,
  startService: async () => undefined,
  restartService: async () => undefined,
  loginStart: async () => true,
  removeSetup: async () => undefined,
};
const device = (name: string, self = false) => ({
  deviceId: `id-${name}`,
  name,
  fingerprint: "ab:cd",
  self,
  online: true,
  sessions: 1,
});
const relay = {
  state: "connected",
  device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
  peers: [],
} as never;
const base: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "pro" },
  relay,
  devices: { devices: [device("desk", true), device("laptop")] } as never,
};
const conflicted: Partial<AppState> = {
  ...base,
  devices: {
    devices: [device("desk", true), device("laptop")],
    conflict: { kind: "not_prefix", detail: "x", relay: { head: HEAD, length: 3 } },
  } as never,
};

function mount(state: Partial<AppState>, actions: Partial<AppActions> = {}) {
  const store = fakeStore(state, actions);
  const r = render(
    <Kit>
      <DialogProvider>
        <ComputersScreen store={store} deps={deps} onBack={() => undefined} />
      </DialogProvider>
    </Kit>,
  );
  const frame = (): string => (r.lastFrame() ?? "").replace(/\s+/g, " ");
  return { r, frame, press: (k: string, c: () => void) => pressUntil(r.stdin, k, c) };
}

async function type(m: ReturnType<typeof mount>, text: string): Promise<void> {
  await flush();
  for (const ch of text) {
    m.r.stdin.write(ch);
    await flush(2);
  }
}

async function erase(m: ReturnType<typeof mount>, n: number): Promise<void> {
  await flush();
  for (let i = 0; i < n; i++) {
    m.r.stdin.write("\x7f");
    await flush(2);
  }
}

describe("rename a computer", () => {
  it("renames this computer", async () => {
    const renameDevice = vi.fn(async (n: string) => n);
    const m = mount(base, { renameDevice });
    expect(m.frame()).toContain("r rename");
    await m.press("r", () => expect(m.frame()).toContain("Rename this computer"));
    expect(m.frame()).toContain("desk");
    await erase(m, 4);
    await type(m, "study");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(renameDevice).toHaveBeenCalledWith("study"));
    await vi.waitFor(() => expect(m.frame()).toContain("This computer is now"));
  });

  it("explains a wrong name and keeps the box open", async () => {
    const renameDevice = vi.fn(async (n: string) => n);
    const m = mount(base, { renameDevice });
    await m.press("r", () => expect(m.frame()).toContain("Rename this computer"));
    await flush();
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("That is already its name."));
    expect(renameDevice).not.toHaveBeenCalled();
    expect(m.frame()).toContain("Rename this computer");
  });

  it("shows the daemon's reason when it refuses", async () => {
    const m = mount(base, {
      renameDevice: async () => {
        throw new Error("The background service stopped.");
      },
    });
    await m.press("r", () => expect(m.frame()).toContain("Rename this computer"));
    await type(m, "x");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("The background service stopped."));
  });

  it("cancels on esc without renaming", async () => {
    const renameDevice = vi.fn(async (n: string) => n);
    const m = mount(base, { renameDevice });
    await m.press("r", () => expect(m.frame()).toContain("Rename this computer"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Rename this computer"));
    expect(renameDevice).not.toHaveBeenCalled();
  });

  it("says another computer renames itself", async () => {
    const renameDevice = vi.fn(async (n: string) => n);
    const m = mount(base, { renameDevice });
    m.r.stdin.write(DOWN);
    await flush();
    await m.press("r", () => expect(m.frame()).toContain("laptop renames itself"));
    expect(m.frame()).not.toContain("Rename this computer");
  });

  it("checks names", () => {
    expect(nameProblem("  ", "desk")).toMatch(/Type a name/);
    expect(nameProblem("a".repeat(65), "desk")).toMatch(/64/);
    expect(nameProblem("a\u0007b", "desk")).toMatch(/letters/);
    expect(nameProblem("desk", "desk")).toMatch(/already/);
    expect(nameProblem("study", "desk")).toBeUndefined();
  });
});

describe("fix a list that does not match", () => {
  it("shows no fix key without a conflict, and no command text with one", () => {
    expect(mount(base).frame()).not.toContain("f fix");
    const f = mount(conflicted).frame();
    expect(f).toContain("Press f to fix it.");
    expect(f).toContain("f fix");
    expect(f).not.toContain("conveno devices");
  });

  it("explains and offers both choices", async () => {
    const m = mount(conflicted);
    await m.press("f", () => expect(m.frame()).toContain("lists don't match."));
    expect(m.frame()).toContain("stays paused");
    await m.press("\r", () => expect(m.frame()).toContain("Use the other list"));
    expect(m.frame()).toContain("Start over on this computer");
  });

  it("uses the other list after the code is typed", async () => {
    const acceptDeviceList = vi.fn(async () => ({ member: true }));
    const m = mount(conflicted, { acceptDeviceList });
    await m.press("f", () => expect(m.frame()).toContain("See the choices"));
    await m.press("\r", () => expect(m.frame()).toContain("Use the other list"));
    await m.press("\r", () => expect(m.frame()).toContain("Use that list"));
    await type(m, "1a2b 3c4d 5e6f 7a9c");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("That is not the"));
    expect(acceptDeviceList).not.toHaveBeenCalled();
    await erase(m, 4);
    await type(m, "7a8b");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(acceptDeviceList).toHaveBeenCalledWith(HEAD));
    await vi.waitFor(() => expect(m.frame()).toContain("Your lists match again."));
  });

  it("tells a computer that is not in the list to join again", async () => {
    const m = mount(conflicted, { acceptDeviceList: async () => ({ member: false }) });
    await m.press("f", () => expect(m.frame()).toContain("See the choices"));
    await m.press("\r", () => expect(m.frame()).toContain("Use the other list"));
    await m.press("\r", () => expect(m.frame()).toContain("Use that list"));
    await type(m, "1a2b3c4d5e6f7a8b");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("isn't in that list"));
  });

  it("starts over only after a confirm that defaults to keeping", async () => {
    const resetDeviceList = vi.fn(async () => ({ newIdentity: false }));
    const m = mount(conflicted, { resetDeviceList });
    await m.press("f", () => expect(m.frame()).toContain("See the choices"));
    await m.press("\r", () => expect(m.frame()).toContain("Use the other list"));
    m.r.stdin.write(DOWN);
    await flush();
    await m.press("\r", () => expect(m.frame()).toContain("Forget this computer's list?"));
    expect(m.frame()).toContain("[ Keep it (n) ]");
    await m.press(ESC, () => expect(m.frame()).not.toContain("Forget this computer's list?"));
    expect(resetDeviceList).not.toHaveBeenCalled();
    // Again, and say yes.
    await m.press("f", () => expect(m.frame()).toContain("See the choices"));
    await m.press("\r", () => expect(m.frame()).toContain("Use the other list"));
    m.r.stdin.write(DOWN);
    await flush();
    await m.press("\r", () => expect(m.frame()).toContain("Forget this computer's list?"));
    await m.press(RIGHT, () => expect(m.frame()).toContain("[ Forget it (y) ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(resetDeviceList).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Choose Link this"));
  });

  it("does nothing on Not now", async () => {
    const acceptDeviceList = vi.fn(async () => ({ member: true }));
    const resetDeviceList = vi.fn(async () => ({ newIdentity: false }));
    const m = mount(conflicted, { acceptDeviceList, resetDeviceList });
    await m.press("f", () => expect(m.frame()).toContain("See the choices"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("See the choices"));
    expect(acceptDeviceList).not.toHaveBeenCalled();
    expect(resetDeviceList).not.toHaveBeenCalled();
  });

  it("matches list codes", () => {
    expect(listCode(HEAD)).toBe("1a2b 3c4d 5e6f 7a8b");
    expect(matchListCode("1A2B 3C4D 5E6F 7A8B", HEAD)).toEqual({ head: HEAD });
    expect(matchListCode("1a2b", HEAD)).toHaveProperty("error");
    expect(matchListCode("zz", HEAD)).toHaveProperty("error");
    expect(matchListCode("1a2b3c4d5e6f7a8c", HEAD)).toHaveProperty("error");
    expect(matchListCode("1a2b3c4d5e6f7a8b", undefined)).toHaveProperty("error");
    expect(matchListCode(HEAD, undefined)).toEqual({ head: HEAD });
  });

  it("shows this computer's list code on i", async () => {
    const m = mount({
      ...base,
      devices: { ...(base.devices as object), list: { head: HEAD, length: 2 } } as never,
    });
    await m.press("i", () => expect(m.frame()).toContain("1a2b 3c4d 5e6f 7a8b"));
  });
});

describe("linking, from the QA run", () => {
  const removedState: Partial<AppState> = {
    ...base,
    relay: { ...(relay as object), state: "revoked" } as never,
  };
  const linkedState: Partial<AppState> = {
    ...base,
    devices: {
      devices: [
        { ...device("desk", true), addedAt: "2026-12-01T00:00:00.000Z" },
        { ...device("laptop"), addedAt: "2026-12-01T00:00:00.000Z" },
      ],
    } as never,
  };

  it("a removed computer says so, and l points at starting over", async () => {
    const startLink = vi.fn(async () => undefined);
    const m = mount(removedState, { startLink });
    expect(m.frame()).toContain("This computer was removed");
    expect(m.frame()).toContain("[ Start over on this computer ]");
    expect(m.frame()).toContain("f start over");
    // The stale list is not shown as if both were just offline.
    expect(m.frame()).not.toContain("laptop");
    await m.press("l", () => expect(m.frame()).toContain("Press f to start over"));
    expect(m.frame()).not.toContain("Sign in first");
    expect(startLink).not.toHaveBeenCalled();
  });

  it("starts over as a new computer from the button, after a question", async () => {
    const resetDeviceList = vi.fn(async () => ({ newIdentity: true }));
    const m = mount(removedState, { resetDeviceList });
    await m.press("\r", () => expect(m.frame()).toContain("Start over on this computer?"));
    await m.press(RIGHT, () => expect(m.frame()).toContain("[ Start over (y) ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(resetDeviceList).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("This is a new"));
  });

  it("in a list conflict, l and a point at the fix here, before anything else", async () => {
    const startLink = vi.fn(async () => undefined);
    const m = mount(conflicted, { startLink });
    await m.press("l", () => expect(m.frame()).toContain("Fix the lists first"));
    const member = mount(
      {
        ...conflicted,
        devices: {
          devices: [
            { ...device("desk", true), addedAt: "2026-12-01T00:00:00.000Z" },
            { ...device("laptop"), addedAt: "2026-12-01T00:00:00.000Z" },
          ],
          conflict: { kind: "not_prefix", detail: "x", relay: { head: HEAD, length: 3 } },
        } as never,
      },
      { startLink },
    );
    await member.press("a", () => expect(member.frame()).toContain("Fix the lists first"));
    expect(m.frame()).not.toContain("already linked");
    expect(m.frame()).not.toContain("Open Other computers");
    expect(startLink).not.toHaveBeenCalled();
  });

  it("does not offer a list that was cleared", async () => {
    const cleared: Partial<AppState> = {
      ...base,
      devices: {
        devices: [device("desk", true)],
        conflict: { kind: "not_prefix", detail: "x" },
      } as never,
    };
    const m = mount(cleared);
    await m.press("f", () => expect(m.frame()).toContain("See the choices"));
    await m.press("\r", () => expect(m.frame()).toContain("Use the other list"));
    await m.press("\r", () => expect(m.frame()).toContain("That list was cleared."));
  });

  it("a linked computer renames itself", async () => {
    const renameDevice = vi.fn(async (n: string) => n);
    const m = mount(linkedState, { renameDevice });
    await m.press("r", () => expect(m.frame()).toContain("Rename this computer"));
    await type(m, "x");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(renameDevice).toHaveBeenCalled());
  });

  it("shows the web code beside the web line", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({
        status: { linkId: "l1", state: "waiting", online: 1, web: true, webCode: "123 456" },
        sawNumber: false,
      });
    });
    const m = mount(base, { startLink });
    await m.press("l", () => expect(m.frame()).toContain("Check it shows 123 456."));
  });

  it("says choose on the number screen's key bar", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({
        status: {
          linkId: "l1",
          state: "confirm",
          sas: "4821 0937",
          peer: { deviceId: "x" as never, name: "laptop" },
        },
        sawNumber: true,
      });
    });
    const m = mount(base, { startLink });
    await m.press("l", () => expect(m.frame()).toContain("4821 0937"));
    expect(m.frame()).toContain("enter choose");
  });

  it("shows the daemon's hint while waiting, such as the relay being out of reach", async () => {
    const notice = "Can't reach the internet right now. Still trying.";
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({ status: { linkId: "l1", state: "waiting", notice }, sawNumber: false });
    });
    const m = mount(base, { startLink });
    await m.press("l", () => expect(m.frame()).toContain(notice));
    expect(m.frame()).not.toContain(LINK_TEXT.waiting);
  });

  it("does not claim nothing got linked when stopping is refused", async () => {
    const startLink = vi.fn(async (onView: (v: LinkView) => void) => {
      onView({ status: { linkId: "l1", state: "waiting_peer" }, sawNumber: true });
    });
    const answerLink = vi.fn(async (): Promise<void> => {
      throw new Error("Linking is almost done, so it can't be stopped now.");
    });
    const m = mount(base, { startLink, answerLink });
    await m.press("l", () => expect(m.frame()).toContain("to say yes"));
    await m.press(ESC, () => expect(m.frame()).toContain("almost done"));
    expect(m.frame()).not.toContain(LINK_TEXT.stopped);
  });
});
