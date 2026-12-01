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
  (await c.call("session.list", { includeOffline: true })).sessions.find((s) => s.id === id);

describe("auto mode defaults", () => {
  it("is off for a session a person opened and on for one Conveno spawned", async () => {
    const human = (await register(c, { name: "human" })).session;
    const spawned = (await register(c, { name: "spawned", spawnedBy: human.id })).session;
    const top = (await register(c, { name: "top", spawned: true })).session;
    const asked = (await register(c, { name: "asked", auto: true })).session;
    const declined = (await register(c, { name: "declined", spawnedBy: human.id, auto: false }))
      .session;
    expect([human.auto, spawned.auto, top.auto, asked.auto, declined.auto]).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });

  it("gives a session an ACP host registered the acp tier, inbox while auto mode is off", async () => {
    const peer = (await register(c, { name: "peer" })).session;
    const w = (await register(c, { name: "acp-w", cli: "codex", spawned: true, acp: true }))
      .session;
    expect(w).toMatchObject({ deliveryTier: "acp", auto: true });
    expect((await send(peer.id, "acp-w")).delivery).toBe("acp");
    await c.call("session.setAuto", { session: "acp-w", auto: false });
    expect((await send(peer.id, "acp-w")).delivery).toBe("inbox");
  });

  it("turns on when the orchestrator sends work, unless the owner chose a setting", async () => {
    const orch = (await register(c, { name: "orch" })).session;
    const worker = (await register(c, { name: "worker" })).session;
    const kept = (await register(c, { name: "kept" })).session;
    const peer = (await register(c, { name: "peer" })).session;
    await c.call("orchestrator.claim", { sessionId: orch.id });
    await c.call("session.setAuto", { session: "kept", auto: false });

    await send(peer.id, "worker", "not from the orchestrator");
    expect((await sessionOf(worker.id))?.auto).toBe(false);
    const sent = await send(orch.id, "worker");
    expect((await sessionOf(worker.id))?.auto).toBe(true);
    expect(sent.delivery).toBe("live");
    await send(orch.id, "kept");
    expect((await sessionOf(kept.id))?.auto).toBe(false);
  });

  it("reports the unread count on sessions", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await send(a.id, "b");
    await send(a.id, "b");
    expect((await sessionOf(b.id))?.unreadCount).toBe(2);
  });
});

