import { RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
let tui: RawClient;
let adapter: RawClient;
/** Long waits go on their own connection: RawClient matches replies in order. */
let waiter: RawClient;
beforeEach(async () => {
  h = await startHarness();
  tui = await h.authed("cli");
  adapter = await h.authed("adapter");
  waiter = await h.authed("adapter");
});
afterEach(async () => {
  await h.stop();
});

const permission = {
  kind: "permission",
  text: "Run npm test in api",
  tool: "Bash",
  options: [
    { id: "ok", label: "Allow", effect: "allow_once" },
    { id: "no", label: "Deny", effect: "deny" },
  ],
  answerable: "here",
};

const sessionOf = async (id: string) =>
  (await tui.call("session.list", {})).sessions.find((s) => s.id === id);

async function worker() {
  return (await register(adapter, { name: "w", cli: "codex", spawned: true, acp: true })).session;
}

describe("needs you", () => {
  it("shows a need on the session until the person answers it, and hands the answer over", async () => {
    const w = await worker();
    await adapter.call("events.subscribe", { sessionId: w.id });
    const { need } = await adapter.call("needs.set", { sessionId: w.id, need: permission });
    expect(need.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(need.since).toBe(new Date(h.clock.ms).toISOString());
    expect((await sessionOf(w.id))?.needsYou).toEqual([need]);

    const waiting = waiter.call("needs.wait", { sessionId: w.id, id: need.id, timeoutMs: 60_000 });
    await tui.call("needs.answer", {
      sessionId: w.id,
      id: need.id,
      answer: { optionId: "ok" },
      via: "tui",
    });
    expect(await waiting).toMatchObject({ outcome: "answered", answer: { optionId: "ok" } });
    expect((await sessionOf(w.id))?.needsYou).toBeUndefined();
    await expect
      .poll(() => adapter.events.find((e) => e.event === "needs.answered"))
      .toMatchObject({ data: { sessionId: w.id, id: need.id, answer: { optionId: "ok" } } });
    // A wait that was cut off can ask again and still gets the answer.
    expect(
      await adapter.call("needs.wait", { sessionId: w.id, id: need.id, timeoutMs: 1 }),
    ).toMatchObject({ outcome: "answered" });
  });

  it("never takes an answer from a session's own connection", async () => {
    const w = await worker();
    const { need } = await adapter.call("needs.set", { sessionId: w.id, need: permission });
    const mcp = await h.authed("mcp");
    for (const c of [mcp, adapter]) {
      const r = await c.rpc("needs.answer", {
        sessionId: w.id,
        id: need.id,
        answer: { optionId: "ok" },
        via: "tui",
      });
      expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
    }
    expect((await sessionOf(w.id))?.needsYou).toHaveLength(1);
  });

  it("refuses answers Conveno cannot give", async () => {
    const w = await worker();
    const inWindow = (
      await adapter.call("needs.set", {
        sessionId: w.id,
        need: { kind: "question", text: "Which db?", answerable: "in-window" },
      })
    ).need;
    const r = await tui.rpc("needs.answer", {
      sessionId: w.id,
      id: inWindow.id,
      answer: { text: "staging" },
      via: "tui",
    });
    expect(r.error?.code).toBe(RpcErrorCode.Conflict);
    expect(r.error?.message).toContain("its own window");

    const perm = (await adapter.call("needs.set", { sessionId: w.id, need: permission })).need;
    const bad = async (answer: Record<string, unknown>) =>
      (await tui.rpc("needs.answer", { sessionId: w.id, id: perm.id, answer, via: "tui" })).error
        ?.code;
    expect(await bad({ optionId: "maybe" })).toBe(RpcErrorCode.InvalidParams);
    expect(await bad({ text: "sure" })).toBe(RpcErrorCode.InvalidParams);
    expect(await bad({ optionId: "no" })).toBeUndefined();
    expect(await bad({ optionId: "no" })).toBe(RpcErrorCode.NotFound);
  });

  it("takes a typed answer when the need allows it", async () => {
    const w = await worker();
    const q = (
      await adapter.call("needs.set", {
        sessionId: w.id,
        need: { kind: "question", text: "Which db?", allowText: true, answerable: "here" },
      })
    ).need;
    await tui.call("needs.answer", {
      sessionId: w.id,
      id: q.id,
      answer: { text: "staging" },
      via: "tui",
    });
    expect(await adapter.call("needs.wait", { sessionId: w.id, id: q.id, timeoutMs: 1 })).toEqual(
      expect.objectContaining({ outcome: "answered", answer: { text: "staging" } }),
    );
  });

  it("replaces a need set again under its id, keeping when it started", async () => {
    const w = await worker();
    const first = (
      await adapter.call("needs.set", { sessionId: w.id, need: { ...permission, id: "p1" } })
    ).need;
    h.clock.ms += 5_000;
    const again = (
      await adapter.call("needs.set", {
        sessionId: w.id,
        need: { ...permission, id: "p1", text: "Run npm test again" },
      })
    ).need;
    expect(again.since).toBe(first.since);
    expect((await sessionOf(w.id))?.needsYou?.map((n) => n.text)).toEqual(["Run npm test again"]);
  });

  it("limits how many needs a session can have open", async () => {
    const w = await worker();
    for (let i = 0; i < 8; i++) {
      await adapter.call("needs.set", { sessionId: w.id, need: { ...permission, id: `n${i}` } });
    }
    const r = await adapter.rpc("needs.set", { sessionId: w.id, need: permission });
    expect(r.error?.code).toBe(RpcErrorCode.LimitExceeded);
  });

  it("stops waiters when a need is cleared or the session leaves", async () => {
    const w = await worker();
    const a = (await adapter.call("needs.set", { sessionId: w.id, need: permission })).need;
    const b = (await adapter.call("needs.set", { sessionId: w.id, need: permission })).need;
    const waitA = waiter.call("needs.wait", { sessionId: w.id, id: a.id, timeoutMs: 60_000 });
    expect(await adapter.call("needs.clear", { sessionId: w.id, id: a.id })).toEqual({
      cleared: 1,
    });
    expect(await waitA).toEqual({ outcome: "cleared" });
    expect(await adapter.call("needs.clear", { sessionId: w.id, id: a.id })).toEqual({
      cleared: 0,
    });
    // Waiting on a need that is gone answers at once.
    expect(
      await adapter.call("needs.wait", { sessionId: w.id, id: a.id, timeoutMs: 60_000 }),
    ).toEqual({ outcome: "cleared" });
    const waitB = waiter.call("needs.wait", { sessionId: w.id, id: b.id, timeoutMs: 60_000 });
    await adapter.call("session.unregister", { sessionId: w.id });
    expect(await waitB).toEqual({ outcome: "cleared" });
  });

  it("times a wait out with nothing answered", async () => {
    const w = await worker();
    const n = (await adapter.call("needs.set", { sessionId: w.id, need: permission })).need;
    expect(await adapter.call("needs.wait", { sessionId: w.id, id: n.id, timeoutMs: 20 })).toEqual({
      outcome: "timeout",
    });
    expect((await sessionOf(w.id))?.needsYou).toHaveLength(1);
  });
});

describe("an adapter that sets a need again", () => {
  it("keeps the person's answer for the same request, and starts over for a new one", async () => {
    const h2 = h;
    const a = await h2.authed("adapter");
    const w = (await register(a, { name: "w2", cli: "opencode", spawned: true, acp: true }))
      .session;
    const q = { kind: "question", text: "Which db?", allowText: true, answerable: "here" };
    await a.call("needs.set", { sessionId: w.id, need: { ...q, id: "q1" } });
    await tui.call("needs.answer", {
      sessionId: w.id,
      id: "q1",
      answer: { text: "staging" },
      via: "tui",
    });
    // Reconnected and set the same question again: the answer stands and the row stays clear.
    await a.call("needs.set", { sessionId: w.id, need: { ...q, id: "q1" } });
    expect((await sessionOf(w.id))?.needsYou).toBeUndefined();
    expect(await a.call("needs.wait", { sessionId: w.id, id: "q1", timeoutMs: 1 })).toMatchObject({
      outcome: "answered",
      answer: { text: "staging" },
    });
    // A new question under the same id is asked afresh.
    await a.call("needs.set", { sessionId: w.id, need: { ...q, id: "q1", text: "Which branch?" } });
    expect((await sessionOf(w.id))?.needsYou?.map((n) => n.text)).toEqual(["Which branch?"]);
    expect(await a.call("needs.wait", { sessionId: w.id, id: "q1", timeoutMs: 1 })).toEqual({
      outcome: "timeout",
    });
  });
});
