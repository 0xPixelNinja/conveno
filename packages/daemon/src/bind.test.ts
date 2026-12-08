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
  isOrchestrator: boolean;
  unreadCount?: number;
  wakeable?: boolean;
  pid?: number;
  awaySince?: string;
}

const bind = async (c: RawClient, params: Record<string, unknown>) =>
  (await c.call("session.bind", params)).session as Row | null;

const online = async (c: RawClient, cli?: string): Promise<Row[]> =>
  (await c.call("session.list", cli ? { cli } : {})).sessions as unknown as Row[];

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
    // B holds mail and the lead; both must follow it into A.
    const peer = (await register(c, { cli: "claude", hostPid: 50, name: "peer" })).session;
    await c.call("message.send", {
      sessionId: peer.id,
      to: "beta",
      kind: "text",
      body: { text: "for the thread" },
    });
    await c.call("orchestrator.claim", { sessionId: b.id });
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
    expect(codex[0]).toMatchObject({ name: "alpha", isOrchestrator: true });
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
