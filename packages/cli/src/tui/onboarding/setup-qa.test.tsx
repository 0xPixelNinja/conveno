// QA round on the setup: stopping with ctrl+c, a lead that did not install, slow tools, the
// details panel in small windows, and a step count that holds still.

import type { CliKind } from "@conveno/protocol";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCtx } from "../../test-utils.js";
import { App } from "../App.js";
import { fakeStore } from "../home/fixtures.js";
import { Kit, renderAt } from "../kit/harness.js";
import { createManualTicker } from "../kit/ticker.js";
import { flush } from "../test-helpers.js";
import { makeUiTheme } from "../ui.js";
import type { StepIo, StepResult } from "./deps.js";
import { type FakeDeps, type FakeOptions, fakeDeps, scenes, tool } from "./fakes.js";
import { Onboarding, type OnboardingResult } from "./index.js";
import { OnboardingView } from "./onboarding.js";
import { initialState, progress, reduce } from "./state.js";

const ENTER = "\r";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const PAGE_UP = "\u001b[5~";
const CTRL_C = "\u0003";

const squash = (f: string): string => f.replace(/[│|]/g, " ").replace(/\s+/g, " ");

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const u of mounted.splice(0)) u();
});

type Stop = { current: (() => Promise<string | undefined>) | undefined };

interface Run {
  deps: FakeDeps;
  stop: Stop;
  stdin: { write(s: string): void };
  frame(): string;
  press(key: string): Promise<void>;
  see(text: string): Promise<void>;
  gone(text: string): Promise<void>;
  done: OnboardingResult[];
}

function start(
  opts: FakeOptions = {},
  props: { slowMs?: number; stopWaitMs?: number } = {},
  at: "welcome" | "tools" = "tools",
  mutate: (d: FakeDeps) => void = () => {},
): Run {
  const deps = fakeDeps({
    chosen: (opts.tools ?? [tool("claude")]).filter((x) => x.installed).map((x) => x.cli),
    signedIn: true,
    ...opts,
  });
  mutate(deps);
  const done: OnboardingResult[] = [];
  const stop: Stop = { current: undefined };
  const r = render(
    <Kit motion={false} ticker={createManualTicker()}>
      <Onboarding deps={deps} start={at} onDone={(x) => done.push(x)} stopRef={stop} {...props} />
    </Kit>,
  );
  mounted.push(r.unmount);
  const frame = () => r.lastFrame() ?? "";
  return {
    deps,
    stop,
    stdin: r.stdin,
    frame,
    done,
    press: async (key) => {
      await flush();
      r.stdin.write(key);
      await flush();
    },
    see: (text) => vi.waitFor(() => expect(squash(frame())).toContain(text), { timeout: 2000 }),
    gone: (text) =>
      vi.waitFor(() => expect(squash(frame())).not.toContain(text), { timeout: 2000 }),
  };
}

/** On the tools list: Next, then the helper question with its default. */
async function toWorking(t: Run, leadStep = false): Promise<void> {
  await t.see("Which AI tools do you use?");
  await t.press(RIGHT);
  await t.press(ENTER);
  if (leadStep) {
    await t.see("Who's in charge?");
    await t.press(ENTER);
  }
  await t.see("What may background helpers do?");
  await t.press(ENTER);
  await t.see("Setting things up");
}

/** A step that waits until it is stopped, as a hanging tool does, then gives up. */
const hangs =
  (writes: string[], name: string) =>
  async (io: StepIo): Promise<StepResult> => {
    await new Promise<void>((resolve) => {
      if (io.signal?.aborted) resolve();
      io.signal?.addEventListener("abort", () => resolve());
    });
    // Like the real step: after a stop, nothing is written.
    if (!io.signal?.aborted) writes.push(name);
    return { ok: false, reason: "Stopped." };
  };

