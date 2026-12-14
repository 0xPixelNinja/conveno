import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ctx } from "../../ctx.js";
import { type TestCtx, testCtx } from "../../test-utils.js";
import { createHomeDeps } from "./deps.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

/** A daemon that answers until shut down and comes back when a connect may start it. */
function fakeDaemon(calls: string[], hold: (c: TestCtx) => boolean, ref: { c?: TestCtx }) {
  let alive = true;
  return (async (o: { autoStart?: boolean }) => {
    if (!alive) {
      if (o.autoStart === false) throw new Error("ECONNREFUSED");
      calls.push(`start(hold ${ref.c && hold(ref.c) ? "on" : "off"})`);
      alive = true;
    }
    return {
      close: async () => undefined,
      "daemon.shutdown": async () => {
        calls.push(`shutdown(hold ${ref.c && hold(ref.c) ? "on" : "off"})`);
        alive = false;
        return { ok: true };
      },
    };
  }) as unknown as Ctx["connect"];
}

const held = (c: TestCtx) => existsSync(join(c.dataDir, "stopped"));

async function make() {
  const calls: string[] = [];
  const ref: { c?: TestCtx } = {};
  const c = await testCtx({ interactive: false, connect: fakeDaemon(calls, held, ref) });
  ref.c = c;
  ctxs.push(c);
  return { c, calls };
}

describe("the app's service actions and the stopped hold", () => {
  it("Stop holds, before the daemon goes down", async () => {
    const { c, calls } = await make();
    await createHomeDeps(c).stopService();
    expect(calls).toEqual(["shutdown(hold on)"]);
    expect(held(c)).toBe(true);
  });

  it("Start releases the hold, then starts", async () => {
    const { c, calls } = await make();
    await createHomeDeps(c).stopService();
    await createHomeDeps(c).startService();
    expect(held(c)).toBe(false);
    expect(calls).toEqual(["shutdown(hold on)", "start(hold off)"]);
  });

  it("Restart from a stopped service releases the hold and leaves none", async () => {
    const { c, calls } = await make();
    writeFileSync(join(c.dataDir, "stopped"), "");
    await createHomeDeps(c).restartService();
    expect(held(c)).toBe(false);
    expect(calls).toEqual(["shutdown(hold off)", "start(hold off)"]);
  });
});
