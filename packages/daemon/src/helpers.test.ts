import { existsSync } from "node:fs";
import { spawnRecordPath, stopRequestPath, writeSpawnRecord } from "@conveno/core";
import { deliveryWords, type Message, OWNER_SESSION_ID, RpcErrorCode } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

async function setup(autoLimits = { limit: 60, windowMs: 3_600_000, chain: 20 }) {
  h = await startHarness({ autoLimits });
  const c = await h.authed("mcp");
  const tui = await h.authed("cli");
  const main = (await register(c, { name: "main", hostPid: 50 })).session;
  const helper = (
    await register(c, { name: "w1", cli: "codex", spawned: true, acp: true, startedBy: main.id })
  ).session;
  return { c, tui, main, helper };
}

const finishedNotes = async (c: RawClient, sessionId: string): Promise<Message[]> =>
  (await c.call("message.inbox", { sessionId, unreadOnly: false })).messages.filter(
    (m) => m.finished !== undefined,
  );

const events = async (c: RawClient, sessionId: string, event: string) =>
  (await c.call("message.inbox", { sessionId, unreadOnly: false })).messages.filter(
    (m) => bodyOf(m).event === event,
  );

const rowOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", { includeOffline: true })).sessions.find((s) => s.id === id);

/** One turn of the helper that ends with `finalText`. */
async function turn(c: RawClient, id: string, over: Record<string, unknown> = {}) {
  await c.call("turn.start", { sessionId: id });
  return c.call("turn.end", {
    sessionId: id,
    outcome: "completed",
    finalText: "All done.",
    ...over,
  });
}

let n = 0;
const wake = (c: RawClient, sessionId: string) =>
  c.call("turn.wake", { sessionId, listenerId: `listener-${++n}x` });

