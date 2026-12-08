import { formatContinuation, formatHookContext } from "@conveno/core";
import { RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
let c: RawClient;
beforeEach(async () => {
  h = await startHarness({ autoLimits: { limit: 3, windowMs: 60_000 } });
  c = await h.authed();
});
afterEach(async () => {
  await h.stop();
});

const send = (from: string, to: string, body = "do it") =>
  c.call("message.send", { sessionId: from, to, kind: "text", body: { text: body } });

const sessionOf = async (id: string) =>
  (await c.call("session.list", {})).sessions.find((s) => s.id === id);

describe("delivery tier", () => {
  it("reports live only while something can wake the session, acp for an ACP host", async () => {
    const peer = (await register(c, { name: "peer" })).session;
    const w = (await register(c, { name: "claude-w" })).session;
    await register(c, { name: "codex-w", cli: "codex" });
    await register(c, { name: "acp-w", cli: "codex", spawned: true, acp: true });
    // No listener yet: the message waits for the next turn.
    expect((await send(peer.id, "claude-w")).delivery).toBe("next_turn");
    expect((await send(peer.id, "codex-w")).delivery).toBe("next_turn");
    expect((await send(peer.id, "acp-w")).delivery).toBe("acp");
    // A listener connects (and takes the two waiting messages): live while it stays connected.
    const listener = await h.authed("adapter");
    const woke = await listener.call("turn.wake", { sessionId: w.id, listenerId: "listener-1" });
    expect(woke.messages).toHaveLength(1);
    // Busy in the woken turn: its end-of-turn hook delivers, so still live.
    expect((await send(peer.id, "claude-w")).delivery).toBe("live");
    await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    expect((await sessionOf(w.id))?.deliveryTier).toBe("live");
    // The listener's connection closes and the session is idle: nothing wakes it now.
    listener.close();
    await listener.waitClosed();
    await expect.poll(async () => (await sessionOf(w.id))?.deliveryTier).toBe("next_turn");
    expect((await send(peer.id, "claude-w")).delivery).toBe("next_turn");
  });

  it("reports the unread count on sessions", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await send(a.id, "b");
    await send(a.id, "b");
    expect((await sessionOf(b.id))?.unreadCount).toBe(2);
  });
});

describe("turn.end", () => {
  it("continues a session with waiting messages and keeps it busy", async () => {
    const orch = (await register(c, { name: "orch" })).session;
    const w = (await register(c, { name: "w" })).session;
    await c.call("orchestrator.claim", { sessionId: orch.id });
    await c.call("turn.start", { sessionId: w.id });
    await send(orch.id, "w", "task one");
    const r = await c.call("turn.end", { sessionId: w.id });
    expect(r.messages.map((m) => bodyOf(m).text)).toEqual(["task one"]);
    expect(r.orchestrator).toBe(orch.id);
    expect((await sessionOf(w.id))?.status).toBe("busy");
    // Handed over means delivered: not again.
    const again = await c.call("turn.end", { sessionId: w.id });
    expect(again.messages).toEqual([]);
    expect((await sessionOf(w.id))?.status).toBe("idle");
  });

  it("does not continue with allowContinue false", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await send(a.id, "b");
    const r = await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect(r.messages).toEqual([]);
    expect(r.remaining).toBe(1);
  });

  it("never wakes a session with its own messages or daemon notices", async () => {
    const a = (await register(c, { name: "a" })).session;
    await send(a.id, "a", "note to self");
    await c.call("orchestrator.claim", { sessionId: a.id }); // a waking system notice to a
    await c.call("turn.end", { sessionId: a.id });
    const r = await c.call("turn.end", { sessionId: a.id });
    expect(r.messages).toEqual([]);
    expect(r.remaining).toBe(1);
  });

  it("stops at the rate limit, keeps the messages, and recovers when the window passes", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    for (let i = 0; i < 3; i++) {
      await send(b.id, "a", `task ${i}`);
      expect((await c.call("turn.end", { sessionId: a.id })).messages).toHaveLength(1);
      h.clock.ms += 1_000;
    }
    await send(b.id, "a", "task 3");
    const tripped = await c.call("turn.end", { sessionId: a.id });
    expect(tripped.messages).toEqual([]);
    expect(tripped.remaining).toBe(1);
    expect((await sessionOf(a.id))?.status).toBe("idle");
    // No notice and no pause: nothing to resume. The window slides and the same message goes out.
    h.clock.ms += 60_000;
    const later = await c.call("turn.end", { sessionId: a.id });
    expect(later.messages.map((m) => bodyOf(m).text)).toEqual(["task 3"]);
  });

  it("counts a chain of automatic turns across sessions against the same limit", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    const d = (await register(c, { name: "d" })).session;
    // A person starts it in a; then b, d and a answer each other in a circle.
    await c.call("turn.start", { sessionId: a.id });
    await send(a.id, "b", "ping");
    await c.call("turn.end", { sessionId: a.id });
    const ring = [b, d, a];
    let turns = 0;
    for (let i = 0; ; i++) {
      const me = ring[i % 3] as typeof a;
      const next = ring[(i + 1) % 3] as typeof a;
      const r = await c.call("turn.end", { sessionId: me.id });
      if (r.messages.length === 0) {
        // Each session took only one automatic turn: the chain, not the window, stopped it.
        expect(me.id).toBe(b.id);
        expect(r.remaining).toBe(1);
        break;
      }
      turns++;
      await send(me.id, next.name, `pong ${turns}`);
      expect(turns).toBeLessThan(10);
    }
    expect(turns).toBe(3);
    // The waiting message is never lost: a prompt a person types delivers it.
    await c.call("turn.start", { sessionId: b.id });
    const delivered = await c.call("message.deliver", { sessionId: b.id });
    expect(delivered.messages.map((m) => bodyOf(m).text)).toEqual(["pong 3"]);
  });

  it("lets the window slide: continuations older than the window do not count", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    for (let i = 0; i < 6; i++) {
      await send(b.id, "a", `t${i}`);
      expect((await c.call("turn.end", { sessionId: a.id })).messages).toHaveLength(1);
      h.clock.ms += 30_000;
    }
  });

  it("refuses an offline session", async () => {
    const a = (await register(c, { name: "a" })).session;
    await c.call("session.unregister", { sessionId: a.id });
    expect((await c.rpc("turn.end", { sessionId: a.id })).error?.code).toBe(RpcErrorCode.NotFound);
  });
});

