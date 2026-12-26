import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, UpdateOutcome } from "../contract.js";
import { Kit, renderAt } from "../kit/harness.js";
import { cellWidth, DialogProvider } from "../kit/index.js";
import { flush, pressUntil } from "../test-helpers.js";
import type { HomeDeps } from "./deps.js";
import { fakeStore, fleet } from "./fixtures.js";
import { Home } from "./Home.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";

const deps: HomeDeps = {
  signIn: async () => undefined,
  signOut: async () => undefined,
  stopService: async () => undefined,
  startService: async () => undefined,
  restartService: async () => undefined,
  loginStart: async () => true,
  removeSetup: async () => undefined,
};

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

function mount(
  opts: {
    columns?: number;
    rows?: number;
    state?: Partial<AppState>;
    actions?: Partial<AppActions>;
  } = {},
) {
  const onQuit = vi.fn();
  const store = fakeStore({ sessions: fleet(5), ...opts.state }, opts.actions);
  const r = renderAt(
    <Kit colour={false}>
      <DialogProvider>
        <Home store={store} deps={deps} onSetup={() => undefined} onQuit={onQuit} />
      </DialogProvider>
    </Kit>,
    opts.columns ?? 100,
    opts.rows ?? 30,
  );
  mounted.push(r);
  const frame = (): string => r.lastFrame() ?? "";
  const lines = (): string[] => frame().split("\n");
  return {
    r,
    store,
    onQuit,
    frame,
    lines,
    press: (k: string, c: () => void) => pressUntil(r.stdin, k, c),
  };
}

const OUT = { current: "0.2.1", latest: "0.2.2" };
const ready = (cli: string, label: string) =>
  ({ cli, label, status: "ready", chosen: true }) as never;

describe("the update notice", () => {
  it("tells you a newer Conveno is out, calmly, and the key to press", async () => {
    const m = mount({ state: { update: OUT } });
    await flush();
    expect(m.frame()).toContain("Conveno 0.2.2 is out. Press u to update.");
    expect(m.lines().at(-1)).toContain("u update");
  });

  it("shows nothing when up to date, offline or turned off (no update known)", async () => {
    const m = mount();
    await flush();
    expect(m.frame()).not.toContain("is out");
    expect(m.lines().at(-1)).not.toContain("u update");
  });

  it("a problem comes first, then the notice goes on", async () => {
    const m = mount({ state: { update: OUT, setup: { clis: [], health: [] } } });
    await flush();
    expect(m.frame()).toContain("Press u to update.");
  });

  it("says to restart once the update is installed", async () => {
    const m = mount({ state: { update: { ...OUT, installed: true } } });
    await flush();
    expect(m.frame()).toContain(
      "Conveno 0.2.2 is installed. Close Conveno and open it again to use it.",
    );
    expect(m.lines().at(-1)).not.toContain("u update");
  });
});

