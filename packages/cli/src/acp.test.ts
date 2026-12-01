import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawnRecordPath, writeSpawnRecord } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";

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
});
