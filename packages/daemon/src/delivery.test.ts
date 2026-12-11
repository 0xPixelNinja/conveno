import { type Message, OWNER_SESSION_ID, RpcErrorCode } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

type Outcome = "queued" | "unknown" | "unsupported" | "failed";

async function setup(over = {}) {
  h = await startHarness({ autoLimits: { limit: 5, windowMs: 60_000 }, ...over });
  const c = await h.authed();
  const a = (await register(c, { name: "a" })).session;
  const b = (await register(c, { name: "b" })).session;
  return { c, a, b };
}

const send = async (c: RawClient, from: string, to: string, text = "do it") =>
  (await c.call("message.send", { sessionId: from, to, kind: "text", body: { text } })).message;

const stateOf = async (c: RawClient, from: string, id: string) =>
  (await c.call("message.status", { sessionId: from, ids: [id] })).statuses[0];

describe("delivery states", () => {
  it("goes stored, delivered, read", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    expect(await stateOf(c, a.id, m.id)).toMatchObject({ id: m.id, to: b.id, state: "stored" });
    await c.call("message.deliver", { sessionId: b.id });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("delivered");
    await c.call("message.ack", { sessionId: b.id, ids: [m.id] });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
    // A read message stays read whatever is reported later.
    expect(
      await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "unknown" }),
    ).toEqual({ updated: 0 });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
  });

  it("takes held, refused and unknown out of the queue and tells the sender", async () => {
    const { c, a, b } = await setup();
    const sender = await h?.authed();
    await sender?.call("events.subscribe", { sessionId: a.id });
    const held = await send(c, a.id, "b", "one");
    const refused = await send(c, a.id, "b", "two");
    const unknown = await send(c, a.id, "b", "three");
    await c.call("message.report", { sessionId: b.id, ids: [held.id], state: "held", detail: "x" });
    await c.call("message.report", { sessionId: b.id, ids: [refused.id], state: "refused" });
    await c.call("message.report", { sessionId: b.id, ids: [unknown.id], state: "unknown" });
    expect(await stateOf(c, a.id, held.id)).toMatchObject({ state: "held", detail: "x" });
    expect((await stateOf(c, a.id, refused.id))?.state).toBe("refused");
    expect((await stateOf(c, a.id, unknown.id))?.state).toBe("unknown");
    // Nothing is waiting any more.
    expect((await c.call("message.deliver", { sessionId: b.id })).messages).toEqual([]);
    const states = (await sender?.waitForEvents(3))
      ?.filter((e) => e.event === "message.state")
      .map((e) => (e.data as { state: string }).state);
    expect(states).toEqual(["held", "refused", "unknown"]);
  });

  it("never hands an unknown or refused message over again", async () => {
    const { c, a, b } = await setup();
    const m1 = await send(c, a.id, "b", "one");
    const m2 = await send(c, a.id, "b", "two");
    const m3 = await send(c, a.id, "b", "three");
    await c.call("message.deliver", { sessionId: b.id });
    await c.call("message.report", { sessionId: b.id, ids: [m1.id], state: "unknown" });
    await c.call("message.report", { sessionId: b.id, ids: [m2.id], state: "refused" });
    const r = await c.call("message.requeue", { sessionId: b.id, ids: [m1.id, m2.id, m3.id] });
    expect(r.requeued).toBe(1);
    const again = await c.call("message.deliver", { sessionId: b.id });
    expect(again.messages.map((m: Message) => m.id)).toEqual([m3.id]);
  });

  it("clears held once delivered, but a refusal is final", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "held" });
    await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "refused" });
    await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "delivered" });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("refused");
  });

  it("tells the sender when held becomes delivered, and never moves it back", async () => {
    const { c, a, b } = await setup();
    const sender = await h?.authed();
    await sender?.call("events.subscribe", { sessionId: a.id });
    const m = await send(c, a.id, "b");
    await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "held" });
    await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "delivered" });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
    // A late report of the same hand-over changes nothing.
    for (const late of ["held", "unknown", "refused"] as const) {
      const r = await c.call("message.report", { sessionId: b.id, ids: [m.id], state: late });
      expect(r).toEqual({ updated: 0 });
    }
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
    const states = (await sender?.waitForEvents(2))
      ?.filter((e) => e.event === "message.state")
      .map((e) => (e.data as { state: string }).state);
    expect(states).toEqual(["held", "delivered", "read"]);
  });

  it("only lists the caller's own messages, and the owner's only to the conveno command", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    expect((await c.call("message.status", { sessionId: b.id, ids: [m.id] })).statuses).toEqual([]);
    const own = await c.call("owner.send", { to: "b", text: "hi" });
    expect((await stateOf(c, OWNER_SESSION_ID, own.message.id))?.state).toBe("stored");
    const mcp = await h?.authed("mcp");
    const r = await mcp?.rpc("message.status", {
      sessionId: OWNER_SESSION_ID,
      ids: [own.message.id],
    });
    expect(r?.error?.code).toBe(RpcErrorCode.Unauthorized);
  });
});

