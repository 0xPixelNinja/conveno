import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STUCK_BUSY_MS } from "./server.js";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

interface Row {
  id: string;
  name: string;
  status: string;
  nativeId?: string;
  unreadCount?: number;
  wakeable?: boolean;
  awaitsFirstMessage?: boolean;
  pid?: number;
  awaySince?: string;
}

const bind = async (c: RawClient, params: Record<string, unknown>) =>
  (await c.call("session.bind", params)).session as Row | null;

const online = async (c: RawClient, cli?: string): Promise<Row[]> =>
  (await c.call("session.list", cli ? { cli } : {})).sessions as unknown as Row[];

const statusOf = async (c: RawClient, id: string): Promise<string | undefined> =>
  ((await c.call("session.list", { includeOffline: true })).sessions as unknown as Row[]).find(
    (s) => s.id === id,
  )?.status;

const byId = async (c: RawClient, id: string): Promise<Row | undefined> =>
  (await online(c)).find((s) => s.id === id);

describe("a codex window: one session across the MCP servers of its thread", () => {
  it("binds the thread by hook, merges a second MCP into it, and keeps the row until the last process leaves", async () => {
    const c = await h.authed();
    // The startup MCP has no thread yet.
    const a = (await register(c, { cli: "codex", hostPid: 900, pid: 1001, name: "alpha" })).session;
    expect(a.nativeId).toBeUndefined();
    // UserPromptSubmit of thread X: the hook binds the window's session to it.
    const hook = await bind(c, {
      cli: "codex",
      nativeId: "thread-x",
      hostPid: 900,
      turnStart: true,
    });
    expect(hook?.id).toBe(a.id);
    expect(hook?.nativeId).toBe("thread-x");
    await c.call("turn.start", { sessionId: a.id });
    // The thread's own MCP server registers: a row of its own for now.
    const b = (await register(c, { cli: "codex", hostPid: 900, pid: 1002, name: "beta" })).session;
    expect(b.id).not.toBe(a.id);
    // B holds mail, which must follow it into A.
    const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
    await c.call("message.send", {
      sessionId: peer.id,
      to: "beta",
      kind: "text",
      body: { text: "for the thread" },
    });
    // Its first tool call names the thread: B merges into A.
    const merged = await bind(c, {
      cli: "codex",
      nativeId: "thread-x",
      sessionId: b.id,
      pid: 1002,
      turnStart: true,
    });
    expect(merged?.id).toBe(a.id);
    const codex = await online(c, "codex");
    expect(codex.map((s) => s.id)).toEqual([a.id]);
    expect(codex[0]).toMatchObject({ name: "alpha" });
    // The mail arrives through the survivor.
    const inbox = await c.call("message.inbox", { sessionId: a.id });
    expect(JSON.stringify(inbox.messages)).toContain("for the thread");
    // B is gone for good.
    expect((await c.rpc("session.heartbeat", { sessionId: b.id })).error).toBeDefined();
    // The first MCP process leaves: the row stays, for the second process is attached.
    await c.call("session.unregister", { sessionId: a.id, pid: 1001 });
    expect((await byId(c, a.id))?.status).not.toBe("offline");
    // Stop for X resolves to A and sets it idle.
    const stop = await bind(c, {
      cli: "codex",
      nativeId: "thread-x",
      hostPid: 900,
      turnStart: false,
    });
    expect(stop?.id).toBe(a.id);
    expect(stop?.status).toBe("busy");
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    expect((await byId(c, a.id))?.status).toBe("idle");
    // The last process leaves while the app-server lives: the row is away, so a new process of the
    // same window takes it back as it was.
    await c.call("session.unregister", { sessionId: a.id, pid: 1002 });
    expect((await byId(c, a.id))?.awaySince).toBeDefined();
  });

  it("a merge moves the folded session's needs and the watches waiting for it", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "codex", hostPid: 900, pid: 1001, name: "alpha" })).session;
    await bind(c, { cli: "codex", nativeId: "thread-x", hostPid: 900, turnStart: true });
    await c.call("turn.start", { sessionId: a.id });
    const b = (await register(c, { cli: "codex", hostPid: 900, pid: 1002, name: "beta" })).session;
    // B is busy with a turn, waits on the person, and a peer waits for it to finish.
    await c.call("turn.start", { sessionId: b.id });
    const mcp = await h.authed("mcp");
    await mcp.call("needs.set", {
      sessionId: b.id,
      need: { id: "q1", kind: "question", text: "Which one?", allowText: true, answerable: "here" },
    });
    const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
    expect(
      (await c.call("session.notifyWhenDone", { sessionId: peer.id, target: "beta" })).done,
    ).toBe(false);
    const merged = await bind(c, {
      cli: "codex",
      nativeId: "thread-x",
      sessionId: b.id,
      pid: 1002,
      turnStart: true,
    });
    expect(merged?.id).toBe(a.id);
    const row = (await c.call("session.list", {})).sessions.find((s) => s.id === a.id);
    expect(row?.needsYou?.map((n) => n.id)).toEqual(["q1"]);
    // The survivor finishes: the peer that waited on B hears of it.
    await c.call("turn.end", { sessionId: a.id, allowContinue: false });
    const got = (await c.call("message.inbox", { sessionId: peer.id, unreadOnly: false })).messages;
    expect(JSON.stringify(got)).toContain("session.done");
  });

  it("keeps two windows on one app-server apart: each binds its own thread, nothing merges", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "codex", hostPid: 900, pid: 1001 })).session;
    const b = (await register(c, { cli: "codex", hostPid: 900, pid: 1002 })).session;
    // Both windows are new: a hook cannot tell which one it runs in.
    expect(
      await bind(c, { cli: "codex", nativeId: "thread-x", hostPid: 900, turnStart: true }),
    ).toBeNull();
    // Each thread's MCP server binds its own thread on its first tool call.
    expect(
      (await bind(c, { cli: "codex", nativeId: "thread-x", sessionId: a.id, turnStart: true }))?.id,
    ).toBe(a.id);
    expect(
      (await bind(c, { cli: "codex", nativeId: "thread-y", sessionId: b.id, turnStart: true }))?.id,
    ).toBe(b.id);
    expect((await online(c, "codex")).map((s) => s.id)).toEqual([a.id, b.id]);
    // Their hooks now find their own windows by thread.
    const stopX = await bind(c, { cli: "codex", nativeId: "thread-x", hostPid: 900 });
    const stopY = await bind(c, { cli: "codex", nativeId: "thread-y", hostPid: 900 });
    expect([stopX?.id, stopY?.id]).toEqual([a.id, b.id]);
    // A thread no window holds never moves one (not a turn start), and may move one on a turn start
    // only when that is unambiguous: with two bound windows it is not.
    expect(await bind(c, { cli: "codex", nativeId: "thread-z", hostPid: 900 })).toBeNull();
    expect(
      await bind(c, { cli: "codex", nativeId: "thread-z", hostPid: 900, turnStart: true }),
    ).toBeNull();
  });

  it("prefers the window that has no thread yet, and takes a lone bound one on a turn start", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "codex", hostPid: 900, pid: 1001 })).session;
    await bind(c, { cli: "codex", nativeId: "thread-x", sessionId: a.id, turnStart: true });
    const b = (await register(c, { cli: "codex", hostPid: 900, pid: 1002 })).session;
    // B has no thread: a prompt in a new thread is B's.
    expect(
      (await bind(c, { cli: "codex", nativeId: "thread-y", hostPid: 900, turnStart: true }))?.id,
    ).toBe(b.id);
    await c.call("session.unregister", { sessionId: b.id });
    // Only A is left and it is bound: a new thread in its window moves it (a new conversation).
    expect(
      (await bind(c, { cli: "codex", nativeId: "thread-z", hostPid: 900, turnStart: true }))?.id,
    ).toBe(a.id);
  });
});

