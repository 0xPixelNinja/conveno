import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookContext } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { type HookCtx, runHook } from "./hook.js";
import { createHookCtx } from "./hook-entry.js";
import { fakeAdapter } from "./test-utils.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function logFile(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "cvn-hooklog-"));
  dirs.push(d);
  return join(d, "logs", "hooks.log");
}

const session = { id: "s1", name: "codex@repo-1" };

/** A daemon that knows one session and hands over `n` messages at a turn end. */
const clientFor = (n = 0) =>
  ({
    close: async () => undefined,
    "session.hostOf": async () => ({ online: true, complete: true, hostPid: 1 }),
    "session.bind": async () => ({ session }),
    "turn.start": async () => ({ session }),
    "turn.end": async () => ({
      messages: Array.from({ length: n }, () => ({ body: { text: "SECRET TEXT" } })),
      remaining: 0,
      orchestrator: null,
    }),
  }) as never;

const base = (over: Partial<HookCtx>): HookCtx => ({
  dataDir: "/nowhere",
  socketPath: "/nowhere/sock",
  daemonEntry: undefined,
  adapters: [fakeAdapter({ cli: "codex", hook: async () => ({ stdout: "", exitCode: 0 }) })],
  readStdin: async () => JSON.stringify({ session_id: "019a1b2c-aaaa-bbbb" }),
  connect: (async () => clientFor()) as never,
  ancestry: async () => ({ entries: [], pids: [], hostPid: 1, complete: true }),
  hostLookup: { ppid: 1, launcherPaths: [] },
  isAlive: () => true,
  out: () => undefined,
  err: () => undefined,
  hookTimeoutMs: 2_000,
  ...over,
});

const callsClient =
  (name: string, params: unknown) =>
  async (ctx: { client: Record<string, (p: unknown) => Promise<unknown>> }) => {
    await ctx.client[name]?.(params);
  };

