import type { HookContext } from "@conveno/core";
import { describe, expect, it, vi } from "vitest";
import { type HookCtx, runHook } from "./hook.js";
import { fakeAdapter } from "./test-utils.js";

const base = (over: Partial<HookCtx>): HookCtx => ({
  dataDir: "/nowhere",
  socketPath: "/nowhere/sock",
  daemonEntry: undefined,
  adapters: [],
  readStdin: async () => JSON.stringify({ sessionId: "conv-1" }),
  connect: (async () => ({ close: async () => undefined })) as never,
  ancestry: async () => ({ entries: [], pids: [], hostPid: 1, complete: true }),
  hostLookup: { ppid: 1, launcherPaths: [] },
  isAlive: () => true,
  out: () => undefined,
  err: () => undefined,
  hookTimeoutMs: 2_000,
  ...over,
});

describe("a hook that starts something in the background", () => {
  it("hands the runner's starter to the adapter's hook", async () => {
    const startBackground = vi.fn();
    let seen: HookContext["startBackground"];
    const adapter = fakeAdapter({
      cli: "grok",
      hook: async (_e: string, _i: unknown, ctx: HookContext) => {
        seen = ctx.startBackground;
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(base({ adapters: [adapter], startBackground }), ["grok", "SessionStart"]);
    expect(seen).toBe(startBackground);
  });

  it("runs the adapter's daemonless step with the input when the daemon is not up", async () => {
    const startBackground = vi.fn();
    const hook = vi.fn(async () => ({ stdout: "", exitCode: 0 as const }));
    const hookWithoutDaemon = vi.fn(async () => undefined);
    const adapter = fakeAdapter({ cli: "grok", hook, hookWithoutDaemon });
    const code = await runHook(
      base({
        adapters: [adapter],
        startBackground,
        connect: (async () => {
          throw new Error("no daemon");
        }) as never,
      }),
      ["grok", "SessionStart"],
    );
    expect(code).toBe(0);
    expect(hook).not.toHaveBeenCalled();
    expect(hookWithoutDaemon).toHaveBeenCalledWith(
      "SessionStart",
      { sessionId: "conv-1" },
      { startBackground },
    );
  });

  it("a daemonless step that throws changes nothing", async () => {
    const adapter = fakeAdapter({
      cli: "grok",
      hookWithoutDaemon: async () => {
        throw new Error("boom");
      },
    });
    const code = await runHook(
      base({
        adapters: [adapter],
        connect: (async () => {
          throw new Error("no daemon");
        }) as never,
      }),
      ["grok", "SessionStart"],
    );
    expect(code).toBe(0);
  });
});
