import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type HookCtx, runHook } from "./hook.js";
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