describe("wakes that fire turn.start", () => {
  it("stops two sessions answering each other through woken turns that call turn.start", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    // A person starts it in a (codex queue then runs each wake as a prompt).
    await c.call("turn.start", { sessionId: a.id });
    await send(a.id, "b", "ping");
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    const ring = [b, a];
    let woken = 0;
    for (let i = 0; i < 20; i++) {
      const me = ring[i % 2] as typeof a;
      const other = ring[(i + 1) % 2] as typeof a;
      // Slow enough that only the hop limit, not the wake window, can stop the chain.
      h.clock.ms += 61_000;
      const r = await c.call("turn.wake", { sessionId: me.id, listenerId: `l-${me.id}` });
      if (r.messages.length === 0) break;
      woken++;
      // The woken turn reaches the CLI as a prompt, so its hook calls turn.start.
      await c.call("turn.start", { sessionId: me.id });
      await send(me.id, other.name, `pong ${woken}`);
      await c.call("turn.end", { sessionId: me.id, allowContinue: false });
    }
    expect(woken).toBeGreaterThan(0);
    expect(woken).toBeLessThan(10);
  });

  it("still resets the hops for a prompt a person types on an idle, un-woken session", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    const ring = [b, a];
    const run = async (): Promise<number> => {
      let woken = 0;
      for (let i = 0; i < 20; i++) {
        const me = ring[i % 2] as typeof a;
        const other = ring[(i + 1) % 2] as typeof a;
        h.clock.ms += 61_000;
        const r = await c.call("turn.wake", { sessionId: me.id, listenerId: `l-${me.id}` });
        if (r.messages.length === 0) break;
        woken++;
        await c.call("turn.start", { sessionId: me.id });
        await send(me.id, other.name, `pong ${woken}`);
        await c.call("turn.end", { sessionId: me.id, allowContinue: false });
      }
      return woken;
    };
    await c.call("turn.start", { sessionId: a.id });
    await send(a.id, "b", "ping");
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    const first = await run();
    expect(first).toBeGreaterThan(0);
    // The chain stopped at the limit. A person types in the idle, un-woken a: a new chain.
    h.clock.ms += 120_000;
    // The message that hit the limit is read by the person's prompt; its old hops go with it.
    await c.call("turn.start", { sessionId: a.id });
    await c.call("message.deliver", { sessionId: a.id });
    await c.call("message.deliver", { sessionId: b.id });
    await send(a.id, "b", "again");
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    expect(await run()).toBe(first);
  });
});

