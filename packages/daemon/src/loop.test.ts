import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

async function setup(autoLimits = { limit: 60, windowMs: 3_600_000, chain: 20 }) {
  h = await startHarness({ autoLimits });
  return h.authed();
}

const send = (c: RawClient, from: string, to: string, text = "do it", extra = {}) =>
  c.call("message.send", { sessionId: from, to, kind: "text", body: { text }, ...extra });

const sessionOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", {})).sessions.find((s) => s.id === id);

let n = 0;
const wake = (c: RawClient, sessionId: string) =>
  c.call("turn.wake", { sessionId, listenerId: `listener-${++n}x` });

describe("quick wakes of Claude Code", () => {
  it("stops after 7 quick wakes in a row, says so, and starts over when the person types", async () => {
    const c = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const main = (await register(c, { name: "main", cli: "claude" })).session;
    for (let i = 1; i <= 7; i++) {
      await send(c, peer.id, "main", `m${i}`);
      const w = await wake(c, main.id);
      expect(w.messages.map((m) => bodyOf(m).text ?? bodyOf(m).event)).toEqual(
        i < 7 ? [`m${i}`] : [`m${i}`, "wake.stopped"],
      );
      await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    }
    const last = (await sessionOf(c, main.id))?.wakeStopped;
    expect(last?.reason).toBe("quick_wakes");
    await send(c, peer.id, "main", "m8");
    expect((await wake(c, main.id)).messages).toEqual([]);
    // A turn the person starts clears it: m8 comes with that turn, and wakes work again.
    await c.call("turn.start", { sessionId: main.id });
    expect((await sessionOf(c, main.id))?.wakeStopped).toBeUndefined();
    await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    await send(c, peer.id, "main", "m9");
    expect((await wake(c, main.id)).messages.length).toBeGreaterThan(0);
  });

  it("does not count a wake whose listener waited 2 s or more", async () => {
    const c = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const main = (await register(c, { name: "main", cli: "claude" })).session;
    for (let i = 1; i <= 10; i++) {
      const id = `slow-listener-${i}`;
      // The listener asks first with nothing waiting, then the message comes 3 s later.
      await c.call("turn.wake", { sessionId: main.id, listenerId: id });
      if (h) h.clock.ms += 3_000;
      await send(c, peer.id, "main", `m${i}`);
      const w = await c.call("turn.wake", { sessionId: main.id, listenerId: id });
      expect(w.messages).toHaveLength(1);
      await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    }
    expect((await sessionOf(c, main.id))?.wakeStopped).toBeUndefined();
  });

  it("leaves other tools alone", async () => {
    const c = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const w = (await register(c, { name: "oc", cli: "opencode" })).session;
    for (let i = 1; i <= 9; i++) {
      await send(c, peer.id, "oc", `m${i}`);
      expect((await wake(c, w.id)).messages).toHaveLength(1);
      await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    }
  });
});