describe("read once the turn that carried the message starts or ends", () => {
  it("a listener wake becomes read when its turn starts, without the inbox tool", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    const w = await c.call("turn.wake", { sessionId: b.id, listenerId: "listener-1" });
    expect(w.messages.map((x: Message) => x.id)).toEqual([m.id]);
    expect((await stateOf(c, a.id, m.id))?.state).toBe("delivered");
    await c.call("turn.start", { sessionId: b.id });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
  });

  it("a hook-framed message becomes read when the turn ends", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    await c.call("message.deliver", { sessionId: b.id });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("delivered");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
  });

  it("a wake whose turn ends without a start hook becomes read at the end", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    await c.call("turn.wake", { sessionId: b.id, listenerId: "listener-1" });
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
  });

  it("an adapter's delivered report is read, and the sender is told", async () => {
    const { c, a, b } = await setup();
    const sender = await h?.authed();
    await sender?.call("events.subscribe", { sessionId: a.id });
    const m = await send(c, a.id, "b");
    await c.call("message.report", { sessionId: b.id, ids: [m.id], state: "delivered" });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
    const states = (await sender?.waitForEvents(2))
      ?.filter((e) => e.event === "message.state")
      .map((e) => (e.data as { state: string }).state);
    expect(states).toEqual(["delivered", "read"]);
  });

  it("an interrupted turn, held, refused, unknown and queued messages are not read", async () => {
    const { c, a, b } = await setup();
    const held = await send(c, a.id, "b", "1");
    const refused = await send(c, a.id, "b", "2");
    const unknown = await send(c, a.id, "b", "3");
    await c.call("message.report", { sessionId: b.id, ids: [held.id], state: "held" });
    await c.call("message.report", { sessionId: b.id, ids: [refused.id], state: "refused" });
    await c.call("message.report", { sessionId: b.id, ids: [unknown.id], state: "unknown" });
    const queued = await send(c, a.id, "b", "4");
    const handed = await send(c, a.id, "b", "5");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false, interrupted: true });
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    const states = [];
    for (const m of [held, refused, unknown, queued, handed]) {
      states.push((await stateOf(c, a.id, m.id))?.state);
    }
    expect(states).toEqual(["held", "refused", "unknown", "stored", "stored"]);
  });

  it("an interrupted turn keeps a delivered wake unread", async () => {
    const { c, a, b } = await setup();
    const m = await send(c, a.id, "b");
    await c.call("message.deliver", { sessionId: b.id });
    await c.call("turn.end", { sessionId: b.id, allowContinue: false, interrupted: true });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("delivered");
  });
});

describe("daemon wake outcomes", () => {
  function waker(outcome: Outcome) {
    return { codex: async () => outcome };
  }
  async function codex(outcome: Outcome) {
    const s = await setup({ wakers: waker(outcome) });
    const cx = (await register(s.c, { name: "cx", cli: "codex" })).session;
    await s.c.call("session.setNative", { sessionId: cx.id, nativeId: "thread-1" });
    return { ...s, cx };
  }

  it("marks a queued wake held until the turn starts", async () => {
    const { c, a, cx } = await codex("queued");
    const m = await send(c, a.id, "cx");
    await expect.poll(async () => (await stateOf(c, a.id, m.id))?.state).toBe("held");
    await c.call("turn.start", { sessionId: cx.id });
    expect((await stateOf(c, a.id, m.id))?.state).toBe("read");
  });

  it("marks a wake that did not answer unknown, for good", async () => {
    const { c, a, cx } = await codex("unknown");
    const m = await send(c, a.id, "cx");
    await expect.poll(async () => (await stateOf(c, a.id, m.id))?.state).toBe("unknown");
    expect((await c.call("message.requeue", { sessionId: cx.id, ids: [m.id] })).requeued).toBe(0);
  });
});
