import {
  type DaemonObserver,
  type ObserverSink,
  spawnRecordPath,
  writeSpawnRecord,
} from "@conveno/core";
import type { Message } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

type WakeArgs = { text: string; messages: Message[]; nativeId?: string; wakeId?: string };

function fakeObserver() {
  const o = {
    sink: undefined as ObserverSink | undefined,
    watched: [] as { ids: string[]; online: number | undefined }[],
    start(s: ObserverSink) {
      o.sink = s;
    },
    watch(ids: readonly string[], ctx?: { online: number }) {
      o.watched.push({ ids: [...ids], online: ctx?.online });
    },
    async stop() {},
  };
  return o satisfies DaemonObserver;
}

const CWD = "/work/proj";

async function setup() {
  const o = fakeObserver();
  const wakes: WakeArgs[] = [];
  h = await startHarness({
    observers: { codex: o },
    wakers: {
      codex: async (a: WakeArgs) => {
        wakes.push(a);
        return "queued";
      },
    },
  });
  const c = await h.authed("cli");
  return { o, c, wakes };
}

const open = (o: ReturnType<typeof fakeObserver>, nativeId: string, cwd = CWD) =>
  o.sink?.threadOpened({ nativeId, cwd });

const codexRows = async (c: RawClient) =>
  (await c.call("session.list", { includeOffline: true })).sessions.filter(
    (s) => s.cli === "codex",
  );

/** The MCP process of a folder: a session with a pid and no conversation. */
const mcp = (c: RawClient, over: Record<string, unknown> = {}) =>
  register(c, { cli: "codex", cwd: CWD, pid: 4001, hostPid: 900, ...over });

const settled = () => new Promise((r) => setTimeout(r, 30));

