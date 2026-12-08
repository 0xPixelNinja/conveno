import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TURN_SPOOL_FOLDER } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { adapterList } from "./adapters.js";
import { type HookCtx, runHook } from "./hook.js";
import { fakeAdapter } from "./test-utils.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const session = { id: "s1", name: "claude@repo-1" };
const note = {
  nativeId: "conv-1",
  outcome: "completed",
  finalText: "The answer is 42.",
  nativeTurnId: "p1",
} as const;

const clientWith = (turnEnd: (p?: unknown) => Promise<unknown>) =>
  ({
    close: async () => undefined,
    "session.hostOf": async () => ({ online: true, complete: true, hostPid: 1 }),
    "session.bind": async () => ({ session }),
    "turn.end": turnEnd,
  }) as never;

/** A Stop hook that asks the daemon for the turn end, the way the adapters do. */
const stopAdapter = () =>
  fakeAdapter({
    cli: "claude",
    turnEnd: (event: string) => (event === "Stop" ? note : undefined),
    hook: async (_e: string, _i: unknown, ctx: never) => {
      const c = (ctx as { client: Record<string, (p: unknown) => Promise<unknown>> }).client;
      await c["turn.end"]?.({ sessionId: "s1", allowContinue: true, outcome: "completed" });
      return { stdout: "", exitCode: 0 };
    },
  });

async function setup(connect: HookCtx["connect"], hookTimeoutMs = 2_000) {
  const dataDir = await mkdtemp(join(tmpdir(), "cvn-spool-"));
  dirs.push(dataDir);
  const ctx: HookCtx = {
    dataDir,
    socketPath: join(dataDir, "sock"),
    daemonEntry: undefined,
    adapters: [stopAdapter()],
    readStdin: async () => JSON.stringify({ session_id: "conv-1" }),
    connect,
    ancestry: async () => ({ entries: [], pids: [], hostPid: 1, complete: true }),
    hostLookup: { ppid: 1, launcherPaths: [] },
    isAlive: () => true,
    out: () => undefined,
    err: () => undefined,
    hookTimeoutMs,
  };
  return { ctx, spool: join(dataDir, TURN_SPOOL_FOLDER) };
}

const files = (dir: string) => readdir(dir).catch(() => [] as string[]);

describe("turn end spool", () => {
  it("keeps the turn end on disk when the daemon does not answer in time", async () => {
    const { ctx, spool } = await setup(
      (async () => clientWith(() => new Promise(() => undefined))) as never,
      30,
    );
    await runHook(ctx, ["claude", "Stop"]);
    const names = await files(spool);
    expect(names).toHaveLength(1);
    const entry = JSON.parse(await readFile(join(spool, names[0] as string), "utf8"));
    expect(entry).toMatchObject({
      cli: "claude",
      nativeId: "conv-1",
      outcome: "completed",
      finalText: "The answer is 42.",
      nativeTurnId: "p1",
    });
  });

  it("keeps it when no daemon answers at all (a restart for an update)", async () => {
    const { ctx, spool } = await setup((async () => {
      throw new Error("ECONNREFUSED");
    }) as never);
    await runHook(ctx, ["claude", "Stop"]);
    expect(await files(spool)).toHaveLength(1);
  });

  it("removes it once the daemon has taken the turn end", async () => {
    const { ctx, spool } = await setup((async () =>
      clientWith(async () => ({ messages: [], remaining: 0, orchestrator: null }))) as never);
    await runHook(ctx, ["claude", "Stop"]);
    expect(await files(spool)).toEqual([]);
  });

  it("names the spool file in the turn end, so the daemon removes it even when the hook runs out of time", async () => {
    const seen: unknown[] = [];
    const { ctx, spool } = await setup(
      (async () =>
        clientWith(async (p?: unknown) => {
          seen.push(p);
          return new Promise(() => undefined);
        })) as never,
      30,
    );
    await runHook(ctx, ["claude", "Stop"]);
    const names = await files(spool);
    expect(names).toHaveLength(1);
    expect(seen).toEqual([expect.objectContaining({ outcome: "completed", spool: names[0] })]);
  });

  it("writes nothing for an event that is not a turn end", async () => {
    const { ctx, spool } = await setup((async () =>
      clientWith(async () => ({ messages: [], remaining: 0, orchestrator: null }))) as never);
    await runHook(ctx, ["claude", "UserPromptSubmit"]);
    expect(await files(spool)).toEqual([]);
  });

  it("keeps Codex's answer from a Windows Stop input: byte order mark, CRLF, non-ASCII, 40 KB", async () => {
    const codex = adapterList().find((a) => a.cli === "codex");
    const text = `Café answer: 42 \u2713\r\nSecond line with "quotes" and \\ backslash.\r\n${"x".repeat(40_000)}`;
    const { ctx, spool } = await setup((async () => {
      throw new Error("ECONNREFUSED");
    }) as never);
    ctx.adapters = codex ? [codex] : [];
    ctx.readStdin = async () =>
      `\uFEFF${JSON.stringify({
        session_id: "thread-1",
        turn_id: "turn-1",
        hook_event_name: "Stop",
        last_assistant_message: text,
      })}\r\n`;
    await runHook(ctx, ["codex", "Stop"]);
    const names = await files(spool);
    expect(names).toHaveLength(1);
    const entry = JSON.parse(await readFile(join(spool, names[0] as string), "utf8"));
    expect(entry).toMatchObject({
      cli: "codex",
      nativeId: "thread-1",
      outcome: "completed",
      finalText: text,
      nativeTurnId: "turn-1",
    });
  });
});
