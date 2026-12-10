import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ObservedThread, ObserverSink } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { FakeServer, FakeServerError, HANG } from "./app-server/fake-server.js";
import { createCodexAdapter, wakeCodexThread } from "./index.js";
import { type CodexObserver, createCodexObserver } from "./observer.js";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 1500) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await tick(5);
  }
}

interface Rig {
  server: FakeServer;
  obs: CodexObserver;
  events: string[];
  threads: ObservedThread[];
  logs: string[];
  wakes: string[];
  opened: string[];
}
const open: CodexObserver[] = [];
function rig(over: Parameters<typeof createCodexObserver>[0] = {}, throwing = false): Rig {
  const server = new FakeServer();
  const obs = createCodexObserver({
    connect: server.connect,
    pollMs: 40,
    backoff: { firstMs: 20, maxMs: 80 },
    requestTimeoutMs: 300,
    ...over,
  });
  open.push(obs);
  const r: Rig = { server, obs, events: [], threads: [], logs: [], wakes: [], opened: [] };
  const sink: ObserverSink = {
    thread: (t) => {
      r.threads.push(t);
      r.events.push(`thread:${t.nativeId}:${t.active}:${t.waitingOn.join("+")}`);
      if (throwing) throw new Error("boom");
    },
    threadGone: (id) => r.events.push(`gone:${id}`),
    threadOpened: (t) => r.opened.push(`open:${t.nativeId}:${t.cwd}`),
    threadClosed: (id) => r.opened.push(`close:${id}`),
    wakeStarted: (id, w) => {
      r.wakes.push(`${id}:${w}`);
      if (throwing) throw new Error("boom");
    },
    log: (l) => r.logs.push(l),
  };
  obs.start(sink);
  return r;
}
afterEach(async () => {
  for (const o of open.splice(0)) await o.stop();
});

const idle = { type: "idle" };
const active = (...flags: string[]) => ({ type: "active", activeFlags: flags });
const userTurn = (clientId: string | null) => ({
  id: "t1",
  status: "inProgress",
  items: [{ type: "userMessage", id: "i1", clientId, content: [] }],
});

describe("observer state", () => {
  it("reports the initial state of loaded watched threads only", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.server.threads.set("b", active());
    r.obs.watch(["a", "c"]);
    await until(() => r.events.length >= 1);
    await tick(30);
    expect(r.events).toEqual(["thread:a:false:"]);
    expect(r.server.methods().slice(0, 2)).toEqual(["initialize", "thread/loaded/list"]);
    expect(r.server.notifications[0]?.method).toBe("initialized");
    expect(r.server.requests[0]?.params).toMatchObject({
      clientInfo: { name: "conveno" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
  });

  it("follows status changes, flags, notLoaded and closed", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.push("thread/status/changed", { threadId: "a", status: active("waitingOnApproval") });
    r.server.push("thread/status/changed", {
      threadId: "a",
      status: active("waitingOnApproval", "waitingOnUserInput"),
    });
    r.server.push("thread/status/changed", { threadId: "other", status: active() });
    r.server.push("thread/status/changed", { threadId: "a", status: { type: "notLoaded" } });
    r.server.push("thread/status/changed", { threadId: "a", status: idle });
    r.server.push("thread/closed", { threadId: "a" });
    await until(() => r.events.length === 6);
    expect(r.events).toEqual([
      "thread:a:false:",
      "thread:a:true:approval",
      "thread:a:true:approval+question",
      "gone:a",
      "thread:a:false:",
      "gone:a",
    ]);
  });

  it("reads a waiting thread again, so a server restart behind the proxy ends the wait", async () => {
    const r = rig();
    r.server.threads.set("a", active("waitingOnApproval"));
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    // The server restarted behind the proxy: no close, no status change, the thread is idle now.
    r.server.threads.set("a", idle);
    await until(() => r.events.length === 2);
    expect(r.events).toEqual(["thread:a:true:approval", "thread:a:false:"]);
    // Nothing waits any more: no more reads.
    const reads = r.server.methods().filter((m) => m === "thread/read").length;
    await tick(150);
    expect(r.server.methods().filter((m) => m === "thread/read").length).toBe(reads);
  });

  it("reports a waiting thread the restarted server no longer knows as gone", async () => {
    const r = rig();
    r.server.threads.set("a", active("waitingOnUserInput"));
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.threads.delete("a");
    await until(() => r.events.length === 2);
    expect(r.events[1]).toBe("gone:a");
  });

  it("picks up ids added while connected and tolerates a throwing sink", async () => {
    const r = rig({}, true);
    r.server.threads.set("a", idle);
    r.server.threads.set("b", active());
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.obs.watch(["a", "b"]);
    await until(() => r.events.length === 2);
    expect(r.events[1]).toBe("thread:b:true:");
  });

  it("answers server requests with an error and never resumes or starts anything", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.serverRequest(5, "item/commandExecution/requestApproval");
    await until(() => (r.server.sessions[0]?.replies.length ?? 0) === 1);
    expect(
      ((r.server.sessions[0]?.replies[0] ?? {}) as { error?: { code: number } }).error?.code,
    ).toBe(-32601);
    await r.obs.wake({ nativeId: "a", text: "hi", wakeId: "w1" });
    const banned = ["thread/resume", "thread/start", "turn/start"];
    expect(r.server.methods().filter((m) => banned.includes(m))).toEqual([]);
  });
});

