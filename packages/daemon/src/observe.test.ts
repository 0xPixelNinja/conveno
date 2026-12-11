import type { DaemonObserver, ObserverSink } from "@conveno/core";
import type { Message } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

type WakeArgs = { text: string; messages: Message[]; nativeId?: string; wakeId?: string };

/** An observer the test drives by hand through the sink the daemon gave it. */
function fakeObserver() {
  const o = {
    sink: undefined as ObserverSink | undefined,
    watched: [] as string[][],
    stopped: false,
    start(s: ObserverSink) {
      o.sink = s;
    },
    watch(ids: readonly string[]) {
      o.watched.push([...ids]);
    },
    async stop() {
      o.stopped = true;
    },
  };
  return o satisfies DaemonObserver;
}

async function setup(
  observer: DaemonObserver,
  wake?: (a: WakeArgs) => Promise<"queued" | "unknown">,
) {
  h = await startHarness({
    observers: { codex: observer },
    ...(wake ? { wakers: { codex: wake } } : {}),
  });
  return h.authed("cli");
}

const sessionOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", {})).sessions.find((s) => s.id === id);

async function codexSession(c: RawClient, nativeId: string) {
  const peer = (await register(c, { name: "peer" })).session;
  const cx = (await register(c, { name: "cx", cli: "codex" })).session;
  await c.call("session.setNative", { sessionId: cx.id, nativeId });
  return { peer, cx };
}

