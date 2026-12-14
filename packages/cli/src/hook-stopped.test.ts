import { ClientError } from "@conveno/client";
import { describe, expect, it, vi } from "vitest";
import { type HookCtx, runHook } from "./hook.js";
import { fakeAdapter } from "./test-utils.js";

const stopped = () => new ClientError("Conveno is stopped.", { kind: "stopped" });

const base = (over: Partial<HookCtx>): HookCtx => ({
  dataDir: "/nowhere",
  socketPath: "/nowhere/sock",
  daemonEntry: undefined,
  adapters: [],
  readStdin: async () => JSON.stringify({ sessionId: "conv-1" }),
  connect: (async () => {
    throw stopped();
  }) as never,
  ancestry: async () => ({ entries: [], pids: [], hostPid: 1, complete: true }),
  hostLookup: { ppid: 1, launcherPaths: [] },
  isAlive: () => true,
  out: () => undefined,
  err: () => undefined,
  hookTimeoutMs: 2_000,
  ...over,
});

describe("hooks while Conveno is held stopped", () => {
  it("deliver nothing, print nothing, and do not start the daemon", async () => {
    const hook = vi.fn(async () => ({ stdout: "x", exitCode: 0 as const }));
    const out = vi.fn();
    const autoStarts: unknown[] = [];
    const code = await runHook(
      base({
        adapters: [fakeAdapter({ cli: "claude", hook })],
        out,
        connect: (async (o: { autoStart?: boolean }) => {
          autoStarts.push(o.autoStart);
          throw stopped();
        }) as never,
      }),
      ["claude", "Stop"],
    );
    expect(code).toBe(0);
    expect(hook).not.toHaveBeenCalled();
    expect(out).not.toHaveBeenCalled();
    expect(autoStarts).toEqual([false]);
  });

  it("a listener hook does not wait for a daemon that nothing will start", async () => {
    const t = Date.now();
    let calls = 0;
    await runHook(
      base({
        adapters: [fakeAdapter({ cli: "claude", listenEvents: ["Listen"] })],
        listenerConnectWaitMs: 5_000,
        connect: (async () => {
          calls++;
          throw stopped();
        }) as never,
      }),
      ["claude", "Listen"],
    );
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(calls).toBe(1);
  });
});