describe("session.setAuto", () => {
  it("changes a session by name or id and fails for an unknown one", async () => {
    const a = (await register(c, { name: "a" })).session;
    expect((await c.call("session.setAuto", { session: "a", auto: true })).session.auto).toBe(true);
    expect((await c.call("session.setAuto", { session: a.id, auto: false })).session.auto).toBe(
      false,
    );
    const r = await c.rpc("session.setAuto", { session: "nobody", auto: true });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("means the online session when an offline one had the same name", async () => {
    const old = (await register(c, { name: "again" })).session;
    await c.call("session.unregister", { sessionId: old.id });
    const fresh = (await register(c, { name: "again" })).session;
    expect((await c.call("session.setAuto", { session: "again", auto: true })).session.id).toBe(
      fresh.id,
    );
    expect((await sessionOf(old.id))?.auto).toBe(false);
    expect((await sessionOf(fresh.id))?.auto).toBe(true);
  });
});

describe("turn.end", () => {
  it("continues an auto session with waiting messages and keeps it busy", async () => {
    const orch = (await register(c, { name: "orch" })).session;
    const w = (await register(c, { name: "w", auto: true })).session;
    await c.call("orchestrator.claim", { sessionId: orch.id });
    await c.call("turn.start", { sessionId: w.id });
    await send(orch.id, "w", "task one");
    const r = await c.call("turn.end", { sessionId: w.id });
    expect(r.messages.map((m) => bodyOf(m).text)).toEqual(["task one"]);
    expect(r.orchestrator).toBe(orch.id);
    expect(r.auto).toBe(true);
    expect((await sessionOf(w.id))?.status).toBe("busy");
    // Handed over means delivered: not again.
    const again = await c.call("turn.end", { sessionId: w.id });
    expect(again.messages).toEqual([]);
    expect((await sessionOf(w.id))?.status).toBe("idle");
  });

  it("never continues when auto mode is off; the messages stay for the next turn", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await c.call("turn.start", { sessionId: b.id });
    await send(a.id, "b");
    const r = await c.call("turn.end", { sessionId: b.id });
    expect(r.messages).toEqual([]);
    expect(r.auto).toBe(false);
    expect((await sessionOf(b.id))?.status).toBe("idle");
    expect((await c.call("message.deliver", { sessionId: b.id })).messages).toHaveLength(1);
  });

  it("does not continue with allowContinue false", async () => {
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b", auto: true })).session;
    await send(a.id, "b");
    const r = await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect(r.messages).toEqual([]);
    expect(r.remaining).toBe(1);
  });

  it("never wakes a session with its own messages or daemon notices", async () => {
    const a = (await register(c, { name: "a", auto: true })).session;
    await send(a.id, "a", "note to self");
    await c.call("orchestrator.claim", { sessionId: a.id }); // a system notice to a
    const r = await c.call("turn.end", { sessionId: a.id });
    expect(r.messages).toEqual([]);
    expect(r.remaining).toBe(2);
  });

  it("pauses at the limit, says so, and resumes only when asked", async () => {
    const a = (await register(c, { name: "a", auto: true })).session;
    const b = (await register(c, { name: "b" })).session;
    for (let i = 0; i < 3; i++) {
      await send(b.id, "a", `task ${i}`);
      expect((await c.call("turn.end", { sessionId: a.id })).messages).toHaveLength(1);
      h.clock.ms += 1_000;
    }
    await send(b.id, "a", "task 3");
    const tripped = await c.call("turn.end", { sessionId: a.id });
    expect(tripped.messages).toEqual([]);
    expect(tripped.pausedBy).toBe("limit");
    const s = await sessionOf(a.id);
    expect(s?.autoPausedBy).toBe("limit");
    expect(s?.auto).toBe(true);
    const next = (await c.call("message.deliver", { sessionId: a.id })).messages;
    const notice = next.find((m) => m.kind === "system");
    expect(bodyOf(notice).event).toBe("auto.paused");
    expect(String(bodyOf(notice).detail)).toContain("paused by limit");
    expect(String(bodyOf(notice).detail)).toContain("conveno auto resume a");
    // A typed prompt does not lift the pause.
    await c.call("turn.start", { sessionId: a.id });
    await send(b.id, "a", "task 4");
    expect((await c.call("turn.end", { sessionId: a.id })).pausedBy).toBe("limit");
    // Resume does.
    await c.call("session.setAuto", { session: "a", resume: true });
    expect((await sessionOf(a.id))?.autoPausedBy).toBeUndefined();
    await send(b.id, "a", "task 5");
    const resumed = (await c.call("turn.end", { sessionId: a.id })).messages;
    expect(resumed.map((m) => bodyOf(m).text)).toEqual(["task 4", "task 5"]);
  });

  it("takes a per-session limit", async () => {
    const a = (await register(c, { name: "a", auto: true })).session;
    const b = (await register(c, { name: "b" })).session;
    expect((await c.call("session.setAuto", { session: "a", limit: 1 })).session.autoLimit).toBe(1);
    await send(b.id, "a", "one");
    expect((await c.call("turn.end", { sessionId: a.id })).messages).toHaveLength(1);
    await send(b.id, "a", "two");
    expect((await c.call("turn.end", { sessionId: a.id })).pausedBy).toBe("limit");
    expect(
      (await c.call("session.setAuto", { session: "a", limit: null })).session.autoLimit,
    ).toBeUndefined();
  });

  it("counts a chain of automatic turns across sessions against the same limit", async () => {
    const a = (await register(c, { name: "a", auto: true })).session;
    const b = (await register(c, { name: "b", auto: true })).session;
    const d = (await register(c, { name: "d", auto: true })).session;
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
        expect(r.pausedBy).toBe("limit");
        // Each session took only one automatic turn: the chain, not the window, stopped it.
        expect((await sessionOf(me.id))?.autoPausedBy).toBe("limit");
        expect(me.id).toBe(b.id);
        break;
      }
      turns++;
      await send(me.id, next.name, `pong ${turns}`);
      expect(turns).toBeLessThan(10);
    }
    expect(turns).toBe(3);
    // A typed prompt does not lift it; resume does, and the waiting message starts a new chain.
    await c.call("turn.start", { sessionId: b.id });
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await sessionOf(b.id))?.autoPausedBy).toBe("limit");
    await c.call("session.setAuto", { session: "b", resume: true });
    const resumed = await c.call("turn.end", { sessionId: b.id });
    expect(resumed.messages.map((m) => bodyOf(m).text)).toEqual(["pong 3"]);
  });

  it("lets the window slide: continuations older than the window do not count", async () => {
    const a = (await register(c, { name: "a", auto: true })).session;
    const b = (await register(c, { name: "b" })).session;
    for (let i = 0; i < 6; i++) {
      await send(b.id, "a", `t${i}`);
      expect((await c.call("turn.end", { sessionId: a.id })).messages).toHaveLength(1);
      h.clock.ms += 30_000;
    }
    expect((await sessionOf(a.id))?.autoPausedBy).toBeUndefined();
  });

  it("refuses an offline session", async () => {
    const a = (await register(c, { name: "a" })).session;
    await c.call("session.unregister", { sessionId: a.id });
    expect((await c.rpc("turn.end", { sessionId: a.id })).error?.code).toBe(RpcErrorCode.NotFound);
  });
});