describe("windows reported by an observer", () => {
  it("tells the observer a Codex session is online even before it has a thread", async () => {
    const { o, c } = await setup();
    await mcp(c);
    expect(o.watched.at(-1)).toEqual({ ids: [], online: 1 });
  });

  it("binds the folder's MCP session to its only window and wakes it before any prompt", async () => {
    const { o, c, wakes } = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const m = (await mcp(c)).session;
    open(o, "thread-a");
    await settled();
    const rows = await codexRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: m.id, name: m.name, nativeId: "thread-a", wakeable: true });
    await c.call("message.send", {
      sessionId: peer.id,
      to: m.name,
      kind: "text",
      body: { text: "hello" },
    });
    await expect.poll(() => wakes.length).toBe(1);
    expect(wakes[0]?.nativeId).toBe("thread-a");
  });

  it("gives two windows in one folder a session each and wakes only the one addressed", async () => {
    const { o, c, wakes } = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const m = (await mcp(c)).session;
    open(o, "thread-a");
    open(o, "thread-b");
    await settled();
    const rows = await codexRows(c);
    const a = rows.find((r) => r.nativeId === "thread-a");
    const b = rows.find((r) => r.nativeId === "thread-b");
    expect(a && b && a.id !== b.id).toBe(true);
    expect(a?.wakeable && b?.wakeable).toBe(true);
    // The MCP session is neither window: it is not listed, but it still exists.
    expect(rows.find((r) => r.id === m.id)).toBeUndefined();
    expect(rows.filter((r) => r.status !== "offline")).toHaveLength(2);
    await c.call("message.send", {
      sessionId: peer.id,
      to: b?.name ?? "",
      kind: "text",
      body: { text: "for b" },
    });
    await expect.poll(() => wakes.length).toBe(1);
    expect(wakes[0]?.nativeId).toBe("thread-b");
    await settled();
    expect(wakes).toHaveLength(1);
  });

  it("lists the folder's MCP session when no observer window is open", async () => {
    const { c } = await setup();
    const m = (await mcp(c)).session;
    expect((await codexRows(c)).map((r) => r.id)).toEqual([m.id]);
  });

  it("two windows at start, one closes: the folder's MCP session joins the one left", async () => {
    const { o, c } = await setup();
    await mcp(c);
    open(o, "thread-a");
    open(o, "thread-b");
    await settled();
    expect((await codexRows(c)).filter((r) => r.status !== "offline")).toHaveLength(2);
    o.sink?.threadClosed("thread-b");
    await settled();
    const online = (await codexRows(c)).filter((r) => r.status !== "offline");
    expect(online).toHaveLength(1);
    expect(online[0]?.nativeId).toBe("thread-a");
  });

  it("the hidden MCP row is not shown to linked computers either", async () => {
    const { o, c } = await setup();
    const m = (await mcp(c)).session;
    open(o, "thread-a");
    open(o, "thread-b");
    await settled();
    const local = h?.daemon.testRelay.host().localSessions() ?? [];
    expect(local.filter((s) => s.cli === "codex")).toHaveLength(2);
    expect(local.some((s) => s.id === m.id)).toBe(false);
  });

  it("a second window opened later gets its own session and leaves the first alone", async () => {
    const { o, c } = await setup();
    const m = (await mcp(c)).session;
    open(o, "thread-a");
    await settled();
    open(o, "thread-b");
    await settled();
    const rows = await codexRows(c);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === m.id)?.nativeId).toBe("thread-a");
    expect(rows.find((r) => r.nativeId === "thread-b")).toBeDefined();
  });

  it("the MCP process that registers after its window joins that window's session", async () => {
    const { o, c } = await setup();
    open(o, "thread-a");
    await settled();
    const before = await codexRows(c);
    expect(before).toHaveLength(1);
    const { session } = await mcp(c);
    expect(session.id).toBe(before[0]?.id);
    expect(await codexRows(c)).toHaveLength(1);
  });

  it("windows in other folders are kept apart", async () => {
    const { o, c } = await setup();
    const m1 = (await mcp(c)).session;
    const m2 = (await mcp(c, { cwd: "/work/other", pid: 4002 })).session;
    open(o, "thread-a", "/work/other");
    open(o, "thread-b");
    await settled();
    const rows = await codexRows(c);
    expect(rows.find((r) => r.id === m1.id)?.nativeId).toBe("thread-b");
    expect(rows.find((r) => r.id === m2.id)?.nativeId).toBe("thread-a");
  });

  it("a closed window's session goes offline even though the server's shared MCP process lives on", async () => {
    const { o, c } = await setup();
    const m = (await mcp(c)).session;
    open(o, "thread-a");
    await settled();
    await c.call("turn.start", { sessionId: m.id });
    o.sink?.threadClosed("thread-a");
    // The shared process keeps beating; that must not bring the closed window back.
    await c.rpc("session.heartbeat", { sessionId: m.id, pid: 4001 });
    const online = (await codexRows(c)).filter((r) => r.status !== "offline");
    expect(online).toEqual([]);
  });

  it("a window a spawn opened gets the requested name, its starter and its first task", async () => {
    const { o, c } = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const m = (await mcp(c)).session;
    writeSpawnRecord(spawnRecordPath(h?.dir ?? "", "codex@rc8-a"), {
      name: "codex@rc8-a",
      cli: "codex",
      cwd: CWD,
      spawnedBy: peer.id,
      task: "Write the notes",
      startedAt: new Date(h?.clock.ms ?? 0).toISOString(),
    });
    open(o, "thread-a");
    await settled();
    const rows = await codexRows(c);
    const w = rows.find((r) => r.nativeId === "thread-a");
    expect(w).toMatchObject({ name: "codex@rc8-a", spawned: true, startedBy: peer.id });
    expect(w?.id).not.toBe(m.id);
    expect(rows.some((r) => r.id === m.id)).toBe(false);
    const inbox = await c.call("message.inbox", { sessionId: w?.id ?? "", unreadOnly: false });
    expect(inbox.messages.map((x) => x.body)).toEqual([{ text: "Write the notes" }]);
  });

  it("keeps watching Codex's shared server after its last window closed, until the server exits", async () => {
    const { o, c } = await setup();
    await mcp(c);
    open(o, "thread-a");
    await settled();
    o.sink?.threadClosed("thread-a");
    expect((await codexRows(c)).filter((r) => r.status !== "offline")).toEqual([]);
    expect(o.watched.at(-1)?.online).toBeGreaterThan(0);
    h?.dead.add(900);
    h?.daemon.sweep();
    expect(o.watched.at(-1)?.online).toBe(0);
  });

  it("a spawned window whose first hook comes before the observer gets the requested name", async () => {
    const { c } = await setup();
    const peer = (await register(c, { name: "peer" })).session;
    const m = (await mcp(c)).session;
    writeSpawnRecord(spawnRecordPath(h?.dir ?? "", "codex@rc9-a"), {
      name: "codex@rc9-a",
      cli: "codex",
      cwd: CWD,
      spawnedBy: peer.id,
      startedAt: new Date(h?.clock.ms ?? 0).toISOString(),
    });
    const { session } = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-a",
      hostPid: 900,
      turnStart: true,
    });
    expect(session).toMatchObject({ name: "codex@rc9-a", spawned: true, startedBy: peer.id });
    expect((await codexRows(c)).find((r) => r.id === m.id)?.nativeId).toBeUndefined();
  });

  it("brings an offline session back when its window is listed again", async () => {
    const { o, c } = await setup();
    open(o, "thread-a");
    await settled();
    const [first] = await codexRows(c);
    o.sink?.threadClosed("thread-a");
    expect((await codexRows(c))[0]?.status).toBe("offline");
    open(o, "thread-a");
    await settled();
    const rows = await codexRows(c);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first?.id, name: first?.name });
    expect(rows[0]?.status).not.toBe("offline");
  });

  it("keeps a window's session online while the server lists it, with no heartbeat", async () => {
    const { o, c } = await setup();
    open(o, "thread-a");
    await settled();
    if (h) h.clock.ms += 10 * 60_000;
    h?.daemon.sweep();
    expect((await codexRows(c))[0]?.status).not.toBe("offline");
    o.sink?.threadClosed("thread-a");
    expect((await codexRows(c))[0]?.status).toBe("offline");
  });

  it("a tool call from another window does not fold that window's session away", async () => {
    const { o, c } = await setup();
    const m = (await mcp(c)).session;
    open(o, "thread-a");
    await settled();
    open(o, "thread-b");
    await settled();
    const b = (await codexRows(c)).find((r) => r.nativeId === "thread-b");
    const res = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-b",
      sessionId: m.id,
      pid: 4001,
      turnStart: true,
    });
    expect(res.session?.id).toBe(b?.id);
    const rows = await codexRows(c);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === m.id)?.nativeId).toBe("thread-a");
  });
});
