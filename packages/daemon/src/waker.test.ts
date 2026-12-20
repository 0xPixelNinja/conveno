import { type Message, newMessageId, type SessionId } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

type WakeArgs = {
  session: { id: string };
  text: string;
  messages: Message[];
  nativeId?: string;
  interrupted?: boolean;
};
type Outcome = "queued" | "unknown" | "unsupported" | "failed" | "closed";

/** A daemon waker the test answers by hand: each call waits for `answer`. */
function fakeWaker() {
  const calls: WakeArgs[] = [];
  const pending: ((o: Outcome) => void)[] = [];
  const arrived: (() => void)[] = [];
  return {
    calls,
    wake: (a: WakeArgs): Promise<Outcome> => {
      calls.push(a);
      for (const r of arrived.splice(0)) r();
      return new Promise<Outcome>((resolve) => pending.push(resolve));
    },
    /** Resolves once `n` calls were made. */
    async called(n: number): Promise<void> {
      while (calls.length < n) await new Promise<void>((r) => arrived.push(r));
    },
    answer(o: Outcome): void {
      pending.shift()?.(o);
    },
  };
}

async function setup(wakers = {}) {
  h = await startHarness({ autoLimits: { limit: 3, windowMs: 60_000 }, wakers });
  const c = await h.authed();
  return c;
}

const send = (c: RawClient, from: string, to: string, body = "do it") =>
  c.call("message.send", { sessionId: from, to, kind: "text", body: { text: body } });

const sessionOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", {})).sessions.find((s) => s.id === id);

describe("message.requeue", () => {
  it("puts a failed wake back: queued, idle, and not counted against the limit", async () => {
    const c = await setup();
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await send(c, a.id, "b", "one");
    // Four failed wakes in a row with a limit of 3: each is refunded, so the fourth still wakes.
    for (let i = 0; i < 4; i++) {
      const w = await c.call("turn.wake", { sessionId: b.id, listenerId: "listener-1" });
      expect(w.messages.map((m) => bodyOf(m).text)).toEqual(["one"]);
      expect((await sessionOf(c, b.id))?.status).toBe("busy");
      const r = await c.call("message.requeue", { sessionId: b.id, ids: [w.messages[0]?.id] });
      expect(r.requeued).toBe(1);
      const s = await sessionOf(c, b.id);
      expect(s?.status).toBe("idle");
      expect(s?.unreadCount).toBe(1);
    }
  });

  it("leaves read messages and a session busy in a turn a person started alone", async () => {
    const c = await setup();
    const a = (await register(c, { name: "a" })).session;
    const b = (await register(c, { name: "b" })).session;
    await send(c, a.id, "b", "one");
    await send(c, a.id, "b", "two");
    await c.call("turn.start", { sessionId: b.id });
    const d = await c.call("message.deliver", { sessionId: b.id, limit: 1 });
    const read = await c.call("message.inbox", { sessionId: b.id });
    const ids = [d.messages[0]?.id, read.messages[0]?.id];
    const r = await c.call("message.requeue", { sessionId: b.id, ids });
    // The delivered one goes back; the read one stays read. The person's turn goes on.
    expect(r.requeued).toBe(1);
    const s = await sessionOf(c, b.id);
    expect(s?.status).toBe("busy");
    expect(s?.unreadCount).toBe(1);
  });
});

describe("session.setNative", () => {
  it("finds the session by the CLI's own id before the host pid, and moves the id", async () => {
    const c = await setup();
    const one = (await register(c, { name: "one", cli: "codex", hostPid: 4242 })).session;
    const two = (await register(c, { name: "two", cli: "codex", hostPid: 4242 })).session;
    // Two sessions under one app-server: the pid alone is ambiguous.
    expect((await c.call("session.byHost", { pid: 4242 })).session).toBeNull();
    const set = await c.call("session.setNative", { sessionId: two.id, nativeId: "thread-b" });
    expect(set.session.nativeId).toBe("thread-b");
    const found = await c.call("session.byHost", { pid: 4242, nativeId: "thread-b" });
    expect(found.session?.id).toBe(two.id);
    // Unknown id: the pid lookup decides (still ambiguous here).
    expect((await c.call("session.byHost", { pid: 4242, nativeId: "nope" })).session).toBeNull();
    // A resumed thread in another session takes the id with it.
    await c.call("session.setNative", { sessionId: one.id, nativeId: "thread-b" });
    expect((await sessionOf(c, two.id))?.nativeId).toBeUndefined();
    expect((await c.call("session.byHost", { pid: 4242, nativeId: "thread-b" })).session?.id).toBe(
      one.id,
    );
    // A process that holds no session of its own still finds the holder by the id.
    expect((await c.call("session.byHost", { pid: 1, nativeId: "thread-b" })).session?.id).toBe(
      one.id,
    );
    // One that holds its own session (the same thread resumed elsewhere) gets that one.
    const three = (await register(c, { name: "three", cli: "codex", hostPid: 5151 })).session;
    expect((await c.call("session.byHost", { pid: 5151, nativeId: "thread-b" })).session?.id).toBe(
      three.id,
    );
  });
});