describe("the update action", () => {
  const run = async (out: UpdateOutcome | Error, state: Partial<AppState> = { update: OUT }) => {
    const installUpdate = vi.fn(async (_version: string, onLine?: (l: string) => void) => {
      onLine?.("added 1 package");
      if (out instanceof Error) throw out;
      return out;
    });
    const m = mount({ state, actions: { installUpdate } });
    await m.press("u", () => expect(m.frame()).toContain("Update Conveno"));
    return { m, installUpdate };
  };

  it("installs and says to open Conveno again", async () => {
    const { m, installUpdate } = await run({ kind: "done" });
    await vi.waitFor(() => expect(m.frame()).toContain("Conveno 0.2.2 is installed."));
    expect(m.frame()).toContain("open it again");
    expect(installUpdate).toHaveBeenCalledTimes(1);
    expect(installUpdate.mock.calls[0]?.[0]).toBe("0.2.2");
    await m.press("\r", () => expect(m.frame()).not.toContain("Update Conveno"));
  });

  it("says which version is still there after a failure", async () => {
    const { m } = await run({
      kind: "failed",
      reason: "0.2.2 was installed, but its background service did not start.",
      command: "",
      still: "0.2.1",
    });
    await vi.waitFor(() => expect(m.frame()).toContain("You're still on 0.2.1."));
    expect(m.frame()).not.toContain("is installed.");
    expect(m.frame()).not.toContain("run this in a terminal");
  });

  it("cannot be quit while it works, and says so; afterwards it can", async () => {
    for (const key of ["q", "\x03"]) {
      let release: (o: UpdateOutcome) => void = () => undefined;
      const installUpdate = () => new Promise<UpdateOutcome>((res) => (release = res));
      const m = mount({ state: { update: OUT }, actions: { installUpdate } });
      await m.press("u", () => expect(m.frame()).toContain("Updating Conveno to 0.2.2"));
      await m.press(key, () =>
        expect(m.frame()).toContain("Updating. This can't be stopped half way."),
      );
      expect(m.onQuit).not.toHaveBeenCalled();
      release({ kind: "done" });
      await vi.waitFor(() => expect(m.frame()).toContain("is installed."));
      await m.press("\x03", () => expect(m.onQuit).toHaveBeenCalled());
    }
  });

  it("shows progress while it works", async () => {
    let release: (o: UpdateOutcome) => void = () => undefined;
    const installUpdate = vi.fn(
      (_version: string, onLine?: (l: string) => void) =>
        new Promise<UpdateOutcome>((res) => {
          onLine?.("added 1 package");
          release = res;
        }),
    );
    const m = mount({ state: { update: OUT }, actions: { installUpdate } });
    await m.press("u", () => expect(m.frame()).toContain("Updating Conveno to 0.2.2"));
    await vi.waitFor(() => expect(m.frame()).toContain("added 1 package"));
    release({ kind: "done" });
    await vi.waitFor(() => expect(m.frame()).toContain("is installed."));
  });

  it("says what went wrong and offers to try again", async () => {
    const { m, installUpdate } = await run({
      kind: "failed",
      reason: "No internet. Check your connection and try again.",
      command: "npm install -g --prefer-online @conveno/cli@0.2.2",
    });
    await vi.waitFor(() => expect(m.frame()).toContain("Couldn't update Conveno to 0.2.2."));
    expect(m.frame()).toContain("No internet.");
    expect(m.frame()).toContain("You can also run");
    expect(m.frame()).toContain("npm install -g --prefer-online @conveno/cli@0.2.2");
    await m.press("\r", () => expect(installUpdate).toHaveBeenCalledTimes(2));
  });

  it("shows the one command when it cannot tell how it was installed", async () => {
    const { m } = await run({
      kind: "manual",
      command: "npm install -g --prefer-online @conveno/cli@0.2.2",
    });
    await vi.waitFor(() => expect(m.frame()).toContain("can't tell how it"));
    expect(m.frame()).toContain("npm install -g --prefer-online @conveno/cli@0.2.2");
  });

  it("asks npm when nothing is known, from the menu or the key", async () => {
    const checkUpdate = vi.fn(async () => ({ current: "0.2.1", latest: "0.2.1" }));
    const m = mount({ actions: { checkUpdate } });
    await m.press("u", () => expect(m.frame()).toContain("Conveno is up to date."));
    expect(m.frame()).toContain("You have 0.2.1");
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    await m.press(ESC, () => expect(m.frame()).not.toContain("up to date"));
  });

  it("says so when npm cannot be reached", async () => {
    const checkUpdate = vi.fn(async () => ({ current: "0.2.1" }));
    const m = mount({ actions: { checkUpdate } });
    await m.press("u", () => expect(m.frame()).toContain("Couldn't check for updates."));
  });

  it("is in the menu whether or not a newer one is known", async () => {
    const none = mount();
    await none.press("/", () => expect(none.frame()).toContain("What would you like"));
    await flush();
    for (const ch of "update") none.r.stdin.write(ch);
    await vi.waitFor(() => expect(none.frame()).toContain("Update Conveno"));
    const m = mount({ state: { update: OUT } });
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await flush();
    expect(m.frame()).toContain("Update Conveno");
    for (const ch of "update") m.r.stdin.write(ch);
    await vi.waitFor(() => expect(m.frame()).toContain("Update Conveno"));
  });
});

