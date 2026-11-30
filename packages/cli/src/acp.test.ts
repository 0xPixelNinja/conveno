import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acpTurnsPath, spawnRecordPath, writeSpawnRecord } from "@conveno/core";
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
    headless: true,
    acp: true,
    pid: 999_999,
    ...over,
  });

describe("conveno spawn --acp: usage", () => {
  it("lists the ACP options", async () => {
    const c = await make();
    expect(await main(["spawn", "--help"], c)).toBe(0);
    for (const flag of ["--acp", "--allow", "--one-shot"]) expect(c.outText()).toContain(flag);
  });

  it("refuses --acp with --one-shot", async () => {
    const c = await make();
    expect(await main(["spawn", "opencode", "--acp", "--one-shot", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("not both");
  });
});

describe("conveno stop", () => {
  it("needs the name of a running worker", async () => {
    const c = await make();
    expect(await main(["stop"], c)).toBe(2);
    expect(await main(["stop", "nobody"], await make())).toBe(1);
  });

  it("leaves a worker in a terminal to the user", async () => {
    const c = await make();
    record(c, "vis", { headless: false, acp: undefined });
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

describe("conveno attach", () => {
  it("prints the recent turns of an ACP worker", async () => {
    const c = await make();
    record(c, "w2");
    const path = acpTurnsPath(c.dataDir, "w2");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(
      path,
      [
        { seq: 1, role: "user", text: "fix the test", at: "2026-11-27T14:00:00.000Z" },
        { seq: 2, role: "assistant", text: "Done.", at: "2026-11-27T14:00:05.000Z" },
      ]
        .map((e) => `${JSON.stringify(e)}\n`)
        .join(""),
    );
    expect(await main(["attach", "w2", "--no-follow", "--lines", "1"], c)).toBe(0);
    expect(c.outText()).toContain("Done.");
    expect(c.outText()).not.toContain("fix the test");
  });

  it("refuses a worker that is not driven over ACP", async () => {
    const c = await make();
    record(c, "h1", { acp: undefined });
    expect(await main(["attach", "h1", "--no-follow"], c)).toBe(1);
    expect(c.errText()).toContain("not driven over ACP");
  });
});
