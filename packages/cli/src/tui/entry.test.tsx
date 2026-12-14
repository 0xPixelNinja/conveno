import { Text, useInput } from "ink";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testCtx } from "../test-utils.js";
import { App } from "./App.js";
import { chooseStart } from "./entry.js";
import { fakeSession, fakeStore } from "./home/fixtures.js";
import { createOnboardingDeps, needsOnboarding } from "./onboarding/index.js";
import { clickUntil, pressUntil } from "./test-helpers.js";
import { makeUiTheme } from "./ui.js";

// The onboarding is another builder's work. This stands in: it shows where it started, `h` ends
// it with "home" and `x` with "quit".
vi.mock("./onboarding/index.js", async () => {
  const { Text: T, useInput: input } = await import("ink");
  return {
    needsOnboarding: vi.fn(),
    createOnboardingDeps: vi.fn(() => ({ fake: true })),
    Onboarding: function FakeOnboarding(p: { start: string; onDone(r: "home" | "quit"): void }) {
      input((c) => {
        if (c === "h") p.onDone("home");
        if (c === "x") p.onDone("quit");
      });
      return <T>onboarding at {p.start}</T>;
    },
  };
});

beforeEach(() => {
  vi.mocked(needsOnboarding).mockReset();
  vi.mocked(createOnboardingDeps).mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("which screen opens", () => {
  it("opens the onboarding when nothing is set up", async () => {
    vi.mocked(needsOnboarding).mockResolvedValue(true);
    const ctx = await testCtx();
    expect(await chooseStart(ctx)).toBe("welcome");
    await ctx.cleanup();
  });

  it("opens home when something is set up", async () => {
    vi.mocked(needsOnboarding).mockResolvedValue(false);
    const ctx = await testCtx();
    expect(await chooseStart(ctx)).toBe("home");
    await ctx.cleanup();
  });

  it("opens the tool list for `conveno setup`, without asking", async () => {
    const ctx = await testCtx();
    expect(await chooseStart(ctx, { start: "setup" })).toBe("tools");
    expect(needsOnboarding).not.toHaveBeenCalled();
    await ctx.cleanup();
  });

  it("opens home when the check itself breaks", async () => {
    vi.mocked(needsOnboarding).mockRejectedValue(new Error("boom"));
    const ctx = await testCtx();
    expect(await chooseStart(ctx)).toBe("home");
    await ctx.cleanup();
  });
});

describe("the app", () => {
  async function mount(start: "welcome" | "tools" | "home", sessions = [fakeSession(1)]) {
    const ctx = await testCtx();
    const store = fakeStore({ sessions });
    const onQuit = vi.fn();
    const theme = makeUiTheme({ NO_COLOR: "1" }, { colourLevel: 0, unicode: true });
    const r = render(
      <App
        ctx={ctx}
        store={store}
        start={start}
        theme={theme}
        onQuit={onQuit}
        size={{ columns: 100, rows: 30 }}
        motion={false}
        homeDeps={{
          signIn: async () => undefined,
          signOut: async () => undefined,
          stopService: async () => undefined,
          startService: async () => undefined,
          restartService: async () => undefined,
          loginStart: async () => true,
          removeSetup: async () => undefined,
        }}
      />,
    );
    const frame = (): string => r.lastFrame() ?? "";
    return {
      r,
      store,
      ctx,
      onQuit,
      frame,
      press: (k: string, c: () => void) => pressUntil(r.stdin, k, c),
    };
  }

  it("starts at the welcome", async () => {
    const m = await mount("welcome");
    expect(m.frame()).toContain("onboarding at welcome");
    expect(createOnboardingDeps).toHaveBeenCalledOnce();
    await m.ctx.cleanup();
  });

  it("starts at the tool list for setup", async () => {
    const m = await mount("tools");
    expect(m.frame()).toContain("onboarding at tools");
    await m.ctx.cleanup();
  });

  it("starts at home, without touching the onboarding", async () => {
    const m = await mount("home");
    expect(m.frame()).toContain("1 open · 0 need you");
    expect(m.frame()).not.toContain("onboarding");
    expect(createOnboardingDeps).not.toHaveBeenCalled();
    await m.ctx.cleanup();
  });

  it("shows home when the onboarding ends with home, and reads the setup again", async () => {
    const m = await mount("welcome");
    const refresh = vi.spyOn(m.store.actions, "refreshSetup");
    await m.press("h", () => expect(m.frame()).toContain("1 open · 0 need you"));
    expect(refresh).toHaveBeenCalled();
    expect(m.onQuit).not.toHaveBeenCalled();
    await m.ctx.cleanup();
  });

  it("exits when the onboarding ends with quit", async () => {
    const m = await mount("welcome");
    await m.press("x", () => expect(m.onQuit).toHaveBeenCalled());
    await m.ctx.cleanup();
  });

  it("leaves on ctrl+c in the onboarding", async () => {
    const m = await mount("tools");
    await m.press("\x03", () => expect(m.onQuit).toHaveBeenCalled());
    await m.ctx.cleanup();
  });

  it("opens the tool list from Your tools in the menu and comes back to home", async () => {
    const m = await mount("home");
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    for (const ch of "your tools") {
      m.r.stdin.write(ch);
      await new Promise((r) => setTimeout(r, 15));
    }
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("set up again"));
    m.r.stdin.write("s");
    await vi.waitFor(() => expect(m.frame()).toContain("onboarding at tools"));
    await m.press("h", () => expect(m.frame()).toContain("1 open · 0 need you"));
    await m.ctx.cleanup();
  });

  it("picks a session with a click and moves with the wheel", async () => {
    const m = await mount("home", [
      fakeSession(1),
      fakeSession(2, { cli: "codex", name: "api-fix" }),
      fakeSession(3, { cli: "grok", name: "docs" }),
    ]);
    const picked = (text: string) => () =>
      expect((m.frame() ?? "").split("\n").find((l) => l.includes(text)) ?? "").toMatch(/› /);
    await clickUntil(m.r.stdin, m.frame, "api-fix", picked("api-fix"));
    m.r.stdin.write("m");
    await vi.waitFor(() => expect(m.frame()).toContain("Message Codex"));
    await pressUntil(m.r.stdin, "\x1b", () => expect(m.frame()).not.toContain("Message Codex"));
    // Wheel down over the board goes from Codex to Grok Build.
    await clickUntil(m.r.stdin, m.frame, "api-fix", picked("Grok Build docs"), { code: 65 });
    m.r.stdin.write("m");
    await vi.waitFor(() => expect(m.frame()).toContain("Message Grok Build"));
    await m.ctx.cleanup();
  });

  it("quits home with q", async () => {
    const m = await mount("home");
    await m.press("q", () => expect(m.onQuit).toHaveBeenCalled());
    await m.ctx.cleanup();
  });
});

// Keeps the Ink imports the mock factory shares from being flagged as unused.
void Text;
void useInput;