describe("a grok window: /new starts another MCP and conversation under the same host", () => {
  it("attaches the new MCP, rebinds on SessionStart, ignores the old conversation and supersedes its watcher", async () => {
    const c = await h.authed();
    const first = (await register(c, { cli: "grok", hostPid: 700, pid: 1, name: "gwin" })).session;
    await bind(c, { cli: "grok", nativeId: "conv-x", hostPid: 700, turnStart: true });
    await c.call("turn.start", { sessionId: first.id });
    // The watcher for conversation X is waiting; the session is busy in X.
    const watcher = await h.authed();
    const w = await watcher.call("turn.wake", {
      sessionId: first.id,
      listenerId: "listener-x-0001",
      nativeId: "conv-x",
    });
    expect(w.superseded).toBe(false);

    // /new: a second MCP process under the same host process attaches to the same row.
    const second = (await register(c, { cli: "grok", hostPid: 700, pid: 2 })).session;
    expect(second.id).toBe(first.id);
    expect((await online(c, "grok")).map((s) => s.id)).toEqual([first.id]);
    // SessionStart of Y moves the row and clears the busy state X left.
    const moved = await bind(c, { cli: "grok", nativeId: "conv-y", hostPid: 700, turnStart: true });
    expect(moved).toMatchObject({ id: first.id, nativeId: "conv-y", status: "idle" });
    // A prompt in Y makes it busy; the old conversation finishing must not flip that.
    await c.call("turn.start", { sessionId: first.id });
    expect(await bind(c, { cli: "grok", nativeId: "conv-x", hostPid: 700 })).toBeNull();
    expect((await byId(c, first.id))?.status).toBe("busy");
    // The watcher of X learns it is superseded and gets nothing; Y's watcher is the one that serves.
    const old = await watcher.call("turn.wake", {
      sessionId: first.id,
      listenerId: "listener-x-0001",
      nativeId: "conv-x",
    });
    expect(old.superseded).toBe(true);
    expect(old.messages).toEqual([]);
    const fresh = await watcher.call("turn.wake", {
      sessionId: first.id,
      listenerId: "listener-y-0001",
      nativeId: "conv-y",
    });
    expect(fresh.superseded).toBe(false);
    // The old MCP process leaves; the row stays for the new one.
    await c.call("session.unregister", { sessionId: first.id, pid: 1 });
    expect((await byId(c, first.id))?.status).not.toBe("offline");
  });
});