describe("ctrl+c while the tools are set up", () => {
  it("while an install runs: stops it, changes nothing, says so", async () => {
    const writes: string[] = [];
    const t = start(
      { tools: [tool("claude"), tool("codex", { installed: false })] },
      {},
      "tools",
      (d) => {
        d.install = async (cli, io) => {
          d.calls.push(`install:${cli}`);
          return hangs(writes, `install:${cli}`)(io);
        };
      },
    );
    await t.see("Which AI tools do you use?");
    await t.press(DOWN);
    await t.press(" ");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Who's in charge?");
    await t.press(ENTER);
    await t.see("Install it now?");
    await t.press(ENTER);
    await t.see("What may background helpers do?");
    await t.press(ENTER);
    await vi.waitFor(() => expect(t.deps.calls).toContain("install:codex"), { timeout: 2000 });
    const line = await t.stop.current?.();
    expect(line).toBe("Setup stopped. Claude Code was set up; the rest wasn't.");
    expect(writes).toEqual([]);
    expect(t.deps.calls.filter((c) => c.startsWith("connect:codex"))).toEqual([]);
  });

  it("while the first tool connects: nothing was changed, and nothing is written after", async () => {
    const writes: string[] = [];
    const t = start({ tools: [tool("claude")] }, {}, "tools", (d) => {
      d.connect = async (cli, _a, io) => {
        d.calls.push(`connect:${cli}`);
        return hangs(writes, `connect:${cli}`)(io);
      };
    });
    await toWorking(t);
    await vi.waitFor(() => expect(t.deps.calls).toContain("connect:claude"), { timeout: 2000 });
    const line = await t.stop.current?.();
    expect(line).toBe("Setup stopped. Nothing was changed.");
    await t.see("Stopping");
    await flush(20);
    expect(writes).toEqual([]);
    expect(t.deps.calls.filter((c) => c === "connect:claude")).toHaveLength(1);
    expect(t.deps.calls.some((c) => c.startsWith("saveChoice"))).toBe(false);
  });

  it("between two tools: the first stays set up, the second is not started", async () => {
    const writes: string[] = [];
    const t = start({ tools: [tool("claude"), tool("codex")] }, {}, "tools", (d) => {
      const first = d.connect;
      d.connect = async (cli, accept, io) => {
        if (cli === "claude") return first(cli, accept, io);
        d.calls.push(`connect:${cli}`);
        return hangs(writes, `connect:${cli}`)(io);
      };
    });
    await toWorking(t, true);
    await vi.waitFor(() => expect(t.deps.calls).toContain("connect:codex"), { timeout: 2000 });
    const line = await t.stop.current?.();
    expect(line).toBe("Setup stopped. Claude Code was set up; the rest wasn't.");
    await flush(20);
    expect(writes).toEqual([]);
    expect(t.deps.calls.filter((c) => c === "connect:codex")).toHaveLength(1);
  });

  it("a step that will not stop in time: says it may not have finished", async () => {
    const t = start({ tools: [tool("claude")] }, { stopWaitMs: 30 }, "tools", (d) => {
      d.connect = () => new Promise<StepResult>(() => {});
    });
    await toWorking(t);
    const line = await t.stop.current?.();
    expect(line).toBe(
      "Setup stopped. Nothing was changed. Claude Code may not have finished. Run conveno doctor to check.",
    );
  });

  it("the card says it is stopping and takes no more keys", async () => {
    const t = start({ tools: [tool("claude")] }, { stopWaitMs: 200 }, "tools", (d) => {
      d.connect = () => new Promise<StepResult>(() => {});
    });
    await toWorking(t);
    void t.stop.current?.();
    await t.see("Stopping. One moment.");
    expect(squash(t.frame())).not.toContain("Details");
  });

  it("nothing to stop on the other screens: it just leaves", async () => {
    const t = start({ tools: [tool("claude")] });
    await t.see("Which AI tools do you use?");
    expect(await t.stop.current?.()).toBeUndefined();
    await toWorking(t);
    await t.see("enter continue");
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(await t.stop.current?.()).toBeUndefined();
  });

  it("in the app: ctrl+c prints the line and ends the app, as a stop", async () => {
    const ctx = await testCtx();
    const writes: string[] = [];
    const deps = fakeDeps({ chosen: ["claude"], tools: [tool("claude")] });
    deps.connect = async (cli, _a, io) => {
      deps.calls.push(`connect:${cli}`);
      return hangs(writes, `connect:${cli}`)(io);
    };
    const onQuit = vi.fn();
    const r = render(
      <App
        ctx={ctx}
        store={fakeStore({ sessions: [] })}
        start="tools"
        theme={makeUiTheme({ NO_COLOR: "1" }, { colourLevel: 0, unicode: true })}
        onQuit={onQuit}
        size={{ columns: 100, rows: 30 }}
        motion={false}
        onboardingDeps={deps}
      />,
    );
    mounted.push(r.unmount);
    const see = (text: string) =>
      vi.waitFor(() => expect(squash(r.lastFrame() ?? "")).toContain(text), { timeout: 2000 });
    await see("Which AI tools do you use?");
    await flush();
    r.stdin.write(RIGHT);
    await flush();
    r.stdin.write(ENTER);
    await see("What may background helpers do?");
    await flush();
    r.stdin.write(ENTER);
    await vi.waitFor(() => expect(deps.calls).toContain("connect:claude"), { timeout: 2000 });
    r.stdin.write(CTRL_C);
    await vi.waitFor(
      () => expect(onQuit).toHaveBeenCalledWith("Setup stopped. Nothing was changed.", true),
      { timeout: 2000 },
    );
    expect(writes).toEqual([]);
    await ctx.cleanup();
  });
});

