import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { finishGraceMs, HOOK_TOTAL_MAX_MS, type HookCtx, runHook } from "./hook.js";
import { createHookCtx } from "./hook-entry.js";
import { fakeAdapter } from "./test-utils.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function logFile(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "cvn-hooklog-"));
  dirs.push(d);
  return join(d, "timing.log");
}

const base = (over: Partial<HookCtx>): HookCtx => ({
  dataDir: "/nowhere",
  socketPath: "/nowhere/sock",
  daemonEntry: undefined,
  adapters: [fakeAdapter({ cli: "claude", hook: async () => ({ stdout: "", exitCode: 0 }) })],
  readStdin: async () => "{}",
  connect: (async () => ({
    close: async () => undefined,
    "session.hostOf": async () => ({ online: true, complete: true, hostPid: 1 }),
  })) as never,
  ancestry: async () => ({ entries: [], pids: [], hostPid: 1, complete: true }),
  hostLookup: { ppid: 1, launcherPaths: [] },
  isAlive: () => true,
  out: () => undefined,
  err: () => undefined,
  hookTimeoutMs: 2_000,
  ...over,
});

describe("hook timing log (CONVENO_HOOK_TIMING_LOG)", () => {
  it("appends one line per hook run with cli, event, ms, process ms and timeout", async () => {
    const file = await logFile();
    const ctx = base({ timingLog: file, uptimeMs: () => 123.4 });
    expect(await runHook(ctx, ["claude", "Stop"])).toBe(0);
    expect(await runHook(ctx, ["claude", "UserPromptSubmit"])).toBe(0);
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z cli=claude event=Stop ms=\d+ proc_ms=123 timeout=no$/,
    );
    expect(lines[1]).toContain("event=UserPromptSubmit");
  });

  it("marks a hook that ran past its limit as timeout=yes", async () => {
    const file = await logFile();
    const slow = fakeAdapter({
      cli: "claude",
      hook: async () => {
        await new Promise((r) => setTimeout(r, 90));
        return { stdout: "", exitCode: 0 };
      },
    });
    const ctx = base({ adapters: [slow], hookTimeoutMs: 40, timingLog: file });
    expect(await runHook(ctx, ["claude", "Stop"])).toBe(0);
    const line = (await readFile(file, "utf8")).trim();
    expect(line).toContain("event=Stop");
    expect(line).toMatch(/ms=(\d+) timeout=yes$/);
    expect(Number(/ ms=(\d+)/.exec(line)?.[1])).toBeGreaterThanOrEqual(40);
  });

  it("writes nothing and reads no clock when the log is not set", async () => {
    const file = await logFile();
    let uptimeCalls = 0;
    const ctx = base({
      uptimeMs: () => {
        uptimeCalls++;
        return 1;
      },
    });
    expect(await runHook(ctx, ["claude", "Stop"])).toBe(0);
    expect(uptimeCalls).toBe(0);
    await expect(readFile(file, "utf8")).rejects.toThrow();
  });

  it("ignores a log file that cannot be written", async () => {
    const ctx = base({ timingLog: join(tmpdir(), "cvn-no-such-dir-xyz", "a", "b.log") });
    expect(await runHook(ctx, ["claude", "Stop"])).toBe(0);
  });
});

describe("hook budget on Windows", () => {
  it("allows 3.5 s on win32 and 2 s elsewhere", () => {
    const real = Object.getOwnPropertyDescriptor(process, "platform");
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      expect(createHookCtx().hookTimeoutMs).toBe(3_500);
      Object.defineProperty(process, "platform", { value: "linux" });
      expect(createHookCtx().hookTimeoutMs).toBe(2_000);
    } finally {
      if (real) Object.defineProperty(process, "platform", real);
    }
  });

  it("caps the finish grace so budget plus grace stays under every CLI's 5 s kill", () => {
    for (const budget of [2_000, 3_500]) {
      expect(budget + finishGraceMs(budget)).toBeLessThanOrEqual(HOOK_TOTAL_MAX_MS);
    }
    expect(finishGraceMs(3_500)).toBe(1_300);
    // Short budgets (tests) keep the two-times grace.
    expect(finishGraceMs(30)).toBe(60);
    expect(finishGraceMs(10_000)).toBe(0);
  });
});