describe("the finished note", () => {
  it("goes to the starter once per idle, from the helper", async () => {
    const { c, main, helper } = await setup();
    await turn(c, helper.id);
    const [note, ...more] = await finishedNotes(c, main.id);
    expect(more).toEqual([]);
    expect(note).toMatchObject({
      kind: "text",
      from: helper.id,
      to: main.id,
      fromName: "w1",
      fromCli: "codex",
      body: { text: "w1 finished:\n\nAll done." },
      finished: { outcome: "completed" },
    });
    expect(note?.quiet).toBeUndefined();
    // The same end reported again while it stayed idle: nothing more.
    await c.call("turn.end", { sessionId: helper.id, outcome: "completed", finalText: "x" });
    expect(await finishedNotes(c, main.id)).toHaveLength(1);
    // A new turn ends: a new note.
    await turn(c, helper.id, { finalText: "Second." });
    expect(await finishedNotes(c, main.id)).toHaveLength(2);
  });

  it("is the person's message state when a turn their message woke failed", async () => {
    const { c, tui, main } = await setup();
    const sent = await tui.call("owner.send", { to: "main", text: "rename the migration" });
    expect((await wake(c, main.id)).messages).toHaveLength(1);
    await c.call("turn.end", {
      sessionId: main.id,
      outcome: "failed",
      finalText: "Gateway rejected the credential (HTTP 401)",
    });
    const { statuses } = await tui.call("message.status", {
      sessionId: OWNER_SESSION_ID,
      ids: [sent.message.id],
    });
    expect(statuses[0]).toMatchObject({
      state: "refused",
      detail: "its turn failed: Gateway rejected the credential (HTTP 401)",
    });
  });

  it("shows the person later that the turn their message woke failed, and why", async () => {
    const { c, tui, main } = await setup();
    await tui.call("owner.send", { to: "main", text: "rename the migration" });
    await wake(c, main.id);
    await c.call("turn.end", { sessionId: main.id, outcome: "failed", finalText: "HTTP 401" });
    const { messages } = await tui.call("message.recent", {});
    const m = messages.find((x) => x.from === OWNER_SESSION_ID);
    expect(m).toMatchObject({ to: main.id, refused: true });
    const words = deliveryWords("refused", m?.detail);
    expect(words).toMatch(/^Its turn failed.*HTTP 401/);
    expect(words).not.toMatch(/deliver/i);
  });

  it("is sent after a turn the person started by writing to the helper", async () => {
    const { c, tui, main, helper } = await setup();
    await tui.call("owner.send", { to: "w1", text: "how is it going?" });
    expect((await wake(c, helper.id)).messages).toHaveLength(1);
    await c.call("turn.end", { sessionId: helper.id, outcome: "completed", finalText: "Fine." });
    expect((await finishedNotes(c, main.id)).map((m) => bodyOf(m).text)).toEqual([
      "w1 finished:\n\nFine.",
    ]);
  });

  it("is not sent while more mail waits, only when the helper goes idle", async () => {
    const { c, main, helper } = await setup();
    const other = (await register(c, { name: "other", hostPid: 51 })).session;
    await c.call("turn.start", { sessionId: helper.id });
    await c.call("message.send", {
      sessionId: other.id,
      to: "w1",
      kind: "text",
      body: { text: "one more thing" },
    });
    const end = await c.call("turn.end", {
      sessionId: helper.id,
      outcome: "completed",
      finalText: "First part.",
    });
    expect(end.messages.map((m) => bodyOf(m).text)).toEqual(["one more thing"]);
    expect(await finishedNotes(c, main.id)).toEqual([]);
    await c.call("turn.end", { sessionId: helper.id, outcome: "completed", finalText: "Both." });
    const notes = await finishedNotes(c, main.id);
    expect(notes.map((m) => bodyOf(m).text)).toEqual(["w1 finished:\n\nBoth."]);
  });

  it("is not sent for a helper being stopped", async () => {
    const { c, main, helper } = await setup();
    const dir = (h as Harness).dir;
    writeSpawnRecord(spawnRecordPath(dir, "w1"), {
      name: "w1",
      cli: "codex",
      spawnedBy: main.id,
      acp: true,
      sessionId: helper.id,
      startedAt: "2026-11-27T09:00:00.000Z",
    });
    await c.call("turn.start", { sessionId: helper.id });
    expect(await c.call("helper.stop", { sessionId: main.id, target: "w1" })).toEqual({
      target: { id: helper.id, name: "w1" },
      stopped: true,
    });
    // The host is asked through the same file `conveno stop` writes.
    expect(existsSync(stopRequestPath(spawnRecordPath(dir, "w1")))).toBe(true);
    await c.call("turn.end", { sessionId: helper.id, outcome: "interrupted" });
    expect(await finishedNotes(c, main.id)).toEqual([]);
  });

  it("is not sent for a helper the person started, whose answer is still kept", async () => {
    const { c, tui, main } = await setup();
    const own = (await register(c, { name: "mine", cli: "codex", spawned: true, acp: true }))
      .session;
    expect(own.startedBy).toBeUndefined();
    await turn(c, own.id, { finalText: "Done for you." });
    expect(await finishedNotes(c, main.id)).toEqual([]);
    expect((await tui.call("message.recent", {})).messages).toEqual([]);
    expect((await tui.call("helper.lastAnswer", { sessionId: own.id })).answer).toMatchObject({
      text: "Done for you.",
      outcome: "completed",
    });
    // Nobody started it, so nothing closes under it: it stays.
    (h as Harness).daemon.sweep();
    expect((await rowOf(c, own.id))?.status).toBe("idle");
  });

  it("is sent by a window spawn_session opened never: it is a normal session", async () => {
    const { c, main } = await setup();
    const win = (await register(c, { name: "win", spawned: true, startedBy: main.id })).session;
    expect(win).toMatchObject({ startedBy: main.id, startedByName: "main" });
    expect(win.helper).toBeUndefined();
    await turn(c, win.id);
    expect(await finishedNotes(c, main.id)).toEqual([]);
    const r = await c.rpc("helper.stop", { sessionId: main.id, target: "win" });
    expect(r.error?.code).toBe(RpcErrorCode.PermissionRequired);
  });

  it("cuts a long answer and says where the rest is; the whole answer stays for the app", async () => {
    const { c, tui, main, helper } = await setup();
    const long = Array.from({ length: 600 }, (_, i) => `word${i}`).join(" ");
    await turn(c, helper.id, { finalText: long });
    const [note] = await finishedNotes(c, main.id);
    const text = String(bodyOf(note).text);
    expect(note?.finished).toEqual({ outcome: "completed", cut: true });
    expect(text.startsWith("w1 finished:\n\nword0 word1")).toBe(true);
    expect(text.endsWith("\n\n(Cut short. The rest is on Conveno's screen.)")).toBe(true);
    expect(text.length).toBeLessThan(2_100);
    const answer = (await tui.call("helper.lastAnswer", { sessionId: helper.id })).answer;
    expect(answer?.text).toBe(long);
  });

  it("says what happened when the tool gave no answer", async () => {
    const { c, main, helper } = await setup();
    await c.call("turn.start", { sessionId: helper.id });
    await c.call("turn.end", { sessionId: helper.id, outcome: "failed" });
    const [note] = await finishedNotes(c, main.id);
    expect(note?.finished).toEqual({ outcome: "failed", noText: true });
    expect(String(bodyOf(note).text)).toMatch(/^w1 finished: \S/);
  });

  it("carries the turn's hops, so a loop through notes still trips the chain limit", async () => {
    const { c, main, helper } = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    await c.call("message.send", {
      sessionId: main.id,
      to: "w1",
      kind: "text",
      body: { text: "go" },
    });
    expect((await wake(c, helper.id)).messages).toHaveLength(1);
    await c.call("turn.end", { sessionId: helper.id, outcome: "completed", finalText: "Done." });
    expect((await rowOf(c, main.id))?.unreadCount).toBe(1);
    expect((await wake(c, main.id)).messages).toEqual([]);
    expect((await rowOf(c, main.id))?.wakeStopped?.reason).toBe("chain");
    expect(await finishedNotes(c, main.id)).toHaveLength(1);
  });

  it("waits while a back-and-forth pause holds the starter", async () => {
    const { c, main, helper } = await setup({ limit: 60, windowMs: 3_600_000, chain: 1 });
    const x = (await register(c, { name: "x", cli: "opencode", hostPid: 52 })).session;
    await c.call("message.send", {
      sessionId: main.id,
      to: "x",
      kind: "text",
      body: { text: "a" },
    });
    expect((await wake(c, x.id)).messages).toHaveLength(1);
    await c.call("message.send", {
      sessionId: x.id,
      to: "main",
      kind: "text",
      body: { text: "b" },
    });
    await c.call("turn.end", { sessionId: x.id, allowContinue: false });
    expect((await wake(c, main.id)).messages).toEqual([]);
    expect((await rowOf(c, main.id))?.wakeStopped?.reason).toBe("chain");
    const before = (await rowOf(c, main.id))?.unreadCount ?? 0;
    await turn(c, helper.id);
    expect((await rowOf(c, main.id))?.unreadCount).toBe(before + 1);
    expect((await wake(c, main.id)).messages).toEqual([]);
    // The person writes to it: the held note comes with the person's message.
    await (await (h as Harness).authed("cli")).call("owner.send", { to: "main", text: "go on" });
    const got = (await wake(c, main.id)).messages.map((m) => bodyOf(m).text);
    expect(got).toContain("w1 finished:\n\nAll done.");
  });

  it("is the only word the starter gets: no session.done on top, others still get theirs", async () => {
    const { c, main, helper } = await setup();
    const x = (await register(c, { name: "x", hostPid: 52 })).session;
    await c.call("turn.start", { sessionId: helper.id });
    for (const id of [main.id, x.id]) {
      expect((await c.call("session.notifyWhenDone", { sessionId: id, target: "w1" })).done).toBe(
        false,
      );
    }
    await c.call("turn.end", { sessionId: helper.id, outcome: "completed", finalText: "Ok." });
    expect(await finishedNotes(c, main.id)).toHaveLength(1);
    expect(await events(c, main.id, "session.done")).toEqual([]);
    expect(await events(c, x.id, "session.done")).toHaveLength(1);
  });

  it("is listed as finished in the app's recent messages", async () => {
    const { c, tui, helper } = await setup();
    await turn(c, helper.id);
    const { messages } = await tui.call("message.recent", {});
    expect(messages).toEqual([
      expect.objectContaining({ fromName: "w1", toName: "main", finished: true }),
    ]);
  });
});

