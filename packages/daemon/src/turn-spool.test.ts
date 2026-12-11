import { readdirSync } from "node:fs";
import { basename } from "node:path";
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
  const main = (await register(c, { name: "main", cli: "codex" })).session;
  const worker = (await register(c, { name: "w1", cli: "claude", resume: { nativeId: "conv-w" } }))
    .session;
  return { c, main, worker };
}

/** The `session.done` notices `sessionId` got: one each time the worker's turn really ended. */
const dones = async (c: RawClient, sessionId: string) =>
  (await c.call("message.inbox", { sessionId, unreadOnly: false })).messages.filter(
    (m) => bodyOf(m).event === "session.done",
  );

const statusOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", {})).sessions.find((s) => s.id === id)?.status;

/** Main sends a task, the worker's turn starts on it as a wake does, and main waits for it. */
async function busyOnTask(c: RawClient, mainId: string, workerId: string) {
  await c.call("message.send", {
    sessionId: mainId,
    to: "w1",
    kind: "text",
    body: { text: "Write release notes" },
  });
  await c.call("turn.wake", { sessionId: workerId, listenerId: "listener-aaaa" });
  await c.call("turn.start", { sessionId: workerId });
  expect(await statusOf(c, workerId)).toBe("busy");
  const watch = await c.call("session.notifyWhenDone", { sessionId: mainId, target: workerId });
  expect(watch.done).toBe(false);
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
  it("ends the turn and sets the session idle when the daemon answers again", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    expect(spool()).toBeDefined();
    h?.daemon.sweep();
    expect(await statusOf(c, worker.id)).toBe("idle");
    expect(await dones(c, main.id)).toHaveLength(1);
    // The file is gone: the next sweep does nothing more.
    h?.daemon.sweep();
    expect(await dones(c, main.id)).toHaveLength(1);
  });

  it("ends nothing twice when the original call had landed", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    spool();
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Notes are in RELEASE.md.",
      nativeTurnId: "p1",
    });
    h?.daemon.sweep();
    expect(await dones(c, main.id)).toHaveLength(1);
    expect(await statusOf(c, worker.id)).toBe("idle");
  });

  it("drops a turn end when a newer turn has started since", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    spool();
    (h as Harness).clock.ms += 5_000;
    await c.call("turn.start", { sessionId: worker.id, typed: true });
    h?.daemon.sweep();
    expect(await statusOf(c, worker.id)).toBe("busy");
    expect(await dones(c, main.id)).toHaveLength(0);
  });

  it("keeps a later turn's permission need when it replays after a restart", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    spool();
    // The next turn starts and asks before the sweep; the daemon restarts and forgets that start.
    (h as Harness).clock.ms += 5_000;
    await c.call("turn.start", { sessionId: worker.id, typed: true });
    await c.call("needs.set", {
      sessionId: worker.id,
      need: { kind: "permission", id: "cc-2", text: "Run npm test", answerable: "in-window" },
    });
    await (h as Harness).restart();
    const c2 = await (h as Harness).authed();
    h?.daemon.sweep();
    const row = (await c2.call("session.list", {})).sessions.find((s) => s.id === worker.id);
    expect(row?.needsYou?.map((n) => n.id)).toEqual(["cc-2"]);
  });

  it("keeps it until its session is back, and drops it once it is too old", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    spool({ nativeId: "someone-else" });
    h?.daemon.sweep();
    expect(await dones(c, main.id)).toHaveLength(0);
    (h as Harness).clock.ms += 16 * 60_000;
    h?.daemon.sweep();
    // Aged out: it is gone even though its session never showed up.
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(`${h?.dir}/turn-spool`)).toEqual([]);
  });

  it("never replays a turn end it took already over the task that came next", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    // The hook kept the end, the daemon took it, and the hook ran out of time before it could drop it.
    spool({ nativeTurnId: undefined });
    // The next task is waiting: the end hands it over and the same turn goes on (a Stop hook),
    // with no turn start and no wake.
    await c.call("message.send", {
      sessionId: main.id,
      to: "w1",
      kind: "text",
      body: { text: "Now the changelog" },
    });
    (h as Harness).clock.ms += 100;
    const end = await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: true,
      outcome: "completed",
      finalText: "Notes are in RELEASE.md.",
    });
    expect(end.messages.map((m) => bodyOf(m).text)).toEqual(["Now the changelog"]);
    h?.daemon.sweep();
    expect(await statusOf(c, worker.id)).toBe("busy");
    expect(await dones(c, main.id)).toHaveLength(0);
    expect(readdirSync(`${h?.dir}/turn-spool`)).toEqual([]);
  });

  it("removes the spool file the turn end names", async () => {
    const { c, main, worker } = await setup();
    await busyOnTask(c, main.id, worker.id);
    const file = spool() as string;
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Notes are in RELEASE.md.",
      nativeTurnId: "p1",
      spool: basename(file),
    });
    expect(readdirSync(`${h?.dir}/turn-spool`)).toEqual([]);
  });
});