describe("an opencode window: one row for every OpenCode session in the process", () => {
  it("follows the calling session, and the plugin's idle resolves without a tool call", async () => {
    const c = await h.authed();
    const row = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" })).session;
    for (const s of ["ses_1", "ses_2"]) {
      const r = await bind(c, {
        cli: "opencode",
        nativeId: s,
        sessionId: row.id,
        pid: 1,
        turnStart: true,
      });
      expect(r?.id).toBe(row.id);
    }
    const rows = await online(c, "opencode");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: row.id, nativeId: "ses_2" });
    // The plugin's idle for a third session, which never called a tool: still this window.
    const idle = await bind(c, {
      cli: "opencode",
      nativeId: "ses_3",
      hostPid: 500,
      cwd: "/w/a",
      turnStart: true,
    });
    expect(idle).toMatchObject({ id: row.id, nativeId: "ses_3" });
    // Its Title, Listen and other hooks reach the session it follows, and others reach nothing.
    expect(
      (await bind(c, { cli: "opencode", nativeId: "ses_3", hostPid: 500, cwd: "/w/a" }))?.id,
    ).toBe(row.id);
    expect(
      await bind(c, { cli: "opencode", nativeId: "ses_1", hostPid: 500, cwd: "/w/a" }),
    ).toBeNull();
  });

  it("attaches a second MCP of the same folder, and keeps another folder's server apart", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" })).session;
    const again = (await register(c, { cli: "opencode", hostPid: 500, pid: 2, cwd: "/w/a/" }))
      .session;
    const other = (await register(c, { cli: "opencode", hostPid: 500, pid: 3, cwd: "/w/b" }))
      .session;
    expect(again.id).toBe(a.id);
    expect(other.id).not.toBe(a.id);
  });
});

describe("an antigravity window: /new and /resume keep one row", () => {
  it("rebinds on a model call of the new conversation and supersedes the old relay", async () => {
    const c = await h.authed();
    const row = (await register(c, { cli: "antigravity", hostPid: 600, pid: 1 })).session;
    await bind(c, { cli: "antigravity", nativeId: "conv-1", hostPid: 600, turnStart: true });
    const relay = await h.authed();
    const live = await relay.call("turn.wake", {
      sessionId: row.id,
      listenerId: "relay-conv-1-aa",
      nativeId: "conv-1",
    });
    expect(live.superseded).toBe(false);
    // /new: the next model call carries the new conversation id.
    const moved = await bind(c, {
      cli: "antigravity",
      nativeId: "conv-2",
      hostPid: 600,
      turnStart: true,
    });
    expect(moved).toMatchObject({ id: row.id, nativeId: "conv-2" });
    expect((await online(c, "antigravity")).map((s) => s.id)).toEqual([row.id]);
    const old = await relay.call("turn.wake", {
      sessionId: row.id,
      listenerId: "relay-conv-1-aa",
      nativeId: "conv-1",
    });
    expect(old.superseded).toBe(true);
    // The old conversation's Stop does not touch the new one.
    expect(await bind(c, { cli: "antigravity", nativeId: "conv-1", hostPid: 600 })).toBeNull();
  });

  it("maps a hook run by agy's shared server to the window's row by its conversation", async () => {
    const c = await h.authed();
    const win = (await register(c, { cli: "antigravity", hostPid: 600, pid: 1, cwd: "/w/a" }))
      .session;
    await bind(c, { cli: "antigravity", nativeId: "conv-1", hostPid: 600, turnStart: true });
    // The shared server's own MCP server registered a row in the folder the server started in.
    const server = (await register(c, { cli: "antigravity", hostPid: 700, pid: 2, cwd: "/s" }))
      .session;
    const woken = { cli: "antigravity", nativeId: "conv-1", turnStart: true, holderOnly: true };
    expect((await bind(c, { ...woken, hostPid: 700 }))?.id).toBe(win.id);
    expect((await bind(c, { ...woken, ppid: 700 }))?.id).toBe(win.id);
    expect((await byId(c, server.id))?.nativeId).toBeUndefined();
    expect((await byId(c, win.id))?.nativeId).toBe("conv-1");
  });
});

describe("a claude window", () => {
  it("attaches a second MCP registration in the same process, so hooks are not ambiguous", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1 })).session;
    // /mcp reconnect: a new MCP process under the same claude process.
    const b = (await register(c, { cli: "claude", hostPid: 300, pid: 2 })).session;
    expect(b.id).toBe(a.id);
    expect((await online(c, "claude")).map((s) => s.id)).toEqual([a.id]);
    const found = (await c.call("session.byHost", { pid: 300 })).session as Row | null;
    expect(found?.id).toBe(a.id);
    // The old process exits: the session lives on with the new one.
    await c.call("session.unregister", { sessionId: a.id, pid: 1 });
    expect((await byId(c, a.id))?.status).not.toBe("offline");
  });

  it("SessionEnd clears a busy state: a hook of the current session ends the turn", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1 })).session;
    await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 300, turnStart: true });
    await c.call("turn.start", { sessionId: a.id });
    expect((await byId(c, a.id))?.status).toBe("busy");
    const own = await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 300 });
    await c.call("turn.end", { sessionId: (own as Row).id, allowContinue: false });
    expect((await byId(c, a.id))?.status).toBe("idle");
  });

  it("keeps the same session, its name and its mail when the conversation changes", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1, name: "keeper" })).session;
    const peer = (await register(c, { cli: "codex", hostPid: 301, name: "peer" })).session;
    await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 300, turnStart: true });
    await c.call("message.send", {
      sessionId: peer.id,
      to: "keeper",
      kind: "text",
      body: { text: "still here" },
    });
    // /clear: SessionStart with a new id; the busy turn of the old conversation is gone.
    await c.call("turn.start", { sessionId: a.id });
    const cleared = await bind(c, {
      cli: "claude",
      nativeId: "cc-2",
      hostPid: 300,
      turnStart: true,
    });
    expect(cleared).toMatchObject({
      id: a.id,
      name: "keeper",
      nativeId: "cc-2",
      status: "idle",
    });
    expect(cleared?.unreadCount).toBe(1);
  });
});

