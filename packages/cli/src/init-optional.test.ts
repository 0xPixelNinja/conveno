import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { activeTiers, inspect } from "./doctor.js";
import { main } from "./main.js";
import {
  OPTION_ID,
  OPTION_QUESTION,
  optionalAdapter,
  type TestCtx,
  testCtx,
} from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

async function make(over: Parameters<typeof testCtx>[0] = {}, adapterOver = {}) {
  const c = await testCtx(over);
  ctxs.push(c);
  const dir = join(c.home, "cfg");
  await mkdir(dir, { recursive: true });
  c.adapters = [optionalAdapter(dir, adapterOver)];
  return { c, base: join(dir, "base.txt"), extra: join(dir, "extra.txt") };
}

describe("init: optional setups", () => {
  it("asks the question as yes/no with default no, and a no leaves the part out", async () => {
    const asked: [string, boolean][] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q, d) => {
        asked.push([q, d]);
        return q !== OPTION_QUESTION;
      },
    });
    expect(await main(["init"], c)).toBe(0);
    expect(asked[0]).toEqual([OPTION_QUESTION, false]);
    expect(existsSync(base)).toBe(true);
    expect(existsSync(extra)).toBe(false);
  });

  it("a yes passes the id to plan and writes the part", async () => {
    const { c, extra } = await make({
      interactive: true,
      confirm: async () => true,
    });
    expect(await main(["init"], c)).toBe(0);
    expect(existsSync(extra)).toBe(true);
  });

  it("--yes answers no without asking", async () => {
    const asked: string[] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(asked).not.toContain(OPTION_QUESTION);
    expect(existsSync(base)).toBe(true);
    expect(existsSync(extra)).toBe(false);
  });

  it("--yes --accept <id> says yes without a terminal", async () => {
    const { c, extra } = await make();
    expect(await main(["init", "--yes", "--accept", OPTION_ID], c)).toBe(0);
    expect(existsSync(extra)).toBe(true);
  });

  it("rejects an unknown --accept id with exit 2 and writes nothing", async () => {
    const { c, base } = await make();
    expect(await main(["init", "--yes", "--accept", "nope"], c)).toBe(2);
    expect(c.errText()).toContain('Unknown option "nope"');
    expect(existsSync(base)).toBe(false);
  });

  it("does not ask for a part that is already on", async () => {
    const asked: string[] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    await writeFile(extra, "on\n");
    await writeFile(base, "on\n");
    expect(await main(["init"], c)).toBe(0);
    expect(asked).toEqual([]);
    expect(c.outText()).toContain("already set up");
  });

  it("--dry-run shows what a yes would change, asks nothing and writes nothing", async () => {
    const asked: string[] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(await main(["init", "--dry-run"], c)).toBe(0);
    expect(asked).toEqual([]);
    const out = c.outText();
    expect(out).toContain(OPTION_QUESTION);
    expect(out).toContain(`--accept ${OPTION_ID}`);
    expect(out).toContain("Extra part");
    expect(existsSync(base)).toBe(false);
    expect(existsSync(extra)).toBe(false);
  });

  it("--dry-run still shows the question when everything else is set up", async () => {
    const { c, base } = await make();
    await writeFile(base, "on\n");
    expect(await main(["init", "--dry-run"], c)).toBe(0);
    expect(c.outText()).toContain("Extra part");
  });

  it("shows --accept in init --help", async () => {
    const { c } = await make();
    expect(await main(["init", "--help"], c)).toBe(0);
    expect(c.outText()).toContain("--accept <ids>");
  });
});

describe("doctor: optional setups", () => {
  it("reports idle wake only while the optional part is on", async () => {
    const { c, base, extra } = await make();
    await writeFile(base, "on\n");
    const off = await inspect(c, c.adapters[0] as never);
    expect(activeTiers(off)).not.toContain("idle wake");
    await writeFile(extra, "on\n");
    const on = await inspect(c, c.adapters[0] as never);
    expect(activeTiers(on)).toContain("idle wake");
  });

  it("prints doctorNotes for the CLI", async () => {
    const { c } = await make({}, { doctorNotes: async () => ["Asks once to approve it."] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain("Fake Copilot: Asks once to approve it.");
  });
});