describe("the first task", () => {
  it("is kept as a read message from the starter, and posts nothing", async () => {
    h = await startHarness();
    const c = await h.authed("mcp");
    const main = (await register(c, { name: "main", hostPid: 50 })).session;
    const helper = (
      await register(c, {
        name: "w1",
        cli: "codex",
        spawned: true,
        acp: true,
        startedBy: main.id,
        firstTask: "Write the notes",
      })
    ).session;
    const all = await c.call("message.inbox", { sessionId: helper.id, unreadOnly: false });
    expect(all.messages).toEqual([
      expect.objectContaining({
        from: main.id,
        fromName: "main",
        quiet: true,
        body: { text: "Write the notes" },
      }),
    ]);
    expect(all.unreadCount).toBe(0);
    expect(
      (await c.call("message.inbox", { sessionId: main.id, unreadOnly: false })).messages,
    ).toEqual([]);
  });
});

describe("helper.stop", () => {
  it("refuses a helper another session started, and an adapter connection", async () => {
    const { main } = await setup();
    const xc = await (h as Harness).authed("mcp");
    const x = (await register(xc, { name: "x", hostPid: 52 })).session;
    const r = await xc.rpc("helper.stop", { sessionId: x.id, target: "w1" });
    expect(r.error?.code).toBe(RpcErrorCode.PermissionRequired);
    expect(r.error?.message).toBe(
      "w1 isn't a helper you started. The user can stop it in Conveno.",
    );
    const ad = await (h as Harness).authed("adapter");
    const a = await ad.rpc("helper.stop", { sessionId: main.id, target: "w1" });
    expect(a.error?.code).toBe(RpcErrorCode.Unauthorized);
  });

  it("lets the starter stop its helper, by name or id", async () => {
    const { c, main, helper } = await setup();
    expect(await c.call("helper.stop", { sessionId: main.id, target: helper.id })).toEqual({
      target: { id: helper.id, name: "w1" },
      stopped: true,
    });
    expect((await rowOf(c, helper.id))?.status).toBe("offline");
    expect(await c.call("helper.stop", { sessionId: main.id, target: "w1" })).toMatchObject({
      stopped: false,
    });
  });

  it("lets the person stop any helper, not a window", async () => {
    const { tui, c, main, helper } = await setup();
    const own = (await register(c, { name: "mine", cli: "codex", spawned: true, acp: true }))
      .session;
    for (const [target, id] of [
      ["w1", helper.id],
      ["mine", own.id],
    ] as const) {
      expect(await tui.call("helper.stop", { target })).toEqual({
        target: { id, name: target },
        stopped: true,
      });
    }
    const r = await tui.rpc("helper.stop", { target: "main" });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(r.error?.message).toContain("its own window");
    expect((await rowOf(c, main.id))?.status).toBe("idle");
  });

  it("says a helper on another computer is stopped there", async () => {
    const { tui } = await setup();
    (h as Harness).daemon.testRelay.set({
      resolveRemote: (to) =>
        to === "far" ? ({ id: "x", name: "far", deliveryTier: "acp" } as never) : undefined,
      stop: () => undefined,
    });
    const r = await tui.rpc("helper.stop", { target: "far" });
    expect(r.error?.message).toContain("another computer");
  });
});