describe("observers", () => {
  it("tells the sender when Codex's folder path is too long for its background server", async () => {
    const c = await setup({ ...fakeObserver(), pathTooLong: () => true });
    const peer = (await register(c, { name: "peer" })).session;
    const cx = (await register(c, { name: "cx", cli: "codex" })).session;
    if (h) h.clock.ms += 10_000;
    const sent = await c.call("message.send", {
      sessionId: peer.id,
      to: cx.id,
      kind: "text",
      body: { text: "hi" },
    });
    expect(sent.deliveredTo).toMatchObject({ awaitsFirstMessage: true, pathTooLong: true });
  });

  it("watches the conversations of online sessions of its CLI, and stops on close", async () => {
    const o = fakeObserver();
    const c = await setup(o);
    expect(o.sink).toBeDefined();
    const { cx } = await codexSession(c, "thread-1");
    expect(o.watched.at(-1)).toEqual(["thread-1"]);
    await register(c, { name: "other", cli: "claude" });
    expect(o.watched.at(-1)).toEqual(["thread-1"]);
    const n = o.watched.length;
    await c.call("session.unregister", { sessionId: cx.id });
    expect(o.watched.at(-1)).toEqual([]);
    expect(o.watched.length).toBe(n + 1);
    await h?.stop();
    h = undefined;
    expect(o.stopped).toBe(true);
  });

  it("shows waiting in the window as needs only the window answers, and clears them", async () => {
    const o = fakeObserver();
    const c = await setup(o);
    const { cx } = await codexSession(c, "thread-1");
    o.sink?.thread({ nativeId: "thread-1", active: true, waitingOn: ["approval"] });
    let s = await sessionOf(c, cx.id);
    expect(s?.needsYou).toHaveLength(1);
    expect(s?.needsYou?.[0]).toMatchObject({
      id: "codex-approval",
      kind: "permission",
      answerable: "in-window",
      text: "Codex is waiting for your permission.",
    });
    // The person cannot answer it from Conveno.
    const r = await c.rpc("needs.answer", {
      sessionId: cx.id,
      id: "codex-approval",
      answer: { text: "yes" },
      via: "tui",
    });
    expect(r.error?.message).toMatch(/own window/);
    // Same state again changes nothing; a question joins; answering in the window clears both.
    o.sink?.thread({ nativeId: "thread-1", active: true, waitingOn: ["approval", "question"] });
    s = await sessionOf(c, cx.id);
    expect(s?.needsYou?.map((n) => n.id)).toEqual(["codex-approval", "codex-question"]);
    expect(s?.needsYou?.[1]?.kind).toBe("question");
    o.sink?.thread({ nativeId: "thread-1", active: true, waitingOn: [] });
    expect((await sessionOf(c, cx.id))?.needsYou).toBeUndefined();
    o.sink?.thread({ nativeId: "thread-1", active: true, waitingOn: ["question"] });
    o.sink?.threadGone("thread-1");
    expect((await sessionOf(c, cx.id))?.needsYou).toBeUndefined();
    // An idle conversation waits on nothing; other conversations are not touched.
    o.sink?.thread({ nativeId: "thread-1", active: false, waitingOn: ["approval"] });
    o.sink?.thread({ nativeId: "thread-9", active: true, waitingOn: ["approval"] });
    expect((await sessionOf(c, cx.id))?.needsYou).toBeUndefined();
  });

  it("clears a wait the window showed when the turn ends, even if the server never said so", async () => {
    const o = fakeObserver();
    const c = await setup(o);
    const { cx } = await codexSession(c, "thread-1");
    o.sink?.thread({ nativeId: "thread-1", active: true, waitingOn: ["approval", "question"] });
    expect((await sessionOf(c, cx.id))?.needsYou).toHaveLength(2);
    await c.call("turn.end", { sessionId: cx.id, allowContinue: false });
    expect((await sessionOf(c, cx.id))?.needsYou).toBeUndefined();
  });

  it("marks a wake's messages delivered when the observer sees its turn start", async () => {
    const o = fakeObserver();
    const calls: WakeArgs[] = [];
    const c = await setup(o, async (a) => {
      calls.push(a);
      return "queued";
    });
    const { peer, cx } = await codexSession(c, "thread-1");
    const sent = await c.call("message.send", {
      sessionId: peer.id,
      to: "cx",
      kind: "text",
      body: { text: "build it" },
    });
    await expect.poll(() => calls.length).toBe(1);
    const wakeId = calls[0]?.wakeId ?? "";
    expect(wakeId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    const state = async () =>
      (await c.call("message.status", { sessionId: peer.id, ids: [sent.message.id] })).statuses[0]
        ?.state;
    await expect.poll(state).toBe("held");
    // Long enough to count as stalled without the observer.
    if (h) h.clock.ms += 60_000;
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(1);
    o.sink?.wakeStarted("thread-1", "not-ours");
    expect(await state()).toBe("held");
    o.sink?.wakeStarted("thread-1", wakeId);
    expect(await state()).toBe("read");
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(0);
    // Once only.
    o.sink?.wakeStarted("thread-1", wakeId);
    expect(await state()).toBe("read");
  });

  it("a turn that starts before the waker returns stays delivered, with no held", async () => {
    const o = fakeObserver();
    const calls: WakeArgs[] = [];
    const c = await setup(o, async (a) => {
      calls.push(a);
      // Codex's server starts the turn and the observer sees it before wake returns.
      o.sink?.wakeStarted("thread-1", a.wakeId ?? "");
      return "queued";
    });
    const { peer, cx } = await codexSession(c, "thread-1");
    const watcher = await h?.authed();
    await watcher?.call("events.subscribe", { sessionId: peer.id });
    const sent = await c.call("message.send", {
      sessionId: peer.id,
      to: "cx",
      kind: "text",
      body: { text: "build it" },
    });
    await expect.poll(() => calls.length).toBe(1);
    const state = async () =>
      (await c.call("message.status", { sessionId: peer.id, ids: [sent.message.id] })).statuses[0];
    await expect.poll(async () => (await state())?.state).toBe("read");
    await new Promise((r) => setTimeout(r, 100));
    expect((await state())?.state).toBe("read");
    expect((await sessionOf(c, cx.id))?.unreadCount).toBe(0);
    const events = (await watcher?.waitForEvents(1)) ?? [];
    const states = events
      .filter((e) => e.event === "message.state")
      .map((e) => (e.data as { state: string }).state);
    expect(states).toEqual(["delivered", "read"]);
  });

  it("a confirmed wake that timed out (unknown) becomes delivered", async () => {
    const o = fakeObserver();
    const calls: WakeArgs[] = [];
    const c = await setup(o, async (a) => {
      calls.push(a);
      return "unknown";
    });
    const { peer } = await codexSession(c, "thread-1");
    const sent = await c.call("message.send", {
      sessionId: peer.id,
      to: "cx",
      kind: "text",
      body: { text: "x" },
    });
    await expect.poll(() => calls.length).toBe(1);
    const state = async () =>
      (await c.call("message.status", { sessionId: peer.id, ids: [sent.message.id] })).statuses[0]
        ?.state;
    await expect.poll(state).toBe("unknown");
    o.sink?.wakeStarted("thread-1", calls[0]?.wakeId ?? "");
    expect(await state()).toBe("read");
  });

  it("an interrupted turn keeps a wake held until the next turn starts", async () => {
    const o = fakeObserver();
    const calls: WakeArgs[] = [];
    const c = await setup(o, async (a) => {
      calls.push(a);
      return "queued";
    });
    const { peer, cx } = await codexSession(c, "thread-1");
    const sent = await c.call("message.send", {
      sessionId: peer.id,
      to: "cx",
      kind: "text",
      body: { text: "x" },
    });
    await expect.poll(() => calls.length).toBe(1);
    const state = async () =>
      (await c.call("message.status", { sessionId: peer.id, ids: [sent.message.id] })).statuses[0]
        ?.state;
    await expect.poll(state).toBe("held");
    await c.call("turn.end", { sessionId: cx.id, interrupted: true });
    expect(await state()).toBe("held");
    await c.call("turn.start", { sessionId: cx.id });
    expect(await state()).toBe("read");
  });

  it("a sink call after a session left, or a throwing observer, does not hurt the daemon", async () => {
    const o = fakeObserver();
    const bad: DaemonObserver = {
      start() {
        throw new Error("boom");
      },
      watch() {
        throw new Error("boom");
      },
      stop: async () => {
        throw new Error("boom");
      },
    };
    h = await startHarness({ observers: { codex: o, claude: bad } });
    const c = await h.authed("cli");
    const { cx } = await codexSession(c, "thread-1");
    await c.call("session.unregister", { sessionId: cx.id });
    o.sink?.thread({ nativeId: "thread-1", active: true, waitingOn: ["approval"] });
    o.sink?.wakeStarted("thread-1", "gone");
    o.sink?.log("hello");
    expect((await c.call("session.list", {})).sessions).toHaveLength(1);
  });
});
