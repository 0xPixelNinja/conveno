import { dataPaths, writeSettings } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";
import { readWorkerAccess, saveWorkerAccess, workerAccessLine } from "./worker-access.js";

const ctxs: TestCtx[] = [];
const make = async () => {
  const c = await testCtx({});
  ctxs.push(c);
  return c;
};
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

describe("worker access", () => {
  it("defaults to edit, ask for 2 min, then deny", async () => {
    const c = await make();
    expect(readWorkerAccess(c)).toEqual({ access: "edit", unanswered: "deny", waitSec: 120 });
    expect(workerAccessLine(c)).toBe("Workers: edit · asks wait 2 min, then deny");
  });

  it("says what is saved, and that full asks nothing", async () => {
    const c = await make();
    saveWorkerAccess(c, { access: "read", unanswered: "allow", waitSec: 300 });
    expect(workerAccessLine(c)).toBe("Workers: read · asks wait 5 min, then allow");
    saveWorkerAccess(c, { access: "full" });
    expect(workerAccessLine(c)).toBe("Workers: full · no questions");
  });

  it("is one quiet line in conveno doctor", async () => {
    const c = await make();
    writeSettings(dataPaths(c.platform, c.dataDir).settings, {
      workerAccess: "read",
      workerAskTimeoutSec: 60,
    });
    await main(["doctor"], c);
    expect(c.outText()).toContain("Workers: read · asks wait 1 min, then deny");
  });
});
