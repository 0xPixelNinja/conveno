import type { DaemonObserver, ObserverSink } from "@conveno/core";
import type { Message } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
let sinkOf: ObserverSink | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

const CWD = "/work/proj";
type WakeArgs = { text: string; messages: Message[]; nativeId?: string };

/** Codex with a window check the test answers: true, false, or undefined (cannot tell). */
async function setup(opts: { open?: boolean } = {}) {
  let sink: ObserverSink | undefined;
  const observer: DaemonObserver = {
    start: (s) => {
      sink = s;
    },
    watch: () => undefined,
    async stop() {},
  };
  const state = { open: (opts.open ?? true) as boolean | undefined, resumed: [] as string[] };
  const wakes: WakeArgs[] = [];
  h = await startHarness({
    observers: { codex: observer },
    wakers: {
      codex: async (a: WakeArgs) => {
        wakes.push(a);
        return "queued";
      },
    },
    windowChecks: { codex: async () => state.open },
    windowThreads: { codex: async () => state.resumed },
  });
  const c = await h.authed("cli");
  const peer = (await register(c, { name: "peer" })).session;
  const lead = (await register(c, { cli: "codex", cwd: CWD, pid: 4001, hostPid: 900 })).session;
  sink?.threadOpened({ nativeId: "thread-a", cwd: CWD });
  sinkOf = sink;
  await new Promise((r) => setTimeout(r, 30));
  return { c, peer, lead, state, wakes };
}

const rowOf = async (c: RawClient, id: string) =>
  (await c.call("session.list", { includeOffline: true })).sessions.find((s) => s.id === id);

const sendTo = (c: RawClient, from: string, to: string, text: string) =>
  c.call("message.send", { sessionId: from, to, kind: "text", body: { text } });

const stateOf = async (c: RawClient, from: string, id: Message["id"]) =>
  (await c.call("message.status", { sessionId: from, ids: [id] })).statuses[0]?.state;