describe("two terminals on one conversation", () => {
  it("moves the id to the window whose hook asks, and leaves the other window its session", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1 })).session;
    const b = (await register(c, { cli: "claude", hostPid: 310, pid: 2 })).session;
    await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 300, turnStart: true });
    // The same conversation resumed in the second terminal.
    const moved = await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 310, turnStart: true });
    expect(moved).toMatchObject({ id: b.id, nativeId: "cc-1" });
    expect((await byId(c, a.id))?.nativeId).toBeUndefined();
  });
});

describe("attached processes", () => {
  it("a heartbeat with a pid keeps the session online, and a daemon restart learns the pids again", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1 })).session;
    await register(c, { cli: "claude", hostPid: 300, pid: 2 });
    // The second process keeps beating alone for longer than the offline limit.
    h.clock.ms += 40_000;
    await c.call("session.heartbeat", { sessionId: a.id, pid: 2 });
    h.clock.ms += 40_000;
    await c.call("session.heartbeat", { sessionId: a.id, pid: 2 });
    h.daemon.sweep();
    expect((await byId(c, a.id))?.status).not.toBe("offline");
    // Without a pid the session departs at once, as before.
    await c.call("session.unregister", { sessionId: a.id });
    expect(await byId(c, a.id)).toBeUndefined();
  });

  it("a dead attached process no longer holds the session open", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 11 })).session;
    await register(c, { cli: "claude", hostPid: 300, pid: 12 });
    h.dead.add(11);
    h.daemon.sweep();
    // Only 12 is left: its unregister makes the session away (the CLI still runs) ...
    await c.call("session.unregister", { sessionId: a.id, pid: 12 });
    expect((await byId(c, a.id))?.awaySince).toBeDefined();
    // ... and offline once the CLI is gone.
    h.dead.add(300);
    h.daemon.sweep();
    expect(await byId(c, a.id)).toBeUndefined();
  });
});

describe("stuck busy", () => {
  const keepAlive = async (c: RawClient, id: string) => {
    await c.call("session.heartbeat", { sessionId: id });
  };

  it("the sweep sets a busy session idle after 30 minutes without hook activity", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "grok", hostPid: 700, pid: 1 })).session;
    await c.call("turn.start", { sessionId: a.id });
    h.clock.ms += STUCK_BUSY_MS - 60_000;
    await keepAlive(c, a.id);
    h.daemon.sweep();
    expect((await byId(c, a.id))?.status).toBe("busy");
    h.clock.ms += 2 * 60_000;
    await keepAlive(c, a.id);
    h.daemon.sweep();
    expect((await byId(c, a.id))?.status).toBe("idle");
  });

  it("a hook's activity starts the 30 minutes again", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1 })).session;
    await c.call("turn.start", { sessionId: a.id });
    h.clock.ms += STUCK_BUSY_MS - 60_000;
    // A PostToolUse delivery.
    await c.call("message.deliver", { sessionId: a.id });
    await keepAlive(c, a.id);
    h.clock.ms += 5 * 60_000;
    await keepAlive(c, a.id);
    h.daemon.sweep();
    expect((await byId(c, a.id))?.status).toBe("busy");
    // A listener's poll is not hook activity.
    const l = await h.authed();
    for (let i = 0; i < 4; i++) {
      h.clock.ms += 10 * 60_000;
      await l.call("turn.wake", { sessionId: a.id, listenerId: "listener-poll-1" });
      await keepAlive(c, a.id);
    }
    h.daemon.sweep();
    expect((await byId(c, a.id))?.status).toBe("idle");
  });
});

describe("wakeable", () => {
  it("is false until something can wake the session, true while a listener is connected", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "codex", hostPid: 900, pid: 1 })).session;
    expect((await byId(c, a.id))?.wakeable).toBe(false);
    const l = await h.authed();
    await l.call("turn.wake", { sessionId: a.id, listenerId: "listener-live-1" });
    expect((await byId(c, a.id))?.wakeable).toBe(true);
    l.close();
    await new Promise((r) => setTimeout(r, 50));
    expect((await byId(c, a.id))?.wakeable).toBe(false);
  });
});

describe("awaitsFirstMessage", () => {
  it("is set on an Antigravity window with no conversation yet, and on the send result", async () => {
    const c = await h.authed();
    const sender = (await register(c, { cli: "claude", hostPid: 901, pid: 2 })).session;
    const agy = (await register(c, { cli: "antigravity", hostPid: 902, pid: 3 })).session;
    const other = (await register(c, { cli: "codex", hostPid: 903, pid: 4 })).session;
    expect((await byId(c, agy.id))?.awaitsFirstMessage).toBe(true);
    expect((await byId(c, other.id))?.awaitsFirstMessage).toBeUndefined();
    const sent = await c.call("message.send", {
      sessionId: sender.id,
      to: agy.id,
      kind: "text",
      body: { text: "hi" },
    });
    expect(sent.deliveredTo.awaitsFirstMessage).toBe(true);
    // Its first turn binds a conversation: no longer waiting for one.
    await c.call("session.setNative", { sessionId: agy.id, nativeId: "conv-1" });
    expect((await byId(c, agy.id))?.awaitsFirstMessage).toBeUndefined();
  });
});