describe("a closed starter", () => {
  it("stops its idle helper at once, and a busy one when it next goes idle", async () => {
    const { c, main, helper } = await setup();
    const busy = (
      await register(c, { name: "w2", cli: "codex", spawned: true, acp: true, startedBy: main.id })
    ).session;
    await c.call("turn.start", { sessionId: busy.id });
    await c.call("session.unregister", { sessionId: main.id });
    expect((await rowOf(c, helper.id))?.status).toBe("offline");
    expect((await rowOf(c, busy.id))?.status).toBe("busy");
    await c.call("turn.end", { sessionId: busy.id, outcome: "completed", finalText: "Late." });
    expect((await rowOf(c, busy.id))?.status).toBe("offline");
    // The window may come back: the note waits in its mailbox.
    expect((await finishedNotes(c, main.id)).map((m) => bodyOf(m).text)).toEqual([
      "w2 finished:\n\nLate.",
    ]);
  });

  it("stops what its helpers started too", async () => {
    const { c, main, helper } = await setup();
    const sub = (
      await register(c, {
        name: "w3",
        cli: "codex",
        spawned: true,
        acp: true,
        startedBy: helper.id,
      })
    ).session;
    expect(sub.startedByName).toBe("w1");
    await c.call("session.unregister", { sessionId: main.id });
    expect((await rowOf(c, helper.id))?.status).toBe("offline");
    expect((await rowOf(c, sub.id))?.status).toBe("offline");
  });

  it("is found by the sweep too, and away does not count as closed", async () => {
    const { c, main, helper } = await setup();
    (h as Harness).clock.ms += 60_000;
    await c.call("session.heartbeat", { sessionId: helper.id });
    (h as Harness).daemon.sweep();
    expect((await rowOf(c, main.id))?.awaySince).toBeDefined();
    expect((await rowOf(c, helper.id))?.status).toBe("idle");
    (h as Harness).clock.ms += 11 * 60_000;
    await c.call("session.heartbeat", { sessionId: helper.id });
    (h as Harness).daemon.sweep();
    (h as Harness).daemon.sweep();
    expect((await rowOf(c, main.id))?.status).toBe("offline");
    expect((await rowOf(c, helper.id))?.status).toBe("offline");
  });
});