describe("a lead that did not install", () => {
  const codexWontInstall: FakeOptions = {
    tools: [tool("claude"), tool("codex", { installed: false })],
    results: { "install:codex": { ok: false, reason: "Couldn't install Codex. No network." } },
  };

  async function toFinish(t: Run): Promise<void> {
    await t.see("Which AI tools do you use?");
    await t.press(DOWN);
    await t.press(" ");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Who's in charge?");
    await t.press(DOWN);
    await t.press(ENTER); // Codex leads
    await t.see("Install it now?");
    await t.press(ENTER);
    await t.see("What may background helpers do?");
    await t.press(ENTER);
    await t.see("Couldn't install Codex. No network.");
    await t.press("s");
    await t.see("enter continue");
    await t.press(ENTER);
  }

  it("the finish screen says no one is in charge, and does not say to open Codex", async () => {
    const t = start(codexWontInstall);
    await toFinish(t);
    await t.see("Codex didn't connect, so no one is in charge yet.");
    const f = squash(t.frame());
    expect(f).not.toContain("Open Codex as usual");
    expect(f).not.toContain("Open Claude Code as usual");
    expect(f).toContain("Try again");
    expect(f).toContain("Pick another lead");
    expect(t.deps.calls.at(-1)).toBe("saveChoice:claude");
  });

  it("Try again sets Codex up once more and the finish tells the truth", async () => {
    let tries = 0;
    const t = start({
      ...codexWontInstall,
      results: {
        "install:codex": () =>
          ++tries === 1
            ? { ok: false, reason: "Couldn't install Codex. No network." }
            : { ok: true },
      },
    });
    await toFinish(t);
    await t.see("Codex didn't connect");
    await t.press(ENTER); // Try again is the first button
    await t.see("enter continue");
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(squash(t.frame())).toContain("Open Codex as usual");
    expect(t.deps.calls.filter((c) => c === "install:codex")).toHaveLength(2);
    expect(t.deps.calls.at(-1)).toBe("saveChoice:claude,codex:codex");
  });

  it("Pick another lead goes back to the lead question", async () => {
    const t = start(codexWontInstall);
    await toFinish(t);
    await t.see("Codex didn't connect");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Who's in charge?");
  });
});