describe("turn.wake", () => {
  it("wakes an idle session, not a busy one", async () => {
    const a = (await register(c, { name: "a" })).session;
    const w = (await register(c, { name: "w" })).session;
    await c.call("turn.start", { sessionId: w.id });
    await send(a.id, "w");
    const busy = await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-1" });
    expect(busy.messages).toEqual([]);
    expect(busy.superseded).toBe(false);
    await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    const idle = await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-1" });
    expect(idle.messages).toHaveLength(1);
    expect((await sessionOf(w.id))?.status).toBe("busy");
  });

  it("marks the session busy when a wake hands out messages, and idle when its turn ends", async () => {
    const a = (await register(c, { name: "a" })).session;
    const w = (await register(c, { name: "w" })).session;
    const app = await h.authed();
    await app.call("events.subscribe", { sessionId: w.id, topics: ["session.updated"] });
    expect((await sessionOf(w.id))?.status).toBe("idle");
    // Nothing to hand out: stays idle.
    const none = await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-1" });
    expect(none.messages).toEqual([]);
    expect((await sessionOf(w.id))?.status).toBe("idle");
    await send(a.id, "w");
    const woke = await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-1" });
    expect(woke.messages).toHaveLength(1);
    // No prompt hook runs for a woken turn, so this is the only place the session becomes busy.
    expect((await sessionOf(w.id))?.status).toBe("busy");
    const events = app.events.filter(
      (e) => e.event === "session.updated" && e.data.session.status === "busy",
    );
    expect(events.length).toBeGreaterThan(0);
    await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    expect((await sessionOf(w.id))?.status).toBe("idle");
  });

  it("gives the wake back when the tool holds or refuses what it handed over", async () => {
    const a = (await register(c, { name: "a" })).session;
    const w = (await register(c, { name: "w" })).session;
    // The limit is 3 an hour: without the refund the fourth wake would be refused.
    for (let i = 0; i < 4; i++) {
      await send(a.id, "w", `try ${i}`);
      const woke = await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-1" });
      expect(woke.messages).toHaveLength(1);
      await c.call("message.report", {
        sessionId: w.id,
        ids: woke.messages.map((m) => m.id),
        state: i % 2 === 0 ? "held" : "refused",
      });
      await c.call("session.setStatus", { sessionId: w.id, status: "idle" });
    }
    expect((await sessionOf(w.id))?.wakeStopped).toBeUndefined();
  });

  it("supersedes an older listener and tells it through an event", async () => {
    const w = (await register(c, { name: "w" })).session;
    const old = await h.authed();
    await old.call("events.subscribe", { sessionId: w.id, topics: ["session.updated"] });
    await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-old" });
    await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-new" });
    const events = await old.waitForEvents(1);
    expect(events[0]?.event).toBe("session.updated");
    const r = await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-old" });
    expect(r.superseded).toBe(true);
    expect(
      (await c.call("turn.wake", { sessionId: w.id, listenerId: "listener-new" })).superseded,
    ).toBe(false);
  });
});

describe("maxChars", () => {
  const big = (n: number, ch: string) => ch.repeat(n);

  it("message.deliver hands only what fits once framed; the rest stays queued", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    for (const ch of ["x", "y", "z"]) await send(a.id, "b", big(3_000, ch));
    const d = await c.call("message.deliver", { sessionId: b.id, maxChars: 9_000 });
    expect(d.messages.length).toBe(2);
    expect(formatHookContext(d.messages).length).toBeLessThanOrEqual(9_000);
    expect(d.remaining).toBe(1);
    const rest = await c.call("message.deliver", { sessionId: b.id, maxChars: 9_000 });
    expect(rest.messages.map((m) => bodyOf(m).text)).toEqual([big(3_000, "z")]);
    // Without a budget the old behaviour holds: everything that fits a response.
    await send(a.id, "b", big(20_000, "w"));
    expect((await c.call("message.deliver", { sessionId: b.id })).messages).toHaveLength(1);
  });

  it("a message over the budget on its own stays queued and comes back as a cut preview", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await send(a.id, "b", big(30_000, "q"));
    const d = await c.call("message.deliver", { sessionId: b.id, maxChars: 9_000 });
    expect(d.messages).toHaveLength(1);
    const text = formatHookContext(d.messages);
    expect(text.length).toBeLessThanOrEqual(9_000);
    expect(text).toContain("30000 characters");
    expect(text).toContain("inbox tool");
    expect(d.remaining).toBe(1);
    // Still unread: the inbox shows it in full, and then it is gone from delivery.
    const inbox = await c.call("message.inbox", { sessionId: b.id });
    expect(inbox.messages.map((m) => bodyOf(m).text)).toEqual([big(30_000, "q")]);
    expect(
      (await c.call("message.deliver", { sessionId: b.id, maxChars: 9_000 })).messages,
    ).toEqual([]);
  });

  it("turn.end and turn.wake keep the continuation within the budget", async () => {
    const a = (await register(c, { name: "a" })).session;
    const w = (await register(c, { name: "w" })).session;
    for (const ch of ["x", "y", "z"]) await send(a.id, "w", big(4_000, ch));
    await c.call("turn.start", { sessionId: w.id });
    const r = await c.call("turn.end", { sessionId: w.id, maxChars: 9_000 });
    expect(r.messages.map((m) => bodyOf(m).text)).toEqual([big(4_000, "x"), big(4_000, "y")]);
    expect(formatContinuation(r.messages, r.orchestrator, r.remaining).length).toBeLessThanOrEqual(
      9_000,
    );
    expect(r.remaining).toBe(1);
    await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    await send(a.id, "w", big(30_000, "q"));
    const woke = await c.call("turn.wake", {
      sessionId: w.id,
      listenerId: "listener-1",
      maxChars: 2_000,
    });
    expect(woke.messages).toHaveLength(1);
    const text = formatContinuation(woke.messages, woke.orchestrator, woke.remaining);
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(woke.messages.map((m) => bodyOf(m).text).join("")).toContain("[conveno] Cut:");
    expect((await sessionOf(w.id))?.status).toBe("busy");
  });
});