describe("awaitsFirstMessage for a Codex window with its own server", () => {
  it("is set once a new Codex window has gone a while without its conversation", async () => {
    const c = await h.authed();
    const sender = (await register(c, { cli: "claude", hostPid: 921, pid: 2 })).session;
    const cx = (await register(c, { cli: "codex", hostPid: 922, pid: 3 })).session;
    // Just opened: the shared server normally shows its conversation in a moment.
    expect((await byId(c, cx.id))?.awaitsFirstMessage).toBeUndefined();
    h.clock.ms += 10_000;
    expect((await byId(c, cx.id))?.awaitsFirstMessage).toBe(true);
    const sent = await c.call("message.send", {
      sessionId: sender.id,
      to: cx.id,
      kind: "text",
      body: { text: "hi" },
    });
    expect(sent.deliveredTo).toMatchObject({ awaitsFirstMessage: true, cli: "codex" });
    // Its first prompt binds its conversation: it wakes from then on.
    await c.call("session.setNative", { sessionId: cx.id, nativeId: "thread-1" });
    expect((await byId(c, cx.id))?.awaitsFirstMessage).toBeUndefined();
  });
});

describe("awaitsFirstMessage for Grok on Windows", () => {
  it("is set on an idle Grok window with no watcher, and not on other computers", async () => {
    await h.stop();
    h = await startHarness({ platform: "win32" });
    const c = await h.authed();
    const sender = (await register(c, { cli: "claude", hostPid: 911, pid: 2 })).session;
    const grok = (await register(c, { cli: "grok", hostPid: 912, pid: 3 })).session;
    expect((await byId(c, grok.id))?.awaitsFirstMessage).toBe(true);
    const sent = await c.call("message.send", {
      sessionId: sender.id,
      to: grok.id,
      kind: "text",
      body: { text: "hi" },
    });
    expect(sent.deliveredTo.awaitsFirstMessage).toBe(true);
    expect(sent.deliveredTo.cli).toBe("grok");
    // Its watcher is running: the window wakes, so nothing waits for a first message.
    await c.call("turn.wake", { sessionId: grok.id, listenerId: "listener-1xxxx" });
    expect((await byId(c, grok.id))?.awaitsFirstMessage).toBeUndefined();
  });

  it("is not set on Linux or macOS", async () => {
    await h.stop();
    h = await startHarness({ platform: "linux" });
    const c = await h.authed();
    const grok = (await register(c, { cli: "grok", hostPid: 913, pid: 3 })).session;
    expect((await byId(c, grok.id))?.awaitsFirstMessage).toBeUndefined();
  });
});

describe("a hook that sends only its parent pid (no process walk)", () => {
  const ask = (c: RawClient, params: Record<string, unknown>) =>
    c.call("session.bind", params) as Promise<{ session: Row | null; needsHost?: boolean }>;

  /** One claude window (host 300) bound to cc-1, idle. */
  const idleWindow = async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, pid: 1 })).session;
    await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 300, turnStart: true });
    return { c, a };
  };

  it("answers at once when the parent pid is the holder's host (rule a)", async () => {
    const { c, a } = await idleWindow();
    const r = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 300, turnStart: true });
    expect(r.needsHost).toBeUndefined();
    expect(r.session?.id).toBe(a.id);
  });

  it("answers at once for a hook that starts no turn (rule b), whatever its parent", async () => {
    const { c, a } = await idleWindow();
    const r = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 4242, turnStart: false });
    expect(r.needsHost).toBeUndefined();
    expect(r.session?.id).toBe(a.id);
  });

  it("answers at once when the holder is already busy (rule c)", async () => {
    const { c, a } = await idleWindow();
    await c.call("turn.start", { sessionId: a.id });
    const r = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 4242, turnStart: true });
    expect(r.needsHost).toBeUndefined();
    expect(r.session?.id).toBe(a.id);
  });

  it("asks for the host when an idle conversation starts a turn from another parent", async () => {
    const { c } = await idleWindow();
    const r = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 4242, turnStart: true });
    expect(r).toMatchObject({ session: null, needsHost: true });
  });

  it("still moves a conversation resumed in a second window, after that window walks", async () => {
    const { c, a } = await idleWindow();
    const b = (await register(c, { cli: "claude", hostPid: 310, pid: 2 })).session;
    const first = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 311, turnStart: true });
    expect(first.needsHost).toBe(true);
    // The hook walked and found window B's host; the id moves there as it always did.
    const moved = await ask(c, { cli: "claude", nativeId: "cc-1", hostPid: 310, turnStart: true });
    expect(moved.session).toMatchObject({ id: b.id, nativeId: "cc-1" });
    expect((await byId(c, a.id))?.nativeId).toBeUndefined();
  });

  it("a stale id on an idle row cannot capture another window's turn start", async () => {
    const { c, a } = await idleWindow();
    const b = (await register(c, { cli: "claude", hostPid: 310, pid: 2 })).session;
    // A Stop of the old conversation, from anywhere, only reads: a stays the holder.
    const stop = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 311, turnStart: false });
    expect(stop.session?.id).toBe(a.id);
    // The turn start from B does not get A's session: it must walk.
    const start = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 311, turnStart: true });
    expect(start.session).toBeNull();
    expect(start.needsHost).toBe(true);
    expect((await byId(c, b.id))?.nativeId).toBeUndefined();
  });

  it("walks for an id nobody holds when a window could take it, not when none can", async () => {
    const { c } = await idleWindow();
    const start = await ask(c, { cli: "claude", nativeId: "cc-9", ppid: 300, turnStart: true });
    expect(start.needsHost).toBe(true);
    // Every window has a conversation already, so a hook that starts no turn changes nothing.
    const stop = await ask(c, { cli: "claude", nativeId: "cc-9", ppid: 300, turnStart: false });
    expect(stop.session).toBeNull();
    expect(stop.needsHost).toBeUndefined();
    // A window without a conversation might take it: walk.
    await register(c, { cli: "claude", hostPid: 320, pid: 3 });
    const maybe = await ask(c, { cli: "claude", nativeId: "cc-9", ppid: 321, turnStart: false });
    expect(maybe.needsHost).toBe(true);
  });

  it("answers none without a walk when no session of the CLI is online", async () => {
    const c = await h.authed();
    await register(c, { cli: "codex", hostPid: 900, pid: 1 });
    const r = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 300, turnStart: true });
    expect(r.session).toBeNull();
    expect(r.needsHost).toBeUndefined();
  });

  it("counts a host pid from the whole ancestor chain as the holder's", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "claude", hostPid: 300, hostPids: [301, 302], pid: 1 }))
      .session;
    await bind(c, { cli: "claude", nativeId: "cc-1", hostPid: 300, turnStart: true });
    const r = await ask(c, { cli: "claude", nativeId: "cc-1", ppid: 302, turnStart: true });
    expect(r.session?.id).toBe(a.id);
  });
});