describe("wake limits", () => {
  it("shows when the hourly limit stopped wakes, and clears once a wake gets through", async () => {
    const c = await setup({ limit: 2, windowMs: 60_000, chain: 2 });
    const peer = (await register(c, { name: "peer" })).session;
    const w = (await register(c, { name: "oc", cli: "opencode" })).session;
    for (let i = 0; i < 2; i++) {
      await send(c, peer.id, "oc");
      expect((await wake(c, w.id)).messages).toHaveLength(1);
      await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    }
    await send(c, peer.id, "oc");
    expect((await wake(c, w.id)).messages).toEqual([]);
    expect((await sessionOf(c, w.id))?.wakeStopped?.reason).toBe("hourly");
    if (h) h.clock.ms += 61_000;
    expect((await wake(c, w.id)).messages).toHaveLength(1);
    expect((await sessionOf(c, w.id))?.wakeStopped).toBeUndefined();
  });

  it("shows when a chain stopped", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const a = (await register(c, { name: "a", cli: "opencode" })).session;
    const b = (await register(c, { name: "b", cli: "opencode" })).session;
    await send(c, a.id, "b", "start");
    expect((await wake(c, b.id)).messages).toHaveLength(1);
    // b answers from inside the automatic turn: one hop, the chain limit.
    await send(c, b.id, "a", "reply");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await wake(c, a.id)).messages).toEqual([]);
    expect((await sessionOf(c, a.id))?.wakeStopped?.reason).toBe("chain");
  });

  it("lets the person's message go on with a background helper a limit stopped", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const main = (await register(c, { name: "main", cli: "opencode" })).session;
    const w = (await register(c, { name: "w", cli: "opencode", spawned: true, acp: true })).session;
    await send(c, w.id, "main", "start");
    expect((await wake(c, main.id)).messages).toHaveLength(1);
    await send(c, main.id, "w", "reply");
    await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    expect((await wake(c, w.id)).messages).toEqual([]);
    expect((await sessionOf(c, w.id))?.wakeStopped?.reason).toBe("chain");
    // The helper has no window to type in: the person's message is its prompt.
    await c.call("owner.send", { to: "w", text: "go on" });
    const got = (await wake(c, w.id)).messages.map((m) => bodyOf(m).text);
    expect(got).toEqual(["reply", "go on"]);
    expect((await sessionOf(c, w.id))?.wakeStopped).toBeUndefined();
    // Its turn starts a new chain, so what it sends now can wake its spawner again.
    await send(c, w.id, "main", "done");
    await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    // The sender heard it was paused, and gets the helper's answer.
    expect((await wake(c, main.id)).messages.map((m) => bodyOf(m).event ?? bodyOf(m).text)).toEqual(
      ["session.paused", "done"],
    );
  });

  it("keeps a session the hourly limit paused paused for another session's message; the person or the hour lifts it", async () => {
    const c = await setup({ limit: 1, windowMs: 3_600_000, chain: 20 });
    const main = (await register(c, { name: "main", cli: "opencode" })).session;
    const x = (await register(c, { name: "x", cli: "opencode" })).session;
    const y = (await register(c, { name: "y", cli: "opencode" })).session;
    await send(c, y.id, "x", "start");
    expect((await wake(c, x.id)).messages).toHaveLength(1);
    await c.call("turn.end", { sessionId: x.id, allowContinue: false });
    await send(c, y.id, "x", "again");
    expect((await wake(c, x.id)).messages).toEqual([]);
    expect((await sessionOf(c, x.id))?.wakeStopped?.reason).toBe("hourly");
    // No other session's message lifts the pause, and send says it waits.
    expect((await send(c, main.id, "x", "go on")).deliveredTo.paused).toBe("hourly");
    expect((await wake(c, x.id)).messages).toEqual([]);
    expect((await sessionOf(c, x.id))?.wakeStopped?.reason).toBe("hourly");
    // The person's message does, and brings what waited with it.
    await c.call("owner.send", { to: "x", text: "carry on" });
    const got = (await wake(c, x.id)).messages.map((m) => bodyOf(m).text);
    expect(got).toEqual(["again", "go on", "carry on"]);
    expect((await sessionOf(c, x.id))?.wakeStopped).toBeUndefined();
  });

  it("says a session is paused for the hour only while the hour is still full", async () => {
    const c = await setup({ limit: 1, windowMs: 60_000, chain: 20 });
    const y = (await register(c, { name: "y", cli: "opencode" })).session;
    const x = (await register(c, { name: "x", cli: "opencode" })).session;
    expect((await send(c, y.id, "x", "start")).deliveredTo.paused).toBeUndefined();
    await wake(c, x.id);
    await c.call("turn.end", { sessionId: x.id, allowContinue: false });
    // The hour is full: the next message is held, and send says so before any wake is refused.
    expect((await send(c, y.id, "x", "again")).deliveredTo.paused).toBe("hourly");
    expect((await wake(c, x.id)).messages).toEqual([]);
    expect((await send(c, y.id, "x", "more")).deliveredTo.paused).toBe("hourly");
    // The hour has room again: the next message goes on by itself.
    if (h) h.clock.ms += 61_000;
    expect((await send(c, y.id, "x", "later")).deliveredTo.paused).toBeUndefined();
  });

  it("holds a message sent from the turn the pause notice started, and counts that turn", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 2 });
    const main = (await register(c, { name: "main", cli: "opencode" })).session;
    const helper = (await register(c, { name: "h", cli: "opencode" })).session;
    const z = (await register(c, { name: "z", cli: "opencode" })).session;
    await send(c, main.id, "h", "task 0");
    expect((await wake(c, helper.id)).messages).toHaveLength(1);
    await send(c, helper.id, "main", "result 0");
    await c.call("turn.end", { sessionId: helper.id, allowContinue: false });
    expect((await wake(c, main.id)).messages).toHaveLength(1);
    await send(c, main.id, "h", "task 1");
    await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    expect((await wake(c, helper.id)).messages).toEqual([]);
    expect((await sessionOf(c, helper.id))?.wakeStopped?.reason).toBe("chain");
    // The pause notice wakes main; nobody typed, so that turn still counts.
    const told = (await wake(c, main.id)).messages;
    expect(told.map((m) => bodyOf(m).event)).toEqual(["session.paused"]);
    // Main's automatic answer to the notice does not restart the loop, nor start a new one.
    await send(c, main.id, "h", "task 2");
    await send(c, main.id, "z", "side task");
    await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    expect((await wake(c, helper.id)).messages).toEqual([]);
    expect((await sessionOf(c, helper.id))?.wakeStopped?.reason).toBe("chain");
    expect((await wake(c, z.id)).messages).toEqual([]);
    expect((await sessionOf(c, z.id))?.wakeStopped?.reason).toBe("chain");
    // Even a fresh message from a turn the person started in main waits: only the person lifts
    // this pause.
    await c.call("turn.start", { sessionId: main.id, typed: true });
    await send(c, main.id, "h", "task 3");
    await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    expect((await wake(c, helper.id)).messages).toEqual([]);
    await c.call("turn.start", { sessionId: helper.id, typed: true });
    expect((await sessionOf(c, helper.id))?.wakeStopped).toBeUndefined();
  });

  it("stops a loop of two sessions at the limit: the message that hit it does not lift the pause", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 2 });
    const main = (await register(c, { name: "main", cli: "opencode" })).session;
    const helper = (await register(c, { name: "h", cli: "opencode" })).session;
    await send(c, main.id, "h", "task 0");
    expect((await wake(c, helper.id)).messages.map((m) => bodyOf(m).text)).toEqual(["task 0"]);
    await send(c, helper.id, "main", "result 0");
    await c.call("turn.end", { sessionId: helper.id, allowContinue: false });
    // Main answers with its next task, inside the turn the answer started.
    expect((await wake(c, main.id)).messages.map((m) => bodyOf(m).text)).toContain("result 0");
    await send(c, main.id, "h", "task 1");
    expect((await wake(c, helper.id)).messages).toEqual([]);
    expect((await sessionOf(c, helper.id))?.wakeStopped?.reason).toBe("chain");
    // Asking again does not let it through: main's task stays held.
    expect((await wake(c, helper.id)).messages).toEqual([]);
    expect((await sessionOf(c, helper.id))?.wakeStopped?.reason).toBe("chain");
    // The person's message starts it again, and brings the held task with it.
    await c.call("owner.send", { to: "h", text: "go on" });
    expect((await wake(c, helper.id)).messages.map((m) => bodyOf(m).text)).toEqual([
      "task 1",
      "go on",
    ]);
    expect((await sessionOf(c, helper.id))?.wakeStopped).toBeUndefined();
  });

  it("tells the sender when a limit pauses a session, once", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const a = (await register(c, { name: "a", cli: "opencode" })).session;
    const b = (await register(c, { name: "b", cli: "opencode" })).session;
    await send(c, a.id, "b", "start");
    expect((await wake(c, b.id)).messages).toHaveLength(1);
    await send(c, b.id, "a", "reply");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await wake(c, a.id)).messages).toEqual([]);
    const { messages } = await c.call("message.inbox", { sessionId: b.id });
    const notice = messages.filter((m) => bodyOf(m).event === "session.paused");
    expect(notice.map((m) => bodyOf(m).detail)).toEqual([
      "a paused: it and the others answered each other 1 times with nobody typing. Messages to it wait. Only the user can start it again: they type in its window or write to it in Conveno.",
    ]);
    // Asking again does not send it again.
    await wake(c, a.id);
    const again = await c.call("message.inbox", { sessionId: b.id, unreadOnly: false });
    expect(again.messages.filter((m) => bodyOf(m).event === "session.paused")).toHaveLength(1);
  });

  it("lets the person's message wake a window a limit stopped", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const a = (await register(c, { name: "a", cli: "opencode" })).session;
    const b = (await register(c, { name: "b", cli: "opencode" })).session;
    await send(c, a.id, "b", "start");
    expect((await wake(c, b.id)).messages).toHaveLength(1);
    // Sent from a turn already at the back-and-forth limit: send says it waits.
    expect((await send(c, b.id, "a", "reply")).deliveredTo.paused).toBe("chain");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await wake(c, a.id)).messages).toEqual([]);
    expect((await sessionOf(c, a.id))?.wakeStopped?.reason).toBe("chain");
    await c.call("owner.send", { to: "a", text: "hello" });
    expect((await wake(c, a.id)).messages.map((m) => bodyOf(m).text)).toEqual(["reply", "hello"]);
    expect((await sessionOf(c, a.id))?.wakeStopped).toBeUndefined();
  });

  it("holds even a new message while a chain is paused, and lets it all go when the person types", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const a = (await register(c, { name: "a", cli: "opencode" })).session;
    const b = (await register(c, { name: "b", cli: "opencode" })).session;
    const x = (await register(c, { name: "x", cli: "opencode" })).session;
    await send(c, a.id, "b", "start");
    expect((await wake(c, b.id)).messages).toHaveLength(1);
    // Sent from a turn already at the back-and-forth limit: send says it waits.
    expect((await send(c, b.id, "a", "reply")).deliveredTo.paused).toBe("chain");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await wake(c, a.id)).messages).toEqual([]);
    expect((await sessionOf(c, a.id))?.wakeStopped?.reason).toBe("chain");
    expect((await send(c, x.id, "a", "fresh")).deliveredTo.paused).toBe("chain");
    expect((await wake(c, a.id)).messages).toEqual([]);
    // The person types in its window: what it holds from the old chain starts over.
    await c.call("turn.start", { sessionId: a.id, typed: true });
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    expect((await wake(c, a.id)).messages.map((m) => bodyOf(m).text)).toEqual(["reply", "fresh"]);
    expect((await send(c, x.id, "a", "next")).deliveredTo.paused).toBeUndefined();
  });

  it("tells a paused helper's starter too, though it sent nothing", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const main = (await register(c, { name: "main", cli: "opencode" })).session;
    const w = (
      await register(c, {
        name: "w",
        cli: "opencode",
        spawned: true,
        acp: true,
        startedBy: main.id,
      })
    ).session;
    const y = (await register(c, { name: "y", cli: "opencode" })).session;
    await send(c, w.id, "y", "start");
    expect((await wake(c, y.id)).messages).toHaveLength(1);
    await send(c, y.id, "w", "reply");
    await c.call("turn.end", { sessionId: y.id, allowContinue: false });
    expect((await wake(c, w.id)).messages).toEqual([]);
    expect((await sessionOf(c, w.id))?.wakeStopped?.reason).toBe("chain");
    for (const id of [main.id, y.id]) {
      const got = await c.call("message.inbox", { sessionId: id, unreadOnly: false });
      expect(
        got.messages
          .filter((m) => bodyOf(m).event === "session.paused")
          .map((m) => bodyOf(m).detail),
        id,
      ).toEqual([expect.stringContaining("w paused")]);
    }
    const own = await c.call("message.inbox", { sessionId: w.id, unreadOnly: false });
    expect(own.messages.filter((m) => bodyOf(m).event === "session.paused")).toEqual([]);
  });

  it("does not tell a paused session about itself, and keeps its helpers' needs on Conveno's screen", async () => {
    const c = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const a = (await register(c, { name: "a", cli: "opencode", forms: true })).session;
    const b = (
      await register(c, { name: "b", cli: "opencode", spawned: true, acp: true, startedBy: a.id })
    ).session;
    await send(c, a.id, "b", "start");
    expect((await wake(c, b.id)).messages).toHaveLength(1);
    await send(c, b.id, "a", "reply");
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    expect((await wake(c, a.id)).messages).toEqual([]);
    expect((await sessionOf(c, a.id))?.wakeStopped?.reason).toBe("chain");
    const mine = await c.call("message.inbox", { sessionId: a.id, unreadOnly: false });
    expect(mine.messages.filter((m) => bodyOf(m).event === "session.paused")).toEqual([]);
    const told = await c.call("message.inbox", { sessionId: b.id, unreadOnly: false });
    expect(told.messages.some((m) => bodyOf(m).event === "session.paused")).toBe(true);
    // A helper's question is not sent to a window nothing can wake: the person sees it here.
    const { need } = await c.call("needs.set", {
      sessionId: b.id,
      need: { id: "q", kind: "question", text: "Which branch?", answerable: "here" },
    });
    expect(need.askIn).toBeUndefined();
  });

  it("lifts an hourly pause when the person types, not for one turn only", async () => {
    const c = await setup({ limit: 2, windowMs: 3_600_000, chain: 50 });
    const a = (await register(c, { name: "a", cli: "opencode" })).session;
    const b = (await register(c, { name: "b", cli: "opencode" })).session;
    for (let i = 1; i <= 2; i++) {
      await send(c, b.id, "a", `m${i}`);
      expect((await wake(c, a.id)).messages).toHaveLength(1);
      await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    }
    await send(c, b.id, "a", "m3");
    expect((await wake(c, a.id)).messages).toEqual([]);
    expect((await sessionOf(c, a.id))?.wakeStopped?.reason).toBe("hourly");
    // The person types in its window: it goes on, and keeps going on afterwards.
    await c.call("turn.start", { sessionId: a.id, typed: true });
    expect((await sessionOf(c, a.id))?.wakeStopped).toBeUndefined();
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    expect((await wake(c, a.id)).messages.map((m) => bodyOf(m).text)).toEqual(["m3"]);
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    await send(c, b.id, "a", "m4");
    expect((await wake(c, a.id)).messages.map((m) => bodyOf(m).text)).toEqual(["m4"]);
  });

  it("lets the person's message reset the Claude Code quick-wake stop", async () => {
    const c = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const main = (await register(c, { name: "main", cli: "claude" })).session;
    for (let i = 1; i <= 7; i++) {
      await send(c, peer.id, "main", `m${i}`);
      await wake(c, main.id);
      await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    }
    expect((await sessionOf(c, main.id))?.wakeStopped?.reason).toBe("quick_wakes");
    await c.call("owner.send", { to: "main", text: "hi" });
    expect((await wake(c, main.id)).messages.map((m) => bodyOf(m).text)).toEqual(["hi"]);
    expect((await sessionOf(c, main.id))?.wakeStopped).toBeUndefined();
  });
});

