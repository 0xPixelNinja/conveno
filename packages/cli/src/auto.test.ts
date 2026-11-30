import { connect } from "@conveno/client";
import type { ConvenoClient } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { fakeAdapter, startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

/** A context with a daemon and a client that registers sessions for it. */
async function withDaemon(
  run: (c: TestCtx, client: ConvenoClient) => Promise<void>,
  over: Parameters<typeof testCtx>[0] = {},
): Promise<void> {
  const c = await testCtx(over);
  ctxs.push(c);
  const d = await startTestDaemon(c);
  const client = await connect({
    kind: "mcp",
    dataDir: c.dataDir,
    socketPath: c.socketPath as string,
    autoStart: false,
  });
  try {
    await run(c, client);
  } finally {
    await client.close();
    await d.stop();
  }
}

const register = (client: ConvenoClient, name: string, extra: Record<string, unknown> = {}) =>
  client["session.register"]({ cli: "claude", cwd: "/work/app", name, ...extra } as never);

describe("conveno auto", () => {
  it("turns auto mode on and off by name and says what it means", async () => {
    await withDaemon(async (c, client) => {
      await register(client, "worker");
      expect(await main(["auto", "on", "worker"], c)).toBe(0);
      expect(c.outText()).toContain("Auto mode for worker is on.");
      expect(c.outText()).toContain("next prompt when a turn ends");
      const on = (await client["session.list"]({})).sessions[0];
      expect(on?.auto).toBe(true);
      c.stdout.length = 0;
      expect(await main(["auto", "off", "worker"], c)).toBe(0);
      expect(c.outText()).toContain("Auto mode for worker is off.");
      expect((await client["session.list"]({})).sessions[0]?.auto).toBe(false);
    });
  });

  it("sets and clears a per-session limit", async () => {
    await withDaemon(async (c, client) => {
      await register(client, "worker");
      expect(await main(["auto", "limit", "5", "worker"], c)).toBe(0);
      expect(c.outText()).toContain("5 automatic turns per window");
      expect((await client["session.list"]({})).sessions[0]?.autoLimit).toBe(5);
      expect(await main(["auto", "limit", "default", "worker"], c)).toBe(0);
      expect((await client["session.list"]({})).sessions[0]?.autoLimit).toBeUndefined();
      expect(await main(["auto", "limit", "0", "worker"], c)).toBe(2);
    });
  });

  it("resumes a session the brake paused, and status shows the pause", async () => {
    await withDaemon(async (c, client) => {
      const w = (await register(client, "worker", { auto: true })).session;
      const peer = (await register(client, "peer")).session;
      await main(["auto", "limit", "1", "worker"], c);
      for (const text of ["one", "two"]) {
        await client["message.send"]({
          sessionId: peer.id,
          to: "worker",
          kind: "text",
          body: { text },
        } as never);
        await client["turn.end"]({ sessionId: w.id });
      }
      c.stdout.length = 0;
      expect(await main(["status"], c)).toBe(0);
      expect(c.outText()).toMatch(/worker\s+cl\s+next turn\s+idle\s+paused by limit/);
      expect(c.errText()).toContain("Auto mode for worker is paused by limit.");
      expect(c.errText()).toContain("conveno auto resume worker");
      c.stdout.length = 0;
      expect(await main(["auto", "resume", "worker"], c)).toBe(0);
      expect(c.outText()).toContain("Auto mode for worker is on.");
    });
  });

  it("finds the session it runs in when no name is given", async () => {
    await withDaemon(
      async (c, client) => {
        await register(client, "here", { hostPid: 4321 });
        expect(await main(["auto", "on"], c)).toBe(0);
        expect(c.outText()).toContain("Auto mode for here is on.");
      },
      {
        ancestry: async () => ({
          entries: [{ pid: 99 }, { pid: 4321 }],
          pids: [99, 4321],
          hostPid: 99,
          complete: true,
        }),
      },
    );
  });

  it("asks for a session name outside a session, and rejects bad arguments", async () => {
    await withDaemon(async (c) => {
      expect(await main(["auto", "on"], c)).toBe(2);
      expect(c.errText()).toContain("conveno auto needs a session");
      expect(await main(["auto", "sideways"], c)).toBe(2);
      expect(await main(["auto", "on", "Bad Name"], c)).toBe(2);
      expect(await main(["auto", "on", "nobody"], c)).toBe(1);
    });
  });

  it("lists the sessions with their auto state without arguments", async () => {
    await withDaemon(async (c, client) => {
      await register(client, "worker", { auto: true });
      expect(await main(["auto"], c)).toBe(0);
      expect(c.outText()).toMatch(/worker\s+cl\s+next turn\s+idle\s+on/);
    });
  });
});

describe("conveno hook with a listener event", () => {
  it("passes the listener's exit code and stderr through and has no 2 s budget", async () => {
    const adapter = fakeAdapter({
      cli: "claude",
      listenEvents: ["Listen"],
      hook: async (event) =>
        event === "Listen"
          ? new Promise((r) => setTimeout(() => r({ stdout: "", stderr: "wake", exitCode: 2 }), 50))
          : { stdout: "", stderr: "ignored", exitCode: 2 },
    });
    await withDaemon(
      async (c) => {
        expect(await main(["hook", "claude", "Listen"], c)).toBe(2);
        expect(c.errText()).toBe("wake\n");
        c.stderr.length = 0;
        // An ordinary hook never writes to stderr and always exits 0.
        expect(await main(["hook", "claude", "Stop"], c)).toBe(0);
        expect(c.errText()).toBe("");
      },
      { adapters: [adapter], hookTimeoutMs: 10 },
    );
  });
});