describe("a slow tool", () => {
  const two: FakeOptions = {
    tools: [tool("claude"), tool("codex")],
    probe: async () => {},
  };

  it("looks at every tool at once when the work starts", async () => {
    const t = start(two);
    await toWorking(t, true);
    expect(t.deps.calls[0]).toBe("probe:claude,codex");
  });

  it("says which tool is still being checked, and skip moves on", async () => {
    const writes: string[] = [];
    const t = start(two, { slowMs: 40 }, "tools", (d) => {
      const first = d.connect;
      d.connect = async (cli, accept, io) => {
        if (cli === "claude") return first(cli, accept, io);
        d.calls.push(`connect:${cli}`);
        return hangs(writes, `connect:${cli}`)(io);
      };
    });
    await toWorking(t, true);
    await t.see("Still checking Codex…");
    expect(squash(t.frame())).toContain("Press s to skip it.");
    expect(squash(t.frame())).not.toContain("Still checking Claude Code");
    await t.press("s");
    await t.see("skipped, it was slow");
    await t.gone("Still checking");
    await t.see("enter continue");
    expect(writes).toEqual([]);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(t.deps.calls.at(-1)).toBe("saveChoice:claude:claude");
  });

  it("says nothing when the tools answer quickly", async () => {
    const t = start(two, { slowMs: 5000 });
    await toWorking(t, true);
    await t.see("enter continue");
    expect(squash(t.frame())).not.toContain("Still checking");
  });

  it("try again looks at the tools again", async () => {
    let tries = 0;
    const t = start({
      ...two,
      results: {
        "connect:codex": () =>
          ++tries === 1 ? { ok: false, reason: "Couldn't connect Codex." } : { ok: true },
      },
    });
    await toWorking(t, true);
    await t.see("Couldn't connect Codex.");
    expect(t.deps.resets.count).toBe(0);
    await t.press("r");
    await t.see("enter continue");
    expect(t.deps.resets.count).toBe(1);
    expect(t.deps.calls.filter((c) => c.startsWith("probe:"))).toHaveLength(2);
  });
});

describe("the details panel", () => {
  const withDetails = () => {
    const scene = scenes().find((x) => x.id === "5-working-failed");
    if (!scene) throw new Error("no scene");
    const log = (name: string) =>
      Array.from(
        { length: 30 },
        (_, i) =>
          `${name} step ${i + 1}: changes ~/.codex/config.toml, a rather long line of output`,
      );
    return {
      ...scene.state,
      showDetails: true,
      rows: scene.state.rows.map((r) => ({ ...r, log: log(r.name) })),
    };
  };
  const draw = async (columns: number, rows: number) => {
    const r = renderAt(
      <Kit colour={false}>
        <OnboardingView s={withDetails()} dispatch={() => {}} signIn={() => {}} />
      </Kit>,
      columns,
      rows,
    );
    mounted.push(r.unmount);
    await flush();
    return { r, frame: r.lastFrame() ?? "" };
  };

  for (const [columns, rows] of [
    [40, 12],
    [80, 24],
    [120, 30],
  ] as const) {
    it(`fits ${columns}x${rows}: title, details, the buttons, and a sign there is more`, async () => {
      const { frame } = await draw(columns, rows);
      const lines = frame.split("\n");
      expect(lines.length).toBeLessThanOrEqual(rows);
      for (const l of lines) expect([...l].length).toBeLessThanOrEqual(columns);
      expect(frame).toContain("╭─ Setting things up…");
      expect(frame).toContain("Details");
      expect(frame).toContain("↑ more above");
      expect(frame).toContain("[ Try again ]");
      expect(frame).toContain("OpenCode step 30");
    });
  }

  it("uses the width the window has: the card is 110 wide at 120 columns, 64 without details", async () => {
    const wide = (await draw(120, 30)).frame.split("\n");
    const top = wide.find((l) => l.includes("╭")) ?? "";
    expect([...top.trim()].length).toBe(110);
    const scene = scenes().find((x) => x.id === "5-working-failed");
    if (!scene) throw new Error("no scene");
    const r = renderAt(
      <Kit colour={false}>
        <OnboardingView
          s={{ ...scene.state, showDetails: false }}
          dispatch={() => {}}
          signIn={() => {}}
        />
      </Kit>,
      120,
      30,
    );
    mounted.push(r.unmount);
    await flush();
    const narrow = (r.lastFrame() ?? "").split("\n").find((l) => l.includes("╭")) ?? "";
    expect([...narrow.trim()].length).toBe(64);
  });

  it("scrolls with page up, and then says there is more below", async () => {
    const { r } = await draw(80, 24);
    expect(r.lastFrame()).not.toContain("↓ more below");
    r.stdin.write(PAGE_UP);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("↓ more below"), { timeout: 2000 });
    expect(r.lastFrame()).toContain("↑ more above");
    expect(r.lastFrame()).not.toContain("OpenCode step 30");
  });

  it("shows the first lines when everything fits, with no sign", async () => {
    const scene = withDetails();
    const s = { ...scene, rows: scene.rows.map((r) => ({ ...r, log: ["one line"] })) };
    const r = renderAt(
      <Kit colour={false}>
        <OnboardingView s={s} dispatch={() => {}} signIn={() => {}} />
      </Kit>,
      120,
      30,
    );
    mounted.push(r.unmount);
    await flush();
    const f = r.lastFrame() ?? "";
    expect(f).toContain("Claude Code");
    expect(f).toContain("one line");
    expect(f).not.toContain("more above");
    expect(f).not.toContain("more below");
  });
});

