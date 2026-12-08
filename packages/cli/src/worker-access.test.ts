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
  it("defaults to full, no questions", async () => {
    const c = await make();
    expect(readWorkerAccess(c)).toEqual({ access: "full", unanswered: "deny", waitSec: 1800 });
    expect(workerAccessLine(c)).toBe("Helpers: everything, no questions");
  });

  it("says what is saved, and that full asks nothing", async () => {
    const c = await make();
    saveWorkerAccess(c, { access: "read", unanswered: "allow", waitSec: 300 });
    expect(workerAccessLine(c)).toBe(
      "Helpers: read only · a question waits 5 min, then it is allowed",
    );
    saveWorkerAccess(c, { access: "full" });
    expect(workerAccessLine(c)).toBe("Helpers: everything, no questions");
  });

  it("saves and says 'until you answer' (0 seconds)", async () => {
    const c = await make();
    saveWorkerAccess(c, { access: "read", unanswered: "allow", waitSec: 0 });
    expect(readWorkerAccess(c).waitSec).toBe(0);
    expect(workerAccessLine(c)).toBe("Helpers: read only · a question waits until you answer");
  });

  it("is one quiet line in conveno doctor", async () => {
    const c = await make();
    writeSettings(dataPaths(c.platform, c.dataDir).settings, {
      workerAccess: "read",
      workerAskTimeoutSec: 60,
    });
    await main(["doctor"], c);
    expect(c.outText()).toContain("Helpers: read only · a question waits 1 min, then it is denied");
  });
});