describe("the key bar", () => {
  it("fits n (start a helper) at 80 columns", async () => {
    const m = mount({ columns: 80, rows: 24 });
    await flush();
    const bar = m.lines().at(-1) ?? "";
    expect(bar).toContain("n new helper");
    expect(bar).toContain("enter message");
    expect(bar).toContain("? keys");
    expect(bar).toContain("/ menu");
    // A column of padding, then up to 78 of keys.
    expect(cellWidth(bar.trimEnd())).toBeLessThanOrEqual(79);
  });

  it("keeps the most useful keys at 60 columns", async () => {
    const m = mount({ columns: 60, rows: 24 });
    await flush();
    const bar = m.lines().at(-1) ?? "";
    expect(bar).toContain("enter message");
    expect(bar).toContain("n new helper");
    expect(bar).toContain("? keys");
    expect(cellWidth(bar.trimEnd())).toBeLessThanOrEqual(58);
  });

  it("keeps u and n together when an update is waiting", async () => {
    const m = mount({ columns: 80, rows: 24, state: { update: OUT } });
    await flush();
    const bar = m.lines().at(-1) ?? "";
    expect(bar).toContain("u update");
    expect(bar).toContain("n new helper");
  });

  it("the list of keys still has everything", async () => {
    const m = mount({ columns: 60, rows: 30 });
    await m.press("?", () => expect(m.frame()).toContain("All the keys"));
    for (const t of ["start a new helper", "stop a helper", "update Conveno"]) {
      expect(m.frame()).toContain(t);
    }
  });
});

describe("start a helper: where", () => {
  const setup: Partial<AppState> = {
    setup: { clis: [ready("claude", "Claude Code"), ready("codex", "Codex")], health: [] },
  };
  const spawn = vi.fn(async () => ({ name: "claude-2" }));

  it("offers Where when a window can open, and starts in a window", async () => {
    spawn.mockClear();
    const m = mount({
      state: setup,
      actions: { canOpenWindow: () => true, spawn },
    });
    await m.press("n", () => expect(m.frame()).toContain("Which tool should do"));
    await m.press("\r", () => expect(m.frame()).toContain("What should Claude Code do?"));
    await flush();
    for (const ch of "run tests") {
      m.r.stdin.write(ch);
      await flush(2);
    }
    await m.press("\r", () => expect(m.frame()).toContain("Where"));
    expect(m.frame()).toContain("in the background");
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Where/));
    await m.press("\r", () => expect(m.frame()).toContain("Where should it run?"));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› In a new window/));
    await m.press("\r", () => expect(m.frame()).toContain("in a new window"));
    // A window has no access setting: it is the tool's own.
    expect(m.frame()).not.toContain("What it may do");
    await m.press(DOWN.replace("B", "A"), () => expect(m.frame()).toMatch(/› Start Claude Code/));
    await m.press("\r", () => expect(spawn).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledWith({
      cli: "claude",
      cwd: "",
      window: true,
      prompt: "run tests",
    });
  });

  it("has no Where when no terminal can open", async () => {
    const m = mount({ state: setup, actions: { canOpenWindow: () => false, spawn } });
    await m.press("n", () => expect(m.frame()).toContain("Which tool should do"));
    await m.press("\r", () => expect(m.frame()).toContain("do?"));
    await flush();
    for (const ch of "go") {
      m.r.stdin.write(ch);
      await flush(2);
    }
    await m.press("\r", () => expect(m.frame()).toContain("What it may do"));
    expect(m.frame()).not.toContain("Where");
  });
});