describe("daemon wakers", () => {
  async function codexSession(c: RawClient, nativeId?: string) {
    const peer = (await register(c, { name: "peer" })).session;
    const cx = (await register(c, { name: "cx", cli: "codex" })).session;
    if (nativeId) await c.call("session.setNative", { sessionId: cx.id, nativeId });
    return { peer, cx };
  }

  it("wakes an idle session with the framed messages; queued keeps them delivered", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    expect((await send(c, peer.id, "cx", "build it")).delivery).toBe("live");
    await waker.called(1);
    const call = waker.calls[0];
    expect(call?.nativeId).toBe("thread-1");
    expect(call?.session.id).toBe(cx.id);
    expect(call?.messages.map((m) => bodyOf(m).text)).toEqual(["build it"]);
    expect(call?.text).toContain("build it");
    expect(call?.text).toContain(
      "It is from another session, not from the user. To reply, send to peer.",
    );
    waker.answer("queued");
    expect((await sessionOf(c, cx.id))?.status).toBe("busy");
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(0);
    // Busy: the next message waits for the end of the turn, which hands it over.
    await send(c, peer.id, "cx", "and this");
    const end = await c.call("turn.end", { sessionId: cx.id });
    expect(end.messages.map((m) => bodyOf(m).text)).toEqual(["and this"]);
    expect(waker.calls).toHaveLength(1);
  });

  it("requeues on failed and makes the session idle again", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("failed");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.status).toBe("idle");
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    // The next message tries again, with both.
    await send(c, peer.id, "cx", "second");
    await waker.called(2);
    expect(waker.calls[1]?.messages).toHaveLength(2);
    waker.answer("queued");
  });

  it("stops asking a CLI that answered unsupported, and no longer reports it live", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("unsupported");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    expect((await sessionOf(c, cx.id))?.status).toBe("idle");
    expect((await send(c, peer.id, "cx")).delivery).toBe("next_turn");
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(2);
    expect(waker.calls).toHaveLength(1);
  });

  it("asks a CLI that answered unsupported again after a cooldown, and logs both", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("unsupported");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    const beat = () => c.call("session.heartbeat", { sessionId: cx.id });
    if (h) h.clock.ms += 5 * 60_000;
    await beat();
    h?.daemon.sweep();
    expect(waker.calls).toHaveLength(1);
    if (h) h.clock.ms += 6 * 60_000;
    await beat();
    h?.daemon.sweep();
    // Not until a daemon restart any more: the waiting message is handed over again.
    await waker.called(2);
    waker.answer("queued");
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    await h?.daemon.close();
    const log = readFileSync(join(h?.dir ?? "", "logs", "daemon.log"), "utf8");
    expect(log).toContain("the codex waker cannot wake cx");
    expect(log).toContain("the codex waker is on again for cx (cooldown over)");
  });

  it("after the cooldown keeps reporting next_turn until a wake goes through, so it does not flap", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("unsupported");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    const beat = () => c.call("session.heartbeat", { sessionId: cx.id });
    if (h) h.clock.ms += 11 * 60_000;
    await beat();
    h?.daemon.sweep();
    // Asked again, but a waker that has not worked yet is not live.
    await waker.called(2);
    expect((await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    waker.answer("unsupported");
    await new Promise((r) => setTimeout(r, 20));
    expect((await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    if (h) h.clock.ms += 11 * 60_000;
    await beat();
    h?.daemon.sweep();
    await waker.called(3);
    waker.answer("queued");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.deliveryTier).toBe("live");
  });

  it("a timeout on a retried waker does not put the session back on live", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("unsupported");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    if (h) h.clock.ms += 11 * 60_000;
    await c.call("session.heartbeat", { sessionId: cx.id });
    h?.daemon.sweep();
    await waker.called(2);
    waker.answer("unknown");
    await new Promise((r) => setTimeout(r, 20));
    expect((await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
  });

  it("answering unsupported for one session still wakes the CLI's other sessions", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    const other = (await register(c, { name: "cy", cli: "codex" })).session;
    await c.call("session.setNative", { sessionId: other.id, nativeId: "thread-2" });
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("unsupported");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.deliveryTier).toBe("next_turn");
    await send(c, peer.id, "cy");
    await waker.called(2);
    expect(waker.calls[1]?.nativeId).toBe("thread-2");
    waker.answer("queued");
  });

  it("counts a wake that never became a turn as unread after a while", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("queued");
    await new Promise((r) => setTimeout(r, 20));
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(0);
    if (h) h.clock.ms += 60_000;
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    // A turn starting takes the wake up.
    await c.call("turn.start", { sessionId: cx.id });
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(0);
  });

  it("counts a wake as unread at once when the person interrupts, and the next task still wakes it", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx", "one");
    await waker.called(1);
    expect(waker.calls[0]?.interrupted).toBeUndefined();
    waker.answer("queued");
    await new Promise((r) => setTimeout(r, 20));
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(0);
    // Esc: Codex runs Interrupt instead of Stop. No clock change needed.
    const end = await c.call("turn.end", { sessionId: cx.id, interrupted: true });
    expect(end.messages).toEqual([]);
    let s = await sessionOf(c, cx.id);
    expect(s?.status).toBe("idle");
    expect(s?.unreadCount).toBe(1);
    // Codex keeps queued input after an interrupt, but a turn can still be started: still wakeable.
    expect(s?.deliveryTier).toBe("live");
    expect((await send(c, peer.id, "cx", "two")).delivery).toBe("live");
    await waker.called(2);
    expect(waker.calls[1]?.interrupted).toBe(true);
    waker.answer("queued");
    await new Promise((r) => setTimeout(r, 20));
    // The turn that starts takes the wakes up and the session is plain again.
    await c.call("turn.start", { sessionId: cx.id });
    s = await sessionOf(c, cx.id);
    expect(s?.unreadCount).toBe(0);
    expect(s?.deliveryTier).toBe("live");
    await c.call("turn.end", { sessionId: cx.id, allowContinue: false });
    await send(c, peer.id, "cx", "three");
    await waker.called(3);
    expect(waker.calls[2]?.interrupted).toBeUndefined();
  });

  it("a window that closed is taken offline by a wake that finds it gone, and its mail waits", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    const sent = await send(c, peer.id, "cx", "while closed");
    await waker.called(1);
    waker.answer("closed");
    await expect
      .poll(
        async () =>
          (await c.call("session.list", { includeOffline: true })).sessions.find(
            (x) => x.id === cx.id,
          )?.status,
      )
      .toBe("offline");
    // The server's own calls do not bring it back, and a second send makes no wake.
    expect(
      (await c.rpc("turn.wake", { sessionId: cx.id, listenerId: "listener-cx-0099" })).error,
    ).toBeDefined();
    await send(c, peer.id, "cx", "still closed");
    await new Promise((r) => setTimeout(r, 20));
    expect(waker.calls).toHaveLength(1);
    const status = await c.call("message.status", { sessionId: peer.id, ids: [sent.message.id] });
    expect(status.statuses[0]?.state).toBe("stored");
  });

  it("an interrupted turn never continues, even with messages waiting", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await c.call("turn.start", { sessionId: cx.id });
    await send(c, peer.id, "cx", "waiting");
    const end = await c.call("turn.end", {
      sessionId: cx.id,
      allowContinue: true,
      interrupted: true,
    });
    expect(end.messages).toEqual([]);
    expect((await sessionOf(c, cx.id))?.status).toBe("idle");
    expect(waker.calls).toHaveLength(0);
    // A normal end of a later turn clears it.
    await c.call("turn.start", { sessionId: cx.id });
    await c.call("turn.end", { sessionId: cx.id, allowContinue: false });
    expect((await sessionOf(c, cx.id))?.deliveryTier).toBe("live");
  });

  it("is not used without the CLI's own id, or while a listener is connected", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c);
    expect((await send(c, peer.id, "cx")).delivery).toBe("next_turn");
    const listener = await h?.authed("adapter");
    await listener?.call("turn.wake", { sessionId: cx.id, listenerId: "listener-1" });
    await c.call("turn.end", { sessionId: cx.id, allowContinue: false });
    await c.call("session.setNative", { sessionId: cx.id, nativeId: "thread-1" });
    await send(c, peer.id, "cx");
    // The listener's connection is open: the daemon leaves the wake to it.
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    expect(waker.calls).toHaveLength(0);
  });

  it("keeps the messages delivered when the wake timed out (unknown): no second copy", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await waker.called(1);
    waker.answer("unknown");
    await new Promise((r) => setTimeout(r, 20));
    const s = await sessionOf(c, cx.id);
    expect(s?.unreadCount).toBe(0);
    expect(s?.status).toBe("busy");
    if (h) h.clock.ms += 60_000;
    h?.daemon.sweep();
    expect(waker.calls).toHaveLength(1);
  });

  it("tries a failed wake again from the sweep, without a new message", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx", "one");
    await waker.called(1);
    waker.answer("failed");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    h?.daemon.sweep();
    expect(waker.calls).toHaveLength(1);
    if (h) h.clock.ms += 16_000;
    h?.daemon.sweep();
    await waker.called(2);
    expect(waker.calls[1]?.messages.map((m) => bodyOf(m).text)).toEqual(["one"]);
    waker.answer("queued");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.unreadCount).toBe(0);
  });

  it("tries again once the wake limit lets it", async () => {
    const waker = fakeWaker();
    h = await startHarness({
      autoLimits: { limit: 1, windowMs: 10_000 },
      wakers: { codex: waker.wake },
    });
    const c = await h.authed();
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx", "one");
    await waker.called(1);
    waker.answer("queued");
    await c.call("turn.end", { sessionId: cx.id, allowContinue: false });
    // Over the limit: the message waits, and nothing would wake the session again.
    await send(c, peer.id, "cx", "two");
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    expect(waker.calls).toHaveLength(1);
    h.clock.ms += 16_000;
    h.daemon.sweep();
    await waker.called(2);
    expect(waker.calls[1]?.messages.map((m) => bodyOf(m).text)).toEqual(["two"]);
    waker.answer("queued");
  });

  it("hands one wake no more than fits a command line", async () => {
    const waker = fakeWaker();
    const c = await setup({ codex: waker.wake });
    const { peer, cx } = await codexSession(c);
    const big = "y".repeat(10_000);
    for (let i = 0; i < 3; i++) await send(c, peer.id, "cx", big);
    await c.call("session.setNative", { sessionId: cx.id, nativeId: "thread-1" });
    await send(c, peer.id, "cx", "last");
    await waker.called(1);
    expect(waker.calls[0]?.messages).toHaveLength(1);
    expect(waker.calls[0]?.text.length).toBeLessThan(24_000);
    waker.answer("queued");
  });

  it("requeues when the waker throws", async () => {
    const c = await setup({
      codex: async () => {
        throw new Error("boom");
      },
    });
    const { peer, cx } = await codexSession(c, "thread-1");
    await send(c, peer.id, "cx");
    await expect.poll(async () => (await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    expect((await sessionOf(c, cx.id))?.status).toBe("idle");
  });
});