describe("hook log", () => {
  it("writes one line per hook: time, cli, event, conversation id, session, result", async () => {
    const file = await logFile();
    const adapter = fakeAdapter({
      cli: "codex",
      hook: async (_e: string, _i: unknown, ctx: never) => {
        await callsClient("session.bind", {})(ctx);
        await callsClient("turn.end", {})(ctx);
        return { stdout: "", exitCode: 0 };
      },
    });
    const ctx = base({ hookLog: file, adapters: [adapter] });
    expect(await runHook(ctx, ["codex", "Stop"])).toBe(0);
    const line = (await readFile(file, "utf8")).trim();
    expect(line).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z cli=codex event=Stop conv=019a1b2c-aaaa-bbbb session=codex@repo-1 result=idle host_ms=- ms=\d+$/,
    );
  });

  it("says how many messages a hook handed over, never what they said", async () => {
    const file = await logFile();
    const adapter = fakeAdapter({
      cli: "codex",
      hook: async (_e: string, _i: unknown, ctx: never) => {
        await callsClient("turn.end", {})(ctx);
        return { stdout: "SECRET TEXT", exitCode: 0 };
      },
    });
    const ctx = base({
      hookLog: file,
      adapters: [adapter],
      connect: (async () => clientFor(2)) as never,
    });
    await runHook(ctx, ["codex", "Stop"]);
    const text = await readFile(file, "utf8");
    expect(text).toContain("result=delivered 2");
    expect(text).not.toContain("SECRET");
  });

  it("logs busy for a turn start, none for no session, an error code, and a timeout", async () => {
    const file = await logFile();
    const hookWith = (fn: (ctx: never) => Promise<void>) =>
      fakeAdapter({
        cli: "codex",
        hook: async (_e: string, _i: unknown, ctx: never) => {
          await fn(ctx);
          return { stdout: "", exitCode: 0 };
        },
      });
    await runHook(
      base({
        hookLog: file,
        adapters: [hookWith(callsClient("turn.start", {}) as never)],
      }),
      ["codex", "UserPromptSubmit"],
    );
    await runHook(base({ hookLog: file }), ["codex", "SessionStart"]);
    await runHook(
      base({
        hookLog: file,
        adapters: [hookWith(callsClient("turn.end", {}) as never)],
        connect: (async () => ({
          ...(clientFor() as object),
          "turn.end": async () => {
            throw Object.assign(new Error("no"), { code: -32001 });
          },
        })) as never,
      }),
      ["codex", "Stop"],
    );
    const slow = fakeAdapter({
      cli: "codex",
      hook: async () => {
        await new Promise((r) => setTimeout(r, 90));
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(base({ hookLog: file, adapters: [slow], hookTimeoutMs: 20 }), ["codex", "Stop"]);
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    expect(lines.map((l) => /result=(.*?) host_ms=/.exec(l)?.[1])).toEqual([
      "busy",
      "nothing",
      "error -32001",
      "timeout",
    ]);
    expect(lines[1]).toContain("session=none");
  });

  it("logs the real outcome of a hook that finished after its budget as late", async () => {
    const file = await logFile();
    const late = fakeAdapter({
      cli: "codex",
      hook: async (_e: string, _i: unknown, ctx: never) => {
        await new Promise((r) => setTimeout(r, 50));
        await callsClient("turn.end", {})(ctx);
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(base({ hookLog: file, adapters: [late], hookTimeoutMs: 20 }), ["codex", "Stop"]);
    const text = await readFile(file, "utf8");
    expect(text).toContain("result=idle late ");
    expect(text).not.toContain("result=timeout");
  });

  it("logs host_ms only when the hook walked to its host, and the total in ms", async () => {
    const file = await logFile();
    const fast = fakeAdapter({ cli: "codex", hook: async () => ({ stdout: "", exitCode: 0 }) });
    const walks = fakeAdapter({
      cli: "codex",
      hook: async (_e: string, _i: unknown, ctx: HookContext) => {
        expect(await ctx.resolveHostPid?.()).toBe(1);
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(base({ hookLog: file, adapters: [fast] }), ["codex", "Stop"]);
    await runHook(base({ hookLog: file, adapters: [walks] }), ["codex", "Stop"]);
    const [a, b] = (await readFile(file, "utf8")).trim().split("\n");
    expect(a).toMatch(/ host_ms=- ms=\d+$/);
    expect(b).toMatch(/ host_ms=\d+ ms=\d+$/);
  });

  it("asks for the host again after a lookup that found none", async () => {
    let walks = 0;
    const answers = [undefined, 7];
    const asks = fakeAdapter({
      cli: "codex",
      hook: async (_e: string, _i: unknown, ctx: HookContext) => {
        // The first answer came before the session registered: no host. A later ask finds it,
        // and a found pid is kept.
        expect(await ctx.resolveHostPid?.()).toBeUndefined();
        expect(await ctx.resolveHostPid?.()).toBe(7);
        expect(await ctx.resolveHostPid?.()).toBe(7);
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(
      base({
        adapters: [asks],
        hostLookup: undefined,
        ancestry: async () => ({
          entries: [],
          pids: [],
          hostPid: answers[Math.min(walks++, 1)],
          complete: true,
        }),
      }),
      ["codex", "Stop"],
    );
    expect(walks).toBe(2);
  });

  it("hands the adapter its parent pid and no host pid until it asks", async () => {
    let seen: { ppid?: number; hostPid?: number } = {};
    const adapter = fakeAdapter({
      cli: "codex",
      hook: async (_e: string, _i: unknown, ctx: { ppid?: number; hostPid?: number }) => {
        seen = {
          ...(ctx.ppid === undefined ? {} : { ppid: ctx.ppid }),
          ...(ctx.hostPid === undefined ? {} : { hostPid: ctx.hostPid }),
        };
        return { stdout: "", exitCode: 0 };
      },
    });
    await runHook(base({ adapters: [adapter], hostLookup: { ppid: 77, launcherPaths: [] } }), [
      "codex",
      "Stop",
    ]);
    expect(seen).toEqual({ ppid: 77 });
  });

  it("writes nothing when the log is not set, and CONVENO_HOOK_LOG=0 leaves it unset", async () => {
    const file = await logFile();
    await runHook(base({}), ["codex", "Stop"]);
    await expect(readFile(file, "utf8")).rejects.toThrow();
    const saved = process.env.CONVENO_HOOK_LOG;
    try {
      delete process.env.CONVENO_HOOK_LOG;
      expect(createHookCtx().hookLog).toMatch(/logs[\\/]hooks\.log$/);
      process.env.CONVENO_HOOK_LOG = "0";
      expect(createHookCtx().hookLog).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.CONVENO_HOOK_LOG;
      else process.env.CONVENO_HOOK_LOG = saved;
    }
  });

  it("ignores a log that cannot be written", async () => {
    // A file where the folder should be.
    const file = await logFile();
    const ctx = base({ hookLog: join(file, "a", "b.log") });
    expect(await runHook(ctx, ["codex", "Stop"])).toBe(0);
  });
});

describe("no session online", () => {
  it("lets the adapter note the event once its host lookup finds no session", async () => {
    const seen: string[] = [];
    const adapter = fakeAdapter({
      cli: "claude",
      hook: async (_e: string, _i: unknown, ctx: HookContext) => {
        seen.push("hook");
        await ctx.resolveHostPid?.();
        return { stdout: "", exitCode: 0 };
      },
      hookWithoutSession: async (event: string) => {
        seen.push(`without ${event}`);
      },
    });
    const offline = {
      close: async () => undefined,
      "session.hostOf": async () => ({ online: false, complete: true }),
    } as never;
    const ctx = base({ adapters: [adapter], connect: (async () => offline) as never });
    expect(await runHook(ctx, ["claude", "UserPromptSubmit"])).toBe(0);
    expect(seen).toEqual(["hook", "without UserPromptSubmit"]);
  });
});
