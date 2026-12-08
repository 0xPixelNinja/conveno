import { afterEach, describe, expect, it } from "vitest";
import { limitText, readLimits, saveLimits } from "./limits.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

describe("limits", () => {
  it("defaults to 300 turns an hour and 100 back and forth", async () => {
    const c = await testCtx({});
    ctxs.push(c);
    expect(readLimits(c)).toEqual({ turns: 300, hops: 100 });
  });

  it("saves both, including no limit, and reads them back", async () => {
    const c = await testCtx({});
    ctxs.push(c);
    saveLimits(c, { turns: 1000, hops: 0 });
    expect(readLimits(c)).toEqual({ turns: 1000, hops: 0 });
  });

  it("says 'No limit' for 0", () => {
    expect(limitText(0)).toBe("No limit");
    expect(limitText(100)).toBe("100");
  });
});