describe("turn.wake", () => {
  it("wakes an idle auto session, not a busy one", async () => {
    const a = (await register(c, { name: "a" })).session;
    const w = (await register(c, { name: "w", auto: true })).session;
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
    const w = (await register(c, { name: "w", auto: true })).session;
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

  it("supersedes an older listener and tells it through an event", async () => {
    const w = (await register(c, { name: "w", auto: true })).session;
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

describe("orchestrator resume", () => {
  /** Pause `w` by its limit of 1 with two tasks from the orchestrator. */
  async function pauseWorker(orch: { id: string }, w: { id: string }) {
    await send(orch.id, "w", "one");
    await c.call("turn.end", { sessionId: w.id });
    await send(orch.id, "w", "two");
    expect((await c.call("turn.end", { sessionId: w.id })).pausedBy).toBe("limit");
  }

  it("lets only the orchestrator resume a paused session, and change nothing else", async () => {
    const orch = (await register(c, { name: "orch" })).session;
    const w = (await register(c, { name: "w", auto: true })).session;
    const peer = (await register(c, { name: "peer" })).session;
    await c.call("orchestrator.claim", { sessionId: orch.id });
    await c.call("session.setAuto", { session: "w", limit: 1 });
    const early = await c.rpc("session.setAuto", {
      session: "w",
      resume: true,
      sessionId: orch.id,
    });
    expect(early.error?.message).toContain("is not paused");
    await pauseWorker(orch, w);

    const byPeer = await c.rpc("session.setAuto", {
      session: "w",
      resume: true,
      sessionId: peer.id,
    });
    expect(byPeer.error?.code).toBe(RpcErrorCode.PermissionRequired);
    const offByOrch = await c.rpc("session.setAuto", {
      session: "w",
      auto: false,
      sessionId: orch.id,
    });
    expect(offByOrch.error?.code).toBe(RpcErrorCode.PermissionRequired);
    const ok = await c.call("session.setAuto", { session: "w", resume: true, sessionId: orch.id });
    expect(ok.session.autoPausedBy).toBeUndefined();
  });

  it("lets the orchestrator resume a session once per window; the owner any time", async () => {
    const orch = (await register(c, { name: "orch" })).session;
    const w = (await register(c, { name: "w", auto: true })).session;
    await c.call("orchestrator.claim", { sessionId: orch.id });
    await c.call("session.setAuto", { session: "w", limit: 1 });
    await pauseWorker(orch, w);
    await c.call("session.setAuto", { session: "w", resume: true, sessionId: orch.id });
    // "two" runs now, then the next task pauses it again.
    expect((await c.call("turn.end", { sessionId: w.id })).messages).toHaveLength(1);
    await send(orch.id, "w", "three");
    expect((await c.call("turn.end", { sessionId: w.id })).pausedBy).toBe("limit");

    const again = await c.rpc("session.setAuto", {
      session: "w",
      resume: true,
      sessionId: orch.id,
    });
    expect(again.error?.code).toBe(RpcErrorCode.PermissionRequired);
    expect(again.error?.message).toContain("conveno auto resume w");
    h.clock.ms += 60_000;
    const later = await c.call("session.setAuto", {
      session: "w",
      resume: true,
      sessionId: orch.id,
    });
    expect(later.session.autoPausedBy).toBeUndefined();

    await send(orch.id, "w", "four");
    await c.call("turn.end", { sessionId: w.id });
    await send(orch.id, "w", "five");
    expect((await c.call("turn.end", { sessionId: w.id })).pausedBy).toBe("limit");
    await c.call("session.setAuto", { session: "w", resume: true });
    expect((await sessionOf(w.id))?.autoPausedBy).toBeUndefined();
  });
});
