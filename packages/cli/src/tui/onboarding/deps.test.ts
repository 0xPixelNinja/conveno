import type { Adapter, ConfigChange, Detection } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type TestCtx, testCtx } from "../../test-utils.js";
import { createOnboardingDeps, needsOnboarding } from "./deps.js";

const change = {
  component: "mcp",
  kind: "add",
  path: "/x",
  before: null,
  after: "{}",
  description: "x",
} as ConfigChange;

function adapter(
  cli: CliKind,
  over: { installed?: boolean; plan?: ConfigChange[]; version?: string } = {},
): Adapter {
  const detection: Detection = {
    installed: over.installed ?? true,
    configPaths: [],
    ...(over.version ? { version: over.version } : {}),
  };
  return {
    cli,
    displayName: cli,
    deliveryTier: "next_turn",
    detect: async () => detection,
    plan: async () => over.plan ?? [],
    uninstallPlan: async () => [],
    hook: async () => ({ stdout: "", exitCode: 0 }),
  } as Adapter;
}

let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = undefined;
});

describe("needsOnboarding", () => {
  it("is false when a tool already has Conveno's setup", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { plan: [change] }), adapter("codex")] });
    expect(await needsOnboarding(ctx)).toBe(false);
  });

  it("is true when installed tools still need setup", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { plan: [change] })] });
    expect(await needsOnboarding(ctx)).toBe(true);
  });

  it("is true when no tool has Conveno, installed or not", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { installed: false, plan: [change] })] });
    expect(await needsOnboarding(ctx)).toBe(true);
  });

  it("is false when the setup is from an older Conveno (an upgrade does not reopen it)", async () => {
    const outdated = { ...change, kind: "update", before: "{}" } as ConfigChange;
    ctx = await testCtx({ adapters: [adapter("claude", { plan: [outdated] })] });
    expect(await needsOnboarding(ctx)).toBe(false);
  });

  it("is false when the set-up tool's program is not on PATH right now", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { installed: false, plan: [] })] });
    expect(await needsOnboarding(ctx)).toBe(false);
  });
});

describe("createOnboardingDeps", () => {
  it("detects the tools in display order with their state", async () => {
    ctx = await testCtx({
      adapters: [
        adapter("grok", { installed: false }),
        adapter("codex", { plan: [change] }),
        adapter("claude"),
        adapter("opencode", { version: "1.4.0" }),
      ],
    });
    const tools = await createOnboardingDeps(ctx).detect();
    expect(tools.map((t) => [t.cli, t.name, t.installed, t.connected])).toEqual([
      ["claude", "Claude Code", true, true],
      ["codex", "Codex", true, false],
      ["opencode", "OpenCode", true, true],
      // Its settings still carry Conveno's entry, so it counts as connected without its program.
      ["grok", "Grok Build", false, true],
    ]);
    // Any OpenCode 1.x or 2.x is fine, so no update is offered.
    expect(tools.find((t) => t.cli === "opencode")?.update).toBeUndefined();
    expect(tools.find((t) => t.cli === "grok")?.installable).toBe(true);
  });

  it("lists optional setups that are still off", async () => {
    const a = {
      ...adapter("antigravity"),
      optional: [
        { id: "on", question: "a", enabled: async () => true },
        { id: "off", question: "b", enabled: async () => false },
      ],
    } as Adapter;
    ctx = await testCtx({ adapters: [a] });
    const [t] = await createOnboardingDeps(ctx).detect();
    expect(t?.options).toEqual([{ id: "off", question: "b" }]);
  });

  it("finds running tools by process name", async () => {
    ctx = await testCtx({
      exec: async () => ({ code: 0, stdout: "/usr/bin/zsh\nclaude\n/opt/agy\nnode\n" }),
    });
    expect(await createOnboardingDeps(ctx).running(["claude", "antigravity", "codex"])).toEqual([
      "claude",
      "antigravity",
    ]);
  });

  it("reads Windows process names", async () => {
    ctx = await testCtx({
      platform: "win32",
      exec: async () => ({
        code: 0,
        stdout:
          '"codex.exe","123","Console","1","10 K"\r\n"explorer.exe","4","Console","1","1 K"\r\n',
      }),
    });
    expect(await createOnboardingDeps(ctx).running(["codex", "claude"])).toEqual(["codex"]);
  });

  it("answers none when the process list is unavailable", async () => {
    ctx = await testCtx({
      exec: async () => {
        throw new Error("no ps");
      },
    });
    expect(await createOnboardingDeps(ctx).running(["claude"])).toEqual([]);
  });
});
