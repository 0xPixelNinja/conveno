import type { DaemonObserver, ObserverSink } from "@conveno/core";
import type { Message } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

const CWD = "/work/proj";
type WakeArgs = { text: string; messages: Message[]; nativeId?: string };

/** Codex with a window check the test answers: true, false, or undefined (cannot tell). */
async function setup() {
  let sink: ObserverSink | undefined;
  const observer: DaemonObserver = {
    start: (s) => {
      sink = s;
    },
    watch: () => undefined,
    async stop() {},
  };
  const state = { open: true as boolean | undefined };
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
  });
  const c = await h.authed("cli");
  const peer = (await register(c, { name: "peer" })).session;
  const lead = (await register(c, { cli: "codex", cwd: CWD, pid: 4001, hostPid: 900 })).session;
  sink?.threadOpened({ nativeId: "thread-a", cwd: CWD });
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
    const { c, lead, state } = await setup();
    state.open = false;
    h?.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    expect((await rowOf(c, lead.id))?.status).toBe("idle");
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
    h?.daemon.sweep();
    await expect.poll(() => wakes.length).toBe(1);
    expect((await rowOf(c, lead.id))?.status).not.toBe("offline");
    expect(wakes[0]?.messages.map((m) => m.id)).toEqual([res.message.id]);
  });
});