describe("a merged starter", () => {
  it("keeps its helpers: the survivor is their starter", async () => {
    h = await startHarness();
    const c = await h.authed("mcp");
    const a = (await register(c, { cli: "codex", hostPid: 900, pid: 1001, name: "alpha" })).session;
    await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-x",
      hostPid: 900,
      turnStart: true,
    });
    const b = (await register(c, { cli: "codex", hostPid: 900, pid: 1002, name: "beta" })).session;
    const helper = (
      await register(c, { name: "w1", cli: "codex", spawned: true, acp: true, startedBy: b.id })
    ).session;
    await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-x",
      sessionId: b.id,
      pid: 1002,
      turnStart: true,
    });
    expect(await rowOf(c, helper.id)).toMatchObject({
      status: "idle",
      startedBy: a.id,
      startedByName: "alpha",
    });
    await turn(c, helper.id);
    expect(await finishedNotes(c, a.id)).toHaveLength(1);
    // The survivor is its starter now, so it may stop it.
    expect(await c.call("helper.stop", { sessionId: a.id, target: "w1" })).toMatchObject({
      stopped: true,
    });
  });
});

describe("helper.lastAnswer", () => {
  it("survives a restart and is for the app only", async () => {
    const { c, helper } = await setup();
    await turn(c, helper.id, { finalText: "Kept." });
    await (h as Harness).restart();
    const tui = await (h as Harness).authed("cli");
    expect((await tui.call("helper.lastAnswer", { sessionId: helper.id })).answer).toEqual({
      text: "Kept.",
      outcome: "completed",
      at: "2026-11-27T09:00:00.000Z",
    });
    const mcp = await (h as Harness).authed("mcp");
    const r = await mcp.rpc("helper.lastAnswer", { sessionId: helper.id });
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
    expect(
      await tui.call("helper.lastAnswer", { sessionId: "01J0000000000000000000000A" }),
    ).toEqual({});
  });
});