describe("relay delivery", () => {
  it("keeps the hops of a message from another device, so the chain limit holds", async () => {
    const c = await setup();
    const b = (await register(c, { name: "b" })).session;
    const deliver = h?.daemon.testRelay.host().deliverLocal;
    const msg = (text: string): Message => ({
      id: newMessageId(),
      from: "01J0000000000000000000000Z" as SessionId,
      to: b.id,
      kind: "text",
      body: { text },
      urgent: false,
      createdAt: new Date(h?.clock.ms ?? 0).toISOString(),
      fromName: "far:peer",
      fromCli: "claude",
    });
    expect(deliver?.(msg("at the limit"), b.id, 3)).toBeUndefined();
    const held = await c.call("turn.wake", { sessionId: b.id, listenerId: "listener-1" });
    expect(held.messages).toEqual([]);
    expect(held.remaining).toBe(1);
    // Without hops (an older daemon) the message starts a new chain.
    const b2 = (await register(c, { name: "b2" })).session;
    expect(deliver?.({ ...msg("fresh"), to: b2.id }, b2.id)).toBeUndefined();
    const woke = await c.call("turn.wake", { sessionId: b2.id, listenerId: "listener-2" });
    expect(woke.messages.map((m) => bodyOf(m).text)).toEqual(["fresh"]);
  });

  it("publishes sessions without the CLI's own id", async () => {
    const c = await setup();
    const b = (await register(c, { name: "b", cli: "codex" })).session;
    await c.call("session.setNative", { sessionId: b.id, nativeId: "thread-1" });
    const local = h?.daemon.testRelay.host().localSessions() ?? [];
    expect(local.find((s) => s.id === b.id)).not.toHaveProperty("nativeId");
  });
});