describe("tell me when it's done", () => {
  it("wakes the asker once when the helper's turn ends with nothing left", async () => {
    const c = await setup();
    const main = (await register(c, { name: "main", cli: "codex" })).session;
    const helper = (await register(c, { name: "api", cli: "codex" })).session;
    await c.call("turn.start", { sessionId: helper.id });
    const r = await c.call("session.notifyWhenDone", { sessionId: main.id, target: "api" });
    expect(r).toEqual({ target: { id: helper.id, name: "api" }, done: false });
    await c.call("turn.end", { sessionId: helper.id });
    const w = await wake(c, main.id);
    expect(w.messages.map((m) => bodyOf(m).event)).toEqual(["session.done"]);
    expect(String(bodyOf(w.messages[0]).detail)).toContain("Codex (api) finished.");
    await c.call("turn.end", { sessionId: main.id, allowContinue: false });
    // Once only.
    await c.call("turn.start", { sessionId: helper.id });
    await c.call("turn.end", { sessionId: helper.id });
    expect((await wake(c, main.id)).messages).toEqual([]);
  });

  it("answers done at once for a helper that is not busy, and tells when it goes offline", async () => {
    const c = await setup();
    const main = (await register(c, { name: "main", cli: "codex" })).session;
    const helper = (await register(c, { name: "api", cli: "codex" })).session;
    expect(
      (await c.call("session.notifyWhenDone", { sessionId: main.id, target: "api" })).done,
    ).toBe(true);
    await c.call("turn.start", { sessionId: helper.id });
    await c.call("session.notifyWhenDone", { sessionId: main.id, target: helper.id });
    await c.call("session.unregister", { sessionId: helper.id });
    const { messages } = await c.call("message.inbox", { sessionId: main.id });
    expect(String(bodyOf(messages[0]).detail)).toContain("went offline before it finished");
  });
});