describe("hooks that wait for the person (adapter.waitEvents)", () => {
  const slow = (stdout: string, exitCode: 0 | 2 = 0) =>
    fakeAdapter({
      cli: "claude",
      waitEvents: ["PermissionRequest"],
      hook: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return { stdout, exitCode, stderr: "ignored" };
      },
    });

  it("is not cut off at the budget, prints its stdout and exits 0", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx = base({
      adapters: [slow('{"decision":"allow"}', 2)],
      hookTimeoutMs: 40,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    // A plain hook would give up at 40 ms; a listener would exit with the hook's 2.
    expect(await runHook(ctx, ["claude", "PermissionRequest"])).toBe(0);
    expect(out).toEqual(['{"decision":"allow"}\n']);
    expect(err).toEqual([]);
  });

  it("gives other events of the same adapter the budget", async () => {
    const out: string[] = [];
    const ctx = base({
      adapters: [slow("late")],
      hookTimeoutMs: 40,
      out: (s) => out.push(s),
    });
    expect(await runHook(ctx, ["claude", "Stop"])).toBe(0);
    expect(out).toEqual([]);
  });

  it("gives the hook no deadline", async () => {
    let seen: unknown = "unset";
    const adapter = fakeAdapter({
      cli: "claude",
      waitEvents: ["PermissionRequest"],
      hook: async (_e, _i, hctx) => {
        seen = (hctx as { deadline?: number }).deadline;
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(base({ adapters: [adapter] }), ["claude", "PermissionRequest"]);
    expect(seen).toBeUndefined();
    await runHook(base({ adapters: [adapter] }), ["claude", "Stop"]);
    expect(typeof seen).toBe("number");
  });

  it("writes no timing line for it", async () => {
    const file = await logFile();
    const ctx = base({ adapters: [slow("")], timingLog: file, hookTimeoutMs: 40 });
    await runHook(ctx, ["claude", "PermissionRequest"]);
    await expect(readFile(file, "utf8")).rejects.toThrow();
  });
});

describe("a listener with no daemon yet", () => {
  const listenerAdapter = fakeAdapter({
    cli: "claude",
    listenEvents: ["Listen"],
    hook: async () => ({ stdout: "", stderr: "woke", exitCode: 2 }),
  });
  const flaky = (failures: number) => {
    let calls = 0;
    const connect = async () => {
      calls++;
      if (calls <= failures) throw new Error("no daemon");
      return {
        close: async () => undefined,
        "session.hostOf": async () => ({ online: true, complete: true, hostPid: 1 }),
      };
    };
    return { connect: connect as never, calls: () => calls };
  };

  it("keeps trying until the daemon comes up", async () => {
    const f = flaky(2);
    const err: string[] = [];
    const ctx = base({ adapters: [listenerAdapter], connect: f.connect, err: (s) => err.push(s) });
    expect(await runHook(ctx, ["claude", "Listen"])).toBe(2);
    expect(f.calls()).toBe(3);
    expect(err).toEqual(["woke\n"]);
  });

  it("gives up after its wait", async () => {
    const f = flaky(1_000);
    const ctx = base({
      adapters: [listenerAdapter],
      connect: f.connect,
      listenerConnectWaitMs: 250,
    });
    expect(await runHook(ctx, ["claude", "Listen"])).toBe(0);
    expect(f.calls()).toBeGreaterThan(1);
  });

  it("an ordinary hook tries once", async () => {
    const f = flaky(1_000);
    const ctx = base({ adapters: [listenerAdapter], connect: f.connect });
    expect(await runHook(ctx, ["claude", "Stop"])).toBe(0);
    expect(f.calls()).toBe(1);
  });
});
