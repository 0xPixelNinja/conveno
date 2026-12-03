import { existsSync } from "node:fs";
import { join } from "node:path";
import { connect } from "@conveno/client";
import { spawnRecordPath, writeSpawnRecord } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});
const make = async (over: Parameters<typeof testCtx>[0] = {}): Promise<TestCtx> => {
  const c = await testCtx(over);
  ctxs.push(c);
  return c;
};

const record = (c: TestCtx, name: string, over: Record<string, unknown> = {}) =>
  writeSpawnRecord(spawnRecordPath(c.dataDir, name), {
    name,
    cli: "opencode",
    startedAt: new Date().toISOString(),
    acp: true,
    pid: 999_999,
    ...over,
  });

describe("conveno stop", () => {
  it("needs the name of a running worker", async () => {
    const c = await make();
    expect(await main(["stop"], c)).toBe(2);
    expect(await main(["stop", "nobody"], await make())).toBe(1);
  });

  it("leaves a worker in a terminal to the user", async () => {
    const c = await make();
    record(c, "vis", { acp: undefined });
    expect(await main(["stop", "vis"], c)).toBe(1);
    expect(c.errText()).toContain("runs in a terminal");
  });

  it("asks an ACP worker's host to stop", async () => {
    // The host pid is not alive in the test context, so stop does not wait.
    const c = await make({ isAlive: () => false });
    record(c, "w1");
    expect(await main(["stop", "w1"], c)).toBe(0);
    expect(existsSync(join(c.dataDir, "spawn", "w1.stop"))).toBe(true);
    expect(c.outText()).toContain("Stopped w1");
  });

  it("finds a renamed worker by its new name and by the name it was spawned with", async () => {
    const c = await make({ isAlive: () => false });
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const { session } = await client["session.register"]({
        name: "w1",
        cli: "opencode",
        cwd: "/work/app",
      } as never);
      record(c, "w1", { sessionId: session.id });
      await client["session.rename"]({ sessionId: session.id, name: "planner" });
      expect(await main(["stop", "planner"], c)).toBe(0);
      expect(existsSync(join(c.dataDir, "spawn", "w1.stop"))).toBe(true);
      expect(c.outText()).toContain("Stopped planner");
      expect(await main(["stop", "w1"], c)).toBe(0);
    } finally {
      await client.close();
      await d.stop();
    }
  });

  it("never stops another worker through a live session's name that has no record", async () => {
    // "x" was spawned and renamed to "y"; a session not started here is now called "x".
    const c = await make({ isAlive: () => false });
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const reg = (name: string) =>
        client["session.register"]({ name, cli: "opencode", cwd: "/work/app" } as never);
      const y = (await reg("x")).session;
      record(c, "x", { sessionId: y.id });
      await client["session.rename"]({ sessionId: y.id, name: "y" });
      await reg("x");
      expect(await main(["stop", "x"], c)).toBe(1);
      expect(c.errText()).toContain("x is not a worker started here");
      expect(existsSync(join(c.dataDir, "spawn", "x.stop"))).toBe(false);
    } finally {
      await client.close();
      await d.stop();
    }
  });
});