describe("codex: the shared background server restarts under an open window", () => {
  const mail = (c: RawClient, from: string, to: string, text: string) =>
    c.call("message.send", { sessionId: from, to, kind: "text", body: { text } });
  const ask = async (c: RawClient, peer: Row) => {
    const worker = (await register(c, { cli: "codex", hostPid: 900, pid: 1001 })).session;
    await bind(c, { cli: "codex", nativeId: "thread-x", hostPid: 900, turnStart: true });
    await mail(c, peer.id, worker.name, "do the thing");
    // The message is handed over, and the peer waits for the turn that carries it to end.
    await c.call("turn.wake", { sessionId: worker.id, listenerId: "listener-cx-0001" });
    const watch = await c.call("session.notifyWhenDone", { sessionId: peer.id, target: worker.id });
    expect(watch.done).toBe(false);
    return { worker };
  };
  const doneFor = async (c: RawClient, peer: Row) =>
    (await c.call("message.inbox", { sessionId: peer.id, unreadOnly: false })).messages.filter(
      (m) => m.kind === "system" && m.body.event === "session.done",
    );

  it("the window's MCP server registering under the new host takes the same session over", async () => {
    const c = await h.authed();
    const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
    const { worker } = await ask(c, peer);
    // Codex updated itself: the old server and its MCP process are gone, a new pair starts.
    h.dead.add(900);
    h.dead.add(1001);
    const again = (await register(c, { cli: "codex", hostPid: 950, pid: 1002 })).session;
    expect(again.id).toBe(worker.id);
    expect(again.nativeId).toBe("thread-x");
    expect((await online(c, "codex")).map((r) => r.id)).toEqual([worker.id]);
    // The turn that was running ends under the new host: the peer hears it finished.
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "done after the restart",
    });
    expect(await doneFor(c, peer)).toHaveLength(1);
  });

  it("a hook of the conversation under the new host folds the new session into the old one, with its watchers", async () => {
    const c = await h.authed();
    const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
    const { worker } = await ask(c, peer);
    h.dead.add(900);
    h.dead.add(1001);
    // Too long ago to take over at registration: the new MCP server is a session of its own.
    h.clock.ms += 10 * 60_000;
    const fresh = (await register(c, { cli: "codex", hostPid: 950, pid: 1002 })).session;
    expect(fresh.id).not.toBe(worker.id);
    // The window's Stop (not a turn start) names the conversation.
    const stop = await bind(c, { cli: "codex", nativeId: "thread-x", hostPid: 950 });
    expect(stop?.id).toBe(worker.id);
    expect((await online(c, "codex")).map((r) => r.id)).toEqual([worker.id]);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "done",
    });
    expect(await doneFor(c, peer)).toHaveLength(1);
  });

  it("does not guess when two windows of the folder lost their host", async () => {
    const c = await h.authed();
    await register(c, { cli: "codex", hostPid: 900, pid: 1001 });
    await bind(c, { cli: "codex", nativeId: "thread-x", hostPid: 900, turnStart: true });
    const b = (await register(c, { cli: "codex", hostPid: 900, pid: 1002, name: "second" }))
      .session;
    await bind(c, {
      cli: "codex",
      nativeId: "thread-y",
      hostPid: 900,
      sessionId: b.id,
      pid: 1002,
      turnStart: true,
    });
    h.dead.add(900);
    h.dead.add(1001);
    h.dead.add(1002);
    const fresh = (await register(c, { cli: "codex", hostPid: 950, pid: 1003 })).session;
    expect(fresh.nativeId).toBeUndefined();
  });
});

