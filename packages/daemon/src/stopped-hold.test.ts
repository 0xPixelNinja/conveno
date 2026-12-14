import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

describe("the stopped hold", () => {
  it("is removed when the daemon starts: any start that got past it is meant", async () => {
    h = await startHarness();
    const hold = join(h.dir, "stopped");
    writeFileSync(hold, "");
    await h.restart();
    expect(existsSync(hold)).toBe(false);
  });
});