describe("Codex window checks", () => {
  it("a message for a quit window stays stored: never handed over, never delivered", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "hello");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    expect(wakes).toHaveLength(0);
    expect(await stateOf(c, peer.id, res.message.id)).toBe("stored");
  });

  it("the sweep takes an idle session offline when its window is gone", async () => {
    const { c, lead, state } = await setup();
    expect((await rowOf(c, lead.id))?.status).toBe("idle");
    // The window was seen once.
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    state.open = false;
    h?.daemon.sweep();
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
  });

  it("leaves a session alone when no window was ever seen for it", async () => {
    const { c, lead } = await setup({ open: false });
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    expect((await rowOf(c, lead.id))?.status).toBe("idle");
  });

  it("a wake that finds no window for a session never seen hands nothing over and takes nothing offline", async () => {
    // A window the check does not recognise (or one from before a restart) is not taken for closed.
    const { c, peer, lead, wakes } = await setup({ open: false });
    const res = await sendTo(c, peer.id, lead.name, "hello");
    await new Promise((r) => setTimeout(r, 80));
    expect((await rowOf(c, lead.id))?.status).toBe("idle");
    expect(wakes).toHaveLength(0);
    expect(await stateOf(c, peer.id, res.message.id)).toBe("stored");
  });

  it("a wake that finds no window never takes a busy session of the folder offline", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    // A second window, seen too, is in a turn.
    sinkOf?.threadOpened({ nativeId: "thread-b", cwd: CWD });
    await new Promise((r) => setTimeout(r, 50));
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    const other = (await c.call("session.list", { includeOffline: true })).sessions.find(
      (s) => s.cli === "codex" && s.id !== lead.id,
    ) as { id: string };
    await c.call("turn.start", { sessionId: other.id });
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "hello");
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 100));
    expect((await rowOf(c, other.id))?.status).toBe("busy");
    expect((await rowOf(c, lead.id))?.status).toBe("idle");
    expect(wakes).toHaveLength(0);
    expect(await stateOf(c, peer.id, res.message.id)).toBe("stored");
    // Its turn ends and still no window: now the folder's windows are gone.
    await c.call("turn.end", { sessionId: other.id, allowContinue: false });
    h?.daemon.sweep();
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    expect((await rowOf(c, other.id))?.status).toBe("offline");
  });

  it("a new window does not take a closed window's name; the old one comes back under its own", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    state.open = false;
    await sendTo(c, peer.id, lead.name, "for the old window");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    state.open = true;
    const fresh = (await register(c, { cli: "codex", cwd: CWD, pid: 4005, hostPid: 902 })).session;
    expect(fresh.id).not.toBe(lead.id);
    expect(fresh.name).not.toBe(lead.name);
    // Mail sent by the old name stays for the old window.
    const again = await sendTo(c, peer.id, lead.name, "still for the old window");
    await new Promise((r) => setTimeout(r, 50));
    expect(await stateOf(c, peer.id, again.message.id)).toBe("stored");
    state.resumed = ["thread-a"];
    h?.daemon.sweep();
    await expect.poll(() => wakes.some((w) => w.nativeId === "thread-a")).toBe(true);
    const back = await rowOf(c, lead.id);
    expect(back?.status).not.toBe("offline");
    expect(back?.name).toBe(lead.name);
    expect((await rowOf(c, fresh.id))?.name).toBe(fresh.name);
  });

  it("remembers which windows were seen and closed across a daemon restart", async () => {
    const { c, lead, state } = await setup();
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    await h?.restart();
    const c2 = await h?.authed("cli");
    if (!c2) throw new Error("no client");
    void c;
    // Its window quit while the daemon was down: the first sweep after the restart sees that.
    state.open = false;
    h?.daemon.sweep();
    await expect.poll(async () => (await rowOf(c2, lead.id))?.status).toBe("offline");
  });

  it("a check that cannot tell changes nothing", async () => {
    const { c, lead, state } = await setup();
    state.open = undefined;
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    expect((await rowOf(c, lead.id))?.status).toBe("idle");
  });

  it("a window back (codex resume) brings the session back and hands over the stored message", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "waiting for you");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    expect(wakes).toHaveLength(0);
    state.open = true;
    state.resumed = ["thread-a"];
    h?.daemon.sweep();
    await expect.poll(() => wakes.length).toBe(1);
    expect((await rowOf(c, lead.id))?.status).not.toBe("offline");
    expect(wakes[0]?.messages.map((m) => m.id)).toEqual([res.message.id]);
  });

  it("a new window in the folder (not a resume) does not bring a closed session back or run its mail", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "for the old window");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    // A plain `codex` runs there now: a window is open, but it resumed no conversation.
    state.open = true;
    state.resumed = [];
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 100));
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 100));
    expect((await rowOf(c, lead.id))?.status).toBe("offline");
    expect(wakes).toHaveLength(0);
    expect(await stateOf(c, peer.id, res.message.id)).toBe("stored");
  });

  it("resuming one conversation does not bring back another closed session in the folder", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    // A second window with its own conversation and session.
    sinkOf?.threadOpened({ nativeId: "thread-b", cwd: CWD });
    await new Promise((r) => setTimeout(r, 50));
    const other = (await c.call("session.list", { includeOffline: true })).sessions.find(
      (s) => s.cli === "codex" && s.id !== lead.id,
    );
    expect(other).toBeDefined();
    state.open = false;
    const toLead = await sendTo(c, peer.id, lead.name, "for a");
    const toOther = await sendTo(c, peer.id, (other as { name: string }).name, "for b");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    await expect
      .poll(async () => (await rowOf(c, (other as { id: string }).id))?.status)
      .toBe("offline");
    // `codex resume thread-a`: a is back with its mail, b stays closed and its mail stored.
    state.open = true;
    state.resumed = ["thread-a"];
    h?.daemon.sweep();
    await expect.poll(() => wakes.length).toBe(1);
    expect(wakes[0]?.nativeId).toBe("thread-a");
    expect(wakes[0]?.messages.map((m) => m.id)).toEqual([toLead.message.id]);
    await new Promise((r) => setTimeout(r, 100));
    expect((await rowOf(c, (other as { id: string }).id))?.status).toBe("offline");
    expect(await stateOf(c, peer.id, toOther.message.id)).toBe("stored");
    expect(wakes).toHaveLength(1);
  });

  it("a new window in a closed lead's folder takes the lead's row and gets its mail, never the old thread", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    await c.call("orchestrator.claim", { sessionId: lead.id });
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "for the lead");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    // A plain `codex` opens in the folder: its MCP server registers, no conversation named.
    state.open = true;
    const fresh = (await register(c, { cli: "codex", cwd: CWD, pid: 4002, hostPid: 901 })).session;
    expect(fresh.id).toBe(lead.id);
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 100));
    // Nothing ran in the old conversation.
    expect(wakes).toHaveLength(0);
    // The server reports the new window's conversation: that is where the mail goes.
    sinkOf?.threadClosed("thread-a");
    sinkOf?.threadOpened({ nativeId: "thread-new", cwd: CWD });
    await expect.poll(() => wakes.length).toBe(1);
    expect(wakes[0]?.nativeId).toBe("thread-new");
    expect(wakes[0]?.messages.map((m) => m.id)).toEqual([res.message.id]);
  });

  it("a new window while the quit window's thread stays loaded: no revive, no hidden session, mail stays stored", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "for the old window");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    // A plain `codex` opens: the server reports both its loaded threads again.
    state.open = true;
    state.resumed = [];
    const before = (await c.call("session.list", { includeOffline: true })).sessions.length;
    // Its MCP process carries the folder's hint: the closed session's id (the windows share a host).
    const mcp = (
      await register(c, {
        cli: "codex",
        cwd: CWD,
        pid: 4003,
        hostPid: 900,
        resume: { sessionId: lead.id },
      })
    ).session;
    expect(mcp.id).not.toBe(lead.id);
    sinkOf?.threadOpened({ nativeId: "thread-a", cwd: CWD });
    sinkOf?.threadOpened({ nativeId: "thread-new", cwd: CWD });
    await new Promise((r) => setTimeout(r, 150));
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 100));
    expect((await rowOf(c, lead.id))?.status).toBe("offline");
    const all = (await c.call("session.list", { includeOffline: true })).sessions;
    // Only the new window's own session was added; none holds the old thread.
    expect(all.length).toBe(before + 1);
    expect(all.filter((s) => s.id !== lead.id && s.cli === "codex").length).toBe(1);
    expect(all.find((s) => s.id === mcp.id)?.status).not.toBe("offline");
    expect(wakes.every((w) => w.nativeId !== "thread-a")).toBe(true);
    expect(await stateOf(c, peer.id, res.message.id)).toBe("stored");
    // The old thread's own resume still brings it back.
    state.resumed = ["thread-a"];
    await expect
      .poll(() => {
        h?.daemon.sweep();
        return wakes.some((w) => w.nativeId === "thread-a");
      })
      .toBe(true);
    expect((await rowOf(c, lead.id))?.status).not.toBe("offline");
  });

  it("closed lead, its thread still loaded, new window: the new window is the lead and gets the mail, the old thread nothing", async () => {
    const { c, peer, lead, state, wakes } = await setup();
    await c.call("orchestrator.claim", { sessionId: lead.id });
    state.open = false;
    const res = await sendTo(c, peer.id, lead.name, "for the lead");
    await expect.poll(async () => (await rowOf(c, lead.id))?.status).toBe("offline");
    state.open = true;
    state.resumed = [];
    // The server reports the old thread again first, then the new one.
    sinkOf?.threadOpened({ nativeId: "thread-a", cwd: CWD });
    const fresh = (
      await register(c, {
        cli: "codex",
        cwd: CWD,
        pid: 4004,
        hostPid: 900,
        resume: { sessionId: lead.id },
      })
    ).session;
    sinkOf?.threadOpened({ nativeId: "thread-new", cwd: CWD });
    await expect.poll(() => wakes.length).toBe(1);
    expect(fresh.id).toBe(lead.id);
    expect(wakes[0]?.nativeId).toBe("thread-new");
    expect(wakes[0]?.messages.map((m) => m.id)).toEqual([res.message.id]);
    expect(
      (await c.call("session.list", { includeOffline: true })).sessions.filter(
        (s) => s.cli === "codex",
      ),
    ).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 150));
    expect(wakes).toHaveLength(1);
  });
});