describe("opencode windows: each window of a folder has a session of its own", () => {
  const win = async (c: RawClient, windowPid: number, over: Record<string, unknown> = {}) =>
    (await c.call("session.window", { cli: "opencode", cwd: "/w/a", windowPid, ...over }))
      .session as Row | null;

  it("gives the folder's session to the first window and none while the folder has no session", async () => {
    const c = await h.authed();
    expect(await win(c, 7001)).toBeNull();
    const mcp = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" })).session;
    expect((await win(c, 7001))?.id).toBe(mcp.id);
    // The same window asking again, from another folder spelling, is the same session.
    expect((await win(c, 7001, { cwd: "/w/a/" }))?.id).toBe(mcp.id);
    expect(await online(c, "opencode")).toHaveLength(1);
    expect(await win(c, 7001, { cwd: "/w/b" })).toBeNull();
  });

  it("gives a second window a session of its own, a copy of the folder's, and keeps both apart", async () => {
    const c = await h.authed();
    const mcp = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" })).session;
    const one = await win(c, 7001);
    const two = await win(c, 7002);
    expect(one?.id).toBe(mcp.id);
    expect(two?.id).not.toBe(mcp.id);
    const rows = (await online(c, "opencode")) as Array<Row & { cwd?: string; hostPid?: number }>;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === two?.id)).toMatchObject({ cwd: "/w/a", hostPid: 500 });
    // Asking again does not make more.
    await win(c, 7002);
    expect(await online(c, "opencode")).toHaveLength(2);
    // A third window is a third session.
    expect(new Set([one?.id, two?.id, (await win(c, 7003))?.id]).size).toBe(3);
  });

  it("follows the conversation a window shows, and a conversation another live window holds stays there", async () => {
    const c = await h.authed();
    await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" });
    const one = await win(c, 7001, { nativeId: "ses_x" });
    expect(one?.nativeId).toBe("ses_x");
    const two = await win(c, 7002);
    expect(await win(c, 7002, { nativeId: "ses_x" })).toMatchObject({ id: two?.id });
    expect((await byId(c, one?.id as string))?.nativeId).toBe("ses_x");
    expect((await byId(c, two?.id as string))?.nativeId).toBeUndefined();
    // Window one went away: window two may take the conversation.
    h.dead.add(7001);
    const taken = await win(c, 7002, { nativeId: "ses_x" });
    expect(taken).toMatchObject({ id: two?.id, nativeId: "ses_x" });
    expect((await byId(c, one?.id as string))?.nativeId).toBeUndefined();
  });

  it("a wake that made the session busy is not cleared when the window binds the new conversation", async () => {
    const c = await h.authed();
    await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" });
    const one = await win(c, 7001, { nativeId: "ses_old" });
    await c.call("turn.start", { sessionId: one?.id });
    const bound = await win(c, 7001, { nativeId: "ses_new" });
    expect(bound).toMatchObject({ id: one?.id, nativeId: "ses_new", status: "busy" });
  });

  it("the server plugin's hooks find the right row: by conversation, else the window with none", async () => {
    const c = await h.authed();
    await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" });
    const one = await win(c, 7001, { nativeId: "ses_x" });
    const two = await win(c, 7002);
    const hook = (nativeId: string, turnStart = false, over: Record<string, unknown> = {}) =>
      bind(c, { cli: "opencode", nativeId, hostPid: 500, cwd: "/w/a", turnStart, ...over });
    // A conversation a row holds.
    expect((await hook("ses_x"))?.id).toBe(one?.id);
    // A new conversation a person starts goes to the window that has none yet.
    expect((await hook("ses_y", true))?.id).toBe(two?.id);
    // Now both hold one: a third one cannot be told apart, so nobody gets it.
    expect(await hook("ses_z", true)).toBeNull();
  });

  it("holderOnly answers a session that holds the conversation and never takes one for a window", async () => {
    const c = await h.authed();
    await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" });
    const one = await win(c, 7001);
    const rearm = (nativeId: string, over: Record<string, unknown> = {}) =>
      bind(c, {
        cli: "opencode",
        nativeId,
        hostPid: 500,
        cwd: "/w/a",
        turnStart: true,
        holderOnly: true,
        ...over,
      });
    // The window is on its home screen: an old conversation is not given to it.
    expect(await rearm("ses_old")).toBeNull();
    expect(await rearm("ses_old", { ppid: 500, hostPid: undefined })).toBeNull();
    expect((await byId(c, one?.id as string))?.nativeId).toBeUndefined();
    // Once the window holds it, re-arming finds it.
    await win(c, 7001, { nativeId: "ses_old" });
    expect((await rearm("ses_old"))?.id).toBe(one?.id);
  });

  it("a message for one window wakes that window's listener only", async () => {
    const c = await h.authed();
    await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" });
    const one = (await win(c, 7001)) as Row;
    const two = (await win(c, 7002)) as Row;
    const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
    const l1 = await h.authed();
    const l2 = await h.authed();
    await l1.call("turn.wake", { sessionId: one.id, listenerId: "listener-one-0001" });
    await l2.call("turn.wake", { sessionId: two.id, listenerId: "listener-two-0001" });
    await c.call("message.send", {
      sessionId: peer.id,
      to: two.name,
      kind: "text",
      body: { text: "for window two" },
    });
    const got2 = await l2.call("turn.wake", { sessionId: two.id, listenerId: "listener-two-0001" });
    const got1 = await l1.call("turn.wake", { sessionId: one.id, listenerId: "listener-one-0001" });
    expect(JSON.stringify(got2.messages)).toContain("for window two");
    expect(got2.superseded).toBe(false);
    expect(got1.messages).toEqual([]);
    expect(got1.superseded).toBe(false);
  });

  describe("liveness", () => {
    it("a second window's session needs no heartbeat while its window lives, and goes with it", async () => {
      const c = await h.authed();
      await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" });
      await win(c, 7001);
      const two = (await win(c, 7002)) as Row;
      h.clock.ms += 120_000;
      // The folder's MCP process keeps heartbeating; the copy has none.
      const mcp = (await online(c, "opencode")).find((r) => r.id !== two.id) as Row;
      await c.call("session.heartbeat", { sessionId: mcp.id, pid: 1 });
      h.daemon.sweep();
      expect((await byId(c, two.id))?.status).not.toBe("offline");
      h.dead.add(7002);
      h.daemon.sweep();
      expect(await byId(c, two.id)).toBeUndefined();
      expect((await byId(c, mcp.id))?.status).not.toBe("offline");
    });

    it("the folder's session goes offline when its last window closes, though the service's MCP server runs on, and the next window takes it back", async () => {
      const c = await h.authed();
      const mcp = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" }))
        .session;
      const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
      await win(c, 7001);
      h.dead.add(7001);
      h.daemon.sweep();
      expect(await statusOf(c, mcp.id)).toBe("offline");
      // The service's MCP server and its wake listener keep asking: nothing brings it back.
      expect((await c.rpc("session.heartbeat", { sessionId: mcp.id, pid: 1 })).error).toBeDefined();
      expect(
        (await c.rpc("turn.wake", { sessionId: mcp.id, listenerId: "listener-svc-0001" })).error,
      ).toBeDefined();
      h.clock.ms += 120_000;
      h.daemon.sweep();
      expect(await statusOf(c, mcp.id)).toBe("offline");
      // A message waits for the window instead of running a turn without one.
      await c.call("message.send", {
        sessionId: peer.id,
        to: mcp.name,
        kind: "text",
        body: { text: "while closed" },
      });
      expect(await statusOf(c, mcp.id)).toBe("offline");
      // The next window of the folder takes the session, and its mail, back.
      const back = await win(c, 7005);
      expect(back?.id).toBe(mcp.id);
      expect(back?.status).toBe("idle");
      const got = await c.call("turn.wake", { sessionId: mcp.id, listenerId: "listener-new-0001" });
      expect(JSON.stringify(got.messages)).toContain("while closed");
    });

    it("a new window with another conversation does not get the closed window's old mail", async () => {
      const c = await h.authed();
      const mcp = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" }))
        .session;
      const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
      await win(c, 7001, { nativeId: "conv-a" });
      h.dead.add(7001);
      h.daemon.sweep();
      expect(await statusOf(c, mcp.id)).toBe("offline");
      await c.call("message.send", {
        sessionId: peer.id,
        to: mcp.name,
        kind: "text",
        body: { text: "for conv-a" },
      });
      await win(c, 7005, { nativeId: "conv-b" });
      const got = await c.call("turn.wake", { sessionId: mcp.id, listenerId: "listener-new-0002" });
      expect(JSON.stringify(got.messages)).not.toContain("for conv-a");
    });

    it("an OpenCode that finds no window (older OpenCode, no window plugin) goes offline, and the service's wake listener cannot bring it back", async () => {
      const c = await h.authed();
      const mcp = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" }))
        .session;
      await c.call("turn.wake", { sessionId: mcp.id, listenerId: "listener-svc-0002" });
      // The service stays alive (host 500); the MCP server left because no window is open.
      await c.call("session.unregister", { sessionId: mcp.id, pid: 1 });
      expect(await statusOf(c, mcp.id)).toBe("offline");
      expect(
        (await c.rpc("turn.wake", { sessionId: mcp.id, listenerId: "listener-svc-0002" })).error,
      ).toBeDefined();
      expect(await statusOf(c, mcp.id)).toBe("offline");
      // A window opens: its MCP server registers again and gets the same session back.
      const again = (
        await register(c, {
          cli: "opencode",
          hostPid: 500,
          pid: 2,
          cwd: "/w/a",
          resume: { sessionId: mcp.id },
        })
      ).session;
      expect(again.id).toBe(mcp.id);
      expect(await statusOf(c, mcp.id)).toBe("idle");
    });

    it("hands the folder's MCP server to the other window when the first window goes", async () => {
      const c = await h.authed();
      const mcp = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" }))
        .session;
      await win(c, 7001);
      const two = (await win(c, 7002)) as Row;
      const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
      await c.call("message.send", {
        sessionId: peer.id,
        to: (await byId(c, mcp.id))?.name,
        kind: "text",
        body: { text: "for the first window" },
      });
      h.dead.add(7001);
      h.daemon.sweep();
      // One window is left, so one session is: the first folds into the second, with its mail.
      expect((await online(c, "opencode")).map((r) => r.id)).toEqual([two.id]);
      const inbox = await c.call("message.inbox", { sessionId: two.id });
      expect(JSON.stringify(inbox.messages)).toContain("for the first window");
      // The MCP server finds its session gone and registers again into the survivor.
      const again = (await register(c, { cli: "opencode", hostPid: 500, pid: 1, cwd: "/w/a" }))
        .session;
      expect(again.id).toBe(two.id);
    });
  });

  describe("a window restarted across a daemon restart", () => {
    it("a turn-start bind from a new live host takes over the old row and never gets the dead pid", async () => {
      const c = await h.authed();
      const old = (await register(c, { cli: "claude", hostPid: 100, pid: 101 })).session;
      await bind(c, { cli: "claude", nativeId: "conv-1", hostPid: 100, turnStart: true });
      await h.restart();
      h.dead.add(100);
      h.dead.add(101);
      const c2 = await h.authed();
      const s = (
        await c2.call("session.bind", {
          cli: "claude",
          nativeId: "conv-1",
          hostPid: 200,
          turnStart: true,
        })
      ).session as { id: string; hostPid?: number } | null;
      expect(s?.id).toBe(old.id);
      expect(s?.hostPid).toBe(200);
    });

    it("a row whose host died before the restart is offline right after the start", async () => {
      const c = await h.authed();
      const old = (await register(c, { cli: "claude", hostPid: 100, pid: 101 })).session;
      await bind(c, { cli: "claude", nativeId: "conv-1", hostPid: 100, turnStart: true });
      h.dead.add(100);
      h.dead.add(101);
      await h.restart();
      const c2 = await h.authed();
      const listed = await online(c2, "claude");
      expect(listed.map((r) => r.id)).not.toContain(old.id);
    });
  });
});
