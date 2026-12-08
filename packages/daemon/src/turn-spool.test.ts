import { spoolTurnEnd } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

async function setup() {
  h = await startHarness();
  const c = await h.authed();
  const lead = (await register(c, { name: "main", cli: "codex" })).session;
  await c.call("orchestrator.claim", { sessionId: lead.id });
  const worker = (await register(c, { name: "w1", cli: "claude", resume: { nativeId: "conv-w" } }))
    .session;
  return { c, lead, worker };
}

const results = async (c: RawClient, sessionId: string) =>
  (await c.call("message.inbox", { sessionId, unreadOnly: false })).messages.filter(
    (m) => m.result !== undefined,
  );

const statusOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", {})).sessions.find((s) => s.id === id)?.status;

/** The lead sends a task and the worker's turn starts on it, as a wake does. */
async function busyOnTask(c: RawClient, leadId: string, workerId: string) {
  await c.call("message.send", {
    sessionId: leadId,
    to: "w1",
    kind: "text",
    body: { text: "Write release notes" },
  });
  await c.call("turn.wake", { sessionId: workerId, listenerId: "listener-aaaa" });
  await c.call("turn.start", { sessionId: workerId });
  expect(await statusOf(c, workerId)).toBe("busy");
}

const spool = (over: Record<string, unknown> = {}) =>
  spoolTurnEnd(
    (h as Harness).dir,
    "claude",
    {
      nativeId: "conv-w",
      outcome: "completed",
      finalText: "Notes are in RELEASE.md.",
      nativeTurnId: "p1",
      ...over,
    },
    (h as Harness).clock.ms,
  );

describe("turn end spool replay", () => {
  it("posts the result and sets the session idle when the daemon answers again", async () => {
    const { c, lead, worker } = await setup();
    await busyOnTask(c, lead.id, worker.id);
    expect(spool()).toBeDefined();
    h?.daemon.sweep();
    expect(await statusOf(c, worker.id)).toBe("idle");
    const got = await results(c, lead.id);
    expect(got).toHaveLength(1);
    expect(bodyOf(got[0]).text).toBe("Notes are in RELEASE.md.");
    // The file is gone: the next sweep posts nothing more.
    h?.daemon.sweep();
    expect(await results(c, lead.id)).toHaveLength(1);
  });

  it("posts nothing twice when the original call had landed", async () => {
    const { c, lead, worker } = await setup();
    await busyOnTask(c, lead.id, worker.id);
    spool();
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Notes are in RELEASE.md.",
      nativeTurnId: "p1",
    });
    h?.daemon.sweep();
    expect(await results(c, lead.id)).toHaveLength(1);
    expect(await statusOf(c, worker.id)).toBe("idle");
  });

  it("drops a turn end when a newer turn has started since", async () => {
    const { c, lead, worker } = await setup();
    await busyOnTask(c, lead.id, worker.id);
    spool();
    (h as Harness).clock.ms += 5_000;
    await c.call("turn.start", { sessionId: worker.id, typed: true });
    h?.daemon.sweep();
    expect(await statusOf(c, worker.id)).toBe("busy");
    expect(await results(c, lead.id)).toHaveLength(0);
  });

  it("keeps it until its session is back, and drops it once it is too old", async () => {
    const { c, lead, worker } = await setup();
    await busyOnTask(c, lead.id, worker.id);
    spool({ nativeId: "someone-else" });
    h?.daemon.sweep();
    expect(await results(c, lead.id)).toHaveLength(0);
    (h as Harness).clock.ms += 16 * 60_000;
    h?.daemon.sweep();
    // Aged out: it is gone even though its session never showed up.
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(`${h?.dir}/turn-spool`)).toEqual([]);
  });
});