describe("the step count", () => {
  it("is the same on the welcome and after the first key, whatever was found", async () => {
    const t = start(
      { tools: [tool("claude"), tool("codex")], chosen: ["claude", "codex"], signedIn: false },
      {},
      "welcome",
    );
    await t.see("Let's set it up");
    const before = /step 1 of (\d+)/.exec(squash(t.frame()))?.[1];
    await flush(10);
    await t.press(ENTER);
    await t.see("Which AI tools do you use?");
    const after = /step 2 of (\d+)/.exec(squash(t.frame()))?.[1];
    expect(before).toBeDefined();
    expect(after).toBe(before);
    const dots =
      t
        .frame()
        .split("\n")
        .find((l) => /^\s*[●◆○]( {2}[●◆○])+\s*$/.test(l)) ?? "";
    expect(dots.match(/[●◆○]/g)).toHaveLength(Number(before));
  });

  it("does not change when the tools arrive late", () => {
    let s = initialState("welcome");
    const first = progress(s).stages;
    s = reduce(s, {
      type: "loaded",
      tools: [tool("claude"), tool("codex")],
      signedIn: true,
      chosen: ["claude", "codex"],
    });
    expect(progress(s).stages).toEqual(first);
    s = reduce(s, { type: "begin" });
    expect(progress(s).stages).toEqual(first);
  });

  it("counts the question a tool will ask (Codex's approval) before the list is left", () => {
    const codex = tool("codex", {
      options: [{ id: "codex-trust-hooks", question: "Approve Conveno in Codex now?" }],
    });
    const load = (tools: ReturnType<typeof tool>[]) =>
      reduce(
        reduce(initialState("welcome"), {
          type: "loaded",
          tools,
          signedIn: true,
          chosen: [],
        }),
        { type: "begin" },
      );
    const at = (s: ReturnType<typeof load>) => progress(s).stages.length;
    const withCodex = load([tool("claude"), codex]);
    const before = at(withCodex);
    const ticked = reduce(withCodex, { type: "pick", ids: ["claude", "codex"] as CliKind[] });
    expect(at(ticked)).toBe(before);
    expect(progress(ticked).stages).toContain("questions");
    expect(progress(load([tool("claude")])).stages).not.toContain("questions");
  });

  it("does not change while the person ticks tools", () => {
    let s = reduce(initialState("welcome"), {
      type: "loaded",
      tools: [tool("claude"), tool("codex")],
      signedIn: false,
      chosen: [],
    });
    s = reduce(s, { type: "begin" });
    const one = progress(reduce(s, { type: "pick", ids: ["claude" as CliKind] })).stages.length;
    const two = progress(reduce(s, { type: "pick", ids: ["claude", "codex"] as CliKind[] })).stages
      .length;
    expect(two).toBe(one);
  });
});