describe("tell me when it's done, with a message on its way", () => {
  it("does not say done while the caller's message to the target is queued", async () => {
    const c = await setup();
    const main = (await register(c, { name: "main", cli: "codex" })).session;
    const helper = (await register(c, { name: "api", cli: "codex" })).session;
    await send(c, main.id, "api", "please do the work", { wake: false });
    const r = await c.call("session.notifyWhenDone", { sessionId: main.id, target: "api" });
    expect(r.done).toBe(false);
    // The helper takes the message, works and finishes: the main hears about it.
    await c.call("message.deliver", { sessionId: helper.id });
    await c.call("turn.start", { sessionId: helper.id });
    await c.call("turn.end", { sessionId: helper.id });
    const w = await wake(c, main.id);
    expect(w.messages.map((m) => bodyOf(m).event)).toEqual(["session.done"]);
  });

  it("does not say done when the message was handed over but no turn showed it", async () => {
    const c = await setup();
    const main = (await register(c, { name: "main", cli: "codex" })).session;
    const helper = (await register(c, { name: "api", cli: "codex" })).session;
    await send(c, main.id, "api", "please do the work", { wake: false });
    await c.call("message.deliver", { sessionId: helper.id });
    expect(
      (await c.call("session.notifyWhenDone", { sessionId: main.id, target: "api" })).done,
    ).toBe(false);
  });

  it("still says done for a target with nothing from the caller pending", async () => {
    const c = await setup();
    const main = (await register(c, { name: "main", cli: "codex" })).session;
    const helper = (await register(c, { name: "api", cli: "codex" })).session;
    await send(c, helper.id, "main", "fyi", { wake: false });
    expect(
      (await c.call("session.notifyWhenDone", { sessionId: main.id, target: "api" })).done,
    ).toBe(true);
  });
});