describe("observer connection", () => {
  it("logs a missing daemon once and connects when it appears", async () => {
    const r = rig();
    r.server.down = true;
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await tick(120);
    expect(r.logs.filter((l) => /no daemon/.test(l))).toHaveLength(1);
    r.server.down = false;
    await until(() => r.events.length === 1);
  });

  it("says plainly that Codex's folder path is too long for its background server", async () => {
    const long = `/tmp/${"x".repeat(120)}`;
    const r = rig({ connect: undefined, env: { CODEX_HOME: long }, platform: "linux" });
    r.obs.watch(["a"]);
    await until(() => r.logs.length > 0);
    expect(r.logs[0]).toMatch(/path is too long/);
    expect(r.obs.pathTooLong?.()).toBe(true);
  });

  it("reports threadGone then reconnects and re-reports", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.dropAll();
    await until(() => r.events.length === 3);
    expect(r.events).toEqual(["thread:a:false:", "gone:a", "thread:a:false:"]);
    expect(r.server.connectCount).toBe(2);
  });

  it("disconnects when the watch set is empty and stays off", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.obs.watch([]);
    await until(() => r.server.live.length === 0);
    await tick(100);
    expect(r.server.connectCount).toBe(1);
    r.obs.watch(["a"]);
    await until(() => r.server.connectCount === 2);
  });

  it("stop closes the connection and no timers or pending wakes remain", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBe("queued");
    await r.obs.stop();
    await until(() => r.server.live.length === 0);
    const count = r.server.requests.length;
    await tick(150);
    expect(r.server.requests.length).toBe(count);
    expect(r.server.connectCount).toBe(1);
  });
});

describe("observer wake", () => {
  it("queues with a conveno client id and confirms after the turn shows it", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    expect(await r.obs.wake({ nativeId: "a", text: "hello", wakeId: "w1" })).toBe("queued");
    const add = r.server.requests.find((q) => q.method === "thread/queue/add");
    expect(add?.params).toEqual({
      threadId: "a",
      input: [{ type: "text", text: "hello", text_elements: [] }],
      clientUserMessageId: "conveno-w1",
    });
    await tick(30);
    expect(r.wakes).toEqual([]);
    r.server.turns.set("a", [userTurn("conveno-w1")]);
    r.server.push("thread/status/changed", { threadId: "a", status: active() });
    await until(() => r.wakes.length === 1);
    expect(r.wakes).toEqual(["a:w1"]);
    const listCalls = r.server.methods().filter((m) => m === "thread/turns/list").length;
    await tick(120);
    expect(r.wakes).toEqual(["a:w1"]);
    expect(r.server.methods().filter((m) => m === "thread/turns/list").length).toBe(listCalls);
    expect(r.server.requests.find((q) => q.method === "thread/turns/list")?.params).toEqual({
      threadId: "a",
      limit: 5,
      sortDirection: "desc",
      itemsView: "summary",
    });
  });

  it("does not confirm on the TUI's own random client id, and polls", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    await r.obs.wake({ nativeId: "a", text: "hello", wakeId: "w1" });
    r.server.turns.set("a", [userTurn("2f1c7d9a-aaaa-bbbb-cccc-0123456789ab")]);
    r.server.push("thread/status/changed", { threadId: "a", status: active() });
    await tick(120);
    expect(r.wakes).toEqual([]);
    r.server.turns.set("a", [userTurn("2f1c7d9a"), userTurn("conveno-w1")]);
    await until(() => r.wakes.length === 1);
  });

  it("drops pending wakes older than a day", async () => {
    let t = 1_000_000;
    const r = rig({ now: () => t });
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    await r.obs.wake({ nativeId: "a", text: "x", wakeId: "old" });
    t += 25 * 3600 * 1000;
    await tick(100);
    r.server.turns.set("a", [userTurn("conveno-old")]);
    await tick(120);
    expect(r.wakes).toEqual([]);
  });

  it("maps a timeout to unknown and still confirms it later", async () => {
    const r = rig({ requestTimeoutMs: 60 });
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.handlers.set("thread/queue/add", () => HANG);
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w9" })).toBe("unknown");
    r.server.turns.set("a", [userTurn("conveno-w9")]);
    await until(() => r.wakes.length === 1);
  });

  it("maps ephemeral to unsupported and other errors to undefined", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.handlers.set("thread/queue/add", (p) => {
      throw new FakeServerError(
        -32600,
        `ephemeral thread does not support queued submissions: ${p.threadId}`,
      );
    });
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBe("unsupported");
    r.server.handlers.delete("thread/queue/add");
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBeUndefined();
    r.server.handlers.set("thread/queue/add", () => {
      throw new FakeServerError(-32600, "thread not found: a");
    });
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBeUndefined();
  });

  it("returns undefined when the connection drops before an answer", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    r.server.handlers.set("thread/queue/add", () => {
      r.server.dropAll();
      return HANG;
    });
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBeUndefined();
  });

  it("returns undefined with no daemon, connecting once per second at most", async () => {
    const r = rig();
    r.server.down = true;
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBeUndefined();
    r.server.down = false;
    // Inside the one-second gap: no new attempt.
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBeUndefined();
    expect(r.server.connectCount).toBe(0);
  });

  it("connects for a wake with nothing watched, then closes again", async () => {
    const r = rig();
    expect(await r.obs.wake({ nativeId: "a", text: "x", wakeId: "w" })).toBe("queued");
    r.server.turns.set("a", [userTurn("conveno-w")]);
    await until(() => r.wakes.length === 1);
    await until(() => r.server.live.length === 0);
  });
});

