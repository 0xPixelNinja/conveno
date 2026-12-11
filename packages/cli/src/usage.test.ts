import { createUsage, readSettings, USAGE_NOTICE } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { FIXED_NOW, type TestCtx, testCtx } from "./test-utils.js";
import { noticeOnFirstRun } from "./usage.js";

let ctx: TestCtx;
afterEach(() => ctx.cleanup());

async function withUsage(env: Record<string, string> = {}): Promise<{ sent: number }> {
  ctx = await testCtx();
  const sent = { sent: 0 };
  const e = { ...env };
  Object.assign(ctx, {
    env: e,
    usage: createUsage({
      dataDir: ctx.dataDir,
      env: e,
      now: () => FIXED_NOW,
      version: "0.0.0",
      fetch: (async () => {
        sent.sent++;
        return new Response("");
      }) as unknown as typeof fetch,
    }),
  });
  return sent;
}

describe("terms line on a first run without setup", () => {
  it("prints once to stderr, records it, and sends nothing in that run", async () => {
    const sent = await withUsage();
    noticeOnFirstRun(ctx, "status");
    expect(ctx.errText()).toBe(`${USAGE_NOTICE}\n`);
    expect(readSettings(`${ctx.dataDir}/settings.json`).usageNoticeShown).toBeDefined();
    await ctx.usage?.send({ event: "uninstall", result: "ok" });
    expect(sent.sent).toBe(0);
    noticeOnFirstRun(ctx, "status");
    expect(ctx.stderr).toHaveLength(1);
  });

  it("stays quiet for hooks, and when usage data is off", async () => {
    await withUsage();
    noticeOnFirstRun(ctx, "hook");
    expect(ctx.stderr).toHaveLength(0);
    await ctx.cleanup();
    await withUsage({ DO_NOT_TRACK: "1" });
    noticeOnFirstRun(ctx, "status");
    expect(ctx.stderr).toHaveLength(0);
  });
});