describe("record only", () => {
  it("stores a quiet message without waking, and hands it over with the next turn", async () => {
    const c = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const w = (await register(c, { name: "oc", cli: "opencode" })).session;
    const sent = await send(c, peer.id, "oc", "fyi", { wake: false });
    expect(sent.message.quiet).toBe(true);
    expect((await wake(c, w.id)).messages).toEqual([]);
    const d = await c.call("message.deliver", { sessionId: w.id });
    expect(d.messages.map((m) => bodyOf(m).text)).toEqual(["fyi"]);
  });
});

describe("limits chosen in settings", () => {
  it("applies the saved choice at once, and no limit never pauses", async () => {
    h = await startHarness();
    const c = await h.authed();
    const peer = (await register(c, { name: "peer" })).session;
    const w = (await register(c, { name: "oc", cli: "opencode" })).session;
    const save = (s: object) =>
      writeFileSync(join(h?.dir ?? "", "settings.json"), JSON.stringify(s));
    save({ autoHops: 50, autoTurnsPerHour: 100 });
    for (let i = 0; i < 3; i++) {
      await send(c, peer.id, "oc");
      expect((await wake(c, w.id)).messages).toHaveLength(1);
      await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    }
    expect((await sessionOf(c, w.id))?.wakeStopped).toBeUndefined();
    // Saving a limit of 100 an hour with 100 runs in the hour stops the next one, no restart needed.
    for (let i = 0; i < 97; i++) {
      await send(c, peer.id, "oc");
      await wake(c, w.id);
      await c.call("turn.end", { sessionId: w.id, allowContinue: false });
    }
    await send(c, peer.id, "oc");
    expect((await wake(c, w.id)).messages).toEqual([]);
    expect((await sessionOf(c, w.id))?.wakeStopped?.reason).toBe("hourly");
    save({ autoHops: 0, autoTurnsPerHour: 0 });
    expect((await wake(c, w.id)).messages).toHaveLength(1);
  });

  it("lets a higher back-and-forth limit chosen after a pause lift it", async () => {
    h = await startHarness();
    const c = await h.authed();
    const save = (s: object) =>
      writeFileSync(join(h?.dir ?? "", "settings.json"), JSON.stringify(s));
    save({ autoHops: 50, autoTurnsPerHour: 1000 });
    const a = (await register(c, { name: "a", cli: "opencode" })).session;
    const b = (await register(c, { name: "b", cli: "opencode" })).session;
    await send(c, a.id, "b", "start");
    for (let i = 0; i < 50; i++) {
      const [to, from] = i % 2 === 0 ? [b, a] : [a, b];
      expect((await wake(c, to.id)).messages.length).toBeGreaterThan(0);
      await send(c, to.id, from.name, `hop ${i}`);
      await c.call("turn.end", { sessionId: to.id, allowContinue: false });
    }
    expect((await wake(c, b.id)).messages).toEqual([]);
    expect((await sessionOf(c, b.id))?.wakeStopped?.reason).toBe("chain");
    // Same limit: still held. A higher one: it goes on.
    save({ autoHops: 50, autoTurnsPerHour: 1000 });
    expect((await wake(c, b.id)).messages).toEqual([]);
    save({ autoHops: 100, autoTurnsPerHour: 1000 });
    expect((await wake(c, b.id)).messages.map((m) => bodyOf(m).text)).toEqual(["hop 49"]);
    expect((await sessionOf(c, b.id))?.wakeStopped).toBeUndefined();
  });
});