describe("daemonWake fallback", () => {
  it("falls back to codex queue when the observer has no connection", async () => {
    // The module-level observer finds no socket in this empty home.
    const home = await mkdtemp(join(tmpdir(), "conveno-obs-"));
    try {
      const calls: string[][] = [];
      const noDaemon = createCodexObserver({ home, env: {}, platform: "linux" });
      open.push(noDaemon);
      expect(await noDaemon.wake({ nativeId: "t", text: "hi", wakeId: "w" })).toBeUndefined();
      const out = await wakeCodexThread({
        nativeId: "t",
        text: "hi",
        platform: "linux",
        env: { PATH: "/fake" },
        isFile: (p) => p === "/fake/codex",
        run: async (_f, args) => {
          calls.push(args);
          return 0;
        },
      });
      expect(out).toBe("queued");
      expect(calls[0]?.slice(0, 3)).toEqual(["queue", "--thread", "t"]);
      expect(typeof createCodexAdapter().observer.wake).toBe("function");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

const win = (cwd: string, extra: Record<string, unknown> = {}) => ({
  cwd,
  originator: "codex-tui",
  threadSource: "user",
  ephemeral: false,
  parentThreadId: null,
  turns: [],
  ...extra,
});

describe("observer windows", () => {
  it("stays disconnected with no Codex session, connects once one is online", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch([], { online: 0 });
    await tick(60);
    expect(r.server.connectCount).toBe(0);
    r.obs.watch([], { online: 1 });
    await until(() => r.opened.length === 1);
    expect(r.opened).toEqual(["open:a:/w/one"]);
  });

  it("lists loaded windows on connect and keeps only a person's windows", async () => {
    const r = rig();
    for (const [id, over] of [
      ["w1", {}],
      ["w2", {}],
      ["title", { ephemeral: true, threadSource: "thread_title" }],
      ["child", { parentThreadId: "w1" }],
      ["agent", { threadSource: "subagent" }],
      ["ide", { originator: "codex_vscode" }],
      ["nocwd", { cwd: "" }],
    ] as const) {
      r.server.threads.set(id, idle);
      r.server.info.set(id, win("/w/one", over));
    }
    r.obs.watch([], { online: 1 });
    await until(() => r.opened.length === 2);
    await tick(30);
    expect(r.opened).toEqual(["open:w1:/w/one", "open:w2:/w/one"]);
  });

  it("follows thread/started, closed and a resume's status change", async () => {
    const r = rig();
    r.obs.watch([], { online: 1 });
    await until(() => r.server.methods().includes("thread/loaded/list"));
    await tick(20);
    r.server.push("thread/started", { thread: { id: "n1", status: idle, ...win("/w/two") } });
    r.server.push("thread/started", {
      thread: { id: "t", status: idle, ...win("/w/two", { ephemeral: true }) },
    });
    await until(() => r.opened.length === 1);
    expect(r.opened).toEqual(["open:n1:/w/two"]);
    r.server.push("thread/started", { thread: { id: "n1", status: idle, ...win("/w/two") } });
    r.server.push("thread/closed", { threadId: "n1" });
    await until(() => r.opened.length === 2);
    expect(r.opened[1]).toBe("close:n1");
    // `codex resume`: no thread/started, only a status change from notLoaded to idle.
    r.server.threads.set("n1", idle);
    r.server.info.set("n1", win("/w/two", { turns: [{ id: "t1" }] }));
    r.server.push("thread/status/changed", { threadId: "n1", status: idle });
    await until(() => r.opened.length === 3);
    expect(r.opened[2]).toBe("open:n1:/w/two");
    // The title helper's own status changes are read once, then ignored.
    r.server.threads.set("t", idle);
    r.server.info.set("t", win("/w/two", { ephemeral: true }));
    const reads = () => r.server.methods().filter((m) => m === "thread/read").length;
    r.server.push("thread/status/changed", { threadId: "t", status: active() });
    await until(() => reads() >= 1);
    const n = reads();
    r.server.push("thread/status/changed", { threadId: "t", status: idle });
    await tick(40);
    expect(reads()).toBe(n);
  });

  it("closes every window when the connection is lost and lists them again", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch([], { online: 1 });
    await until(() => r.opened.length === 1);
    r.server.dropAll();
    await until(() => r.opened.length === 3);
    expect(r.opened).toEqual(["open:a:/w/one", "close:a", "open:a:/w/one"]);
  });

  it("lists windows again while connected, so a restarted server's windows are found", async () => {
    const r = rig({ syncMs: 40 });
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch([], { online: 1 });
    await until(() => r.opened.length === 1);
    // The server updated itself behind the proxy: the connection stays, nothing is pushed, the old
    // window's thread is gone and a new window's thread is loaded.
    r.server.threads.delete("a");
    r.server.threads.set("b", idle);
    r.server.info.set("b", win("/w/one"));
    await until(() => r.opened.length === 3);
    expect(r.opened).toEqual(["open:a:/w/one", "close:a", "open:b:/w/one"]);
    expect(r.server.connectCount).toBe(1);
  });

  it("connects again when the server behind the connection stops answering", async () => {
    const r = rig({ syncMs: 40 });
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch([], { online: 1 });
    await until(() => r.opened.length === 1);
    const list = r.server.handlers.get("thread/loaded/list");
    r.server.handlers.set("thread/loaded/list", () => HANG);
    await until(() => r.logs.some((l) => l.includes("did not answer")), 3000);
    r.server.handlers.set("thread/loaded/list", list as NonNullable<typeof list>);
    r.server.threads.set("b", idle);
    r.server.info.set("b", win("/w/one"));
    await until(() => r.opened.includes("open:b:/w/one"), 3000);
    expect(r.server.connectCount).toBeGreaterThanOrEqual(2);
    expect(r.logs.filter((l) => l === "codex app-server: connected").length).toBeGreaterThanOrEqual(
      2,
    );
    // The window that is still loaded was never closed.
    expect(r.opened).not.toContain("close:a");
  });

  it("closes a window missing from the list after a reconnect", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch([], { online: 1 });
    await until(() => r.opened.length === 1);
    r.server.threads.delete("a");
    r.server.dropAll();
    await until(() => r.server.connectCount === 2);
    await tick(30);
    expect(r.opened).toEqual(["open:a:/w/one", "close:a"]);
  });

  it("wakes a thread with no turn through thread/queue/add", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch(["a"], { online: 1 });
    await until(() => r.opened.length === 1);
    expect(await r.obs.wake({ nativeId: "a", text: "hi", wakeId: "w9" })).toBe("queued");
  });

  it("starts a turn directly for an interrupted thread, where Codex holds queued input", async () => {
    const r = rig();
    r.server.threads.set("a", idle);
    r.obs.watch(["a"]);
    await until(() => r.events.length === 1);
    expect(
      await r.obs.wake({ nativeId: "a", text: "next task", wakeId: "w2", interrupted: true }),
    ).toBe("queued");
    expect(r.server.methods()).not.toContain("thread/queue/add");
    expect(r.server.requests.find((q) => q.method === "turn/start")?.params).toEqual({
      threadId: "a",
      input: [{ type: "text", text: "next task", text_elements: [] }],
    });
    // A refused start is not a wake that worked.
    r.server.handlers.set("turn/start", () => {
      throw new Error("thread not found");
    });
    expect(
      await r.obs.wake({ nativeId: "a", text: "again", wakeId: "w3", interrupted: true }),
    ).toBe(undefined);
  });

  it("looks for the server at once when a new session comes online after a failure", async () => {
    const r = rig({ backoff: { firstMs: 5_000, maxMs: 5_000 } });
    r.server.down = true;
    r.obs.watch([], { online: 1 });
    await tick(30);
    r.server.down = false;
    r.server.threads.set("a", idle);
    r.server.info.set("a", win("/w/one"));
    r.obs.watch([], { online: 2 });
    await until(() => r.opened.length === 1);
  });
});
