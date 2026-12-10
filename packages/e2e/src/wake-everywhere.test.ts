import type { ConvenoClient } from "@conveno/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliClient,
  type DaemonProc,
  type FakeSession,
  idOf,
  makeEnv,
  makeRepo,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
  waitFor,
} from "./harness.js";

// Every CLI Conveno supports: a session of that CLI that is idle gets a peer's
// message through the daemon's wake path, and a busy one keeps it for the end of its turn.
// The per-CLI wakers (hooks, plugin, sidecar) all end in this same turn.wake call.
const CLIS = ["claude", "codex", "opencode", "grok", "antigravity"] as const;

describe("idle wake, local: every CLI's session is woken by a peer's message", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let peer: FakeSession;
  let client: ConvenoClient;
  const workers = new Map<string, FakeSession>();

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    peer = await startFakeSession(t, "claude", makeRepo(t, "peer"));
    for (const cli of CLIS) {
      workers.set(cli, await startFakeSession(t, cli, makeRepo(t, `w-${cli}`)));
    }
    client = await cliClient(t, "adapter");
  });

  afterAll(async () => {
    await client?.close();
    await Promise.all([peer?.close(), ...[...workers.values()].map((w) => w.close())]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  for (const cli of CLIS) {
    it(`wakes an idle ${cli} session and marks it busy`, async () => {
      const w = workers.get(cli) as FakeSession;
      const id = idOf((await w.call("whoami")).text);
      const name = /^Name: (.+)$/m.exec((await w.call("whoami")).text)?.[1] ?? "";
      const listenerId = `e2e-${cli}-listener`;
      const first = await client["turn.wake"]({ sessionId: id, listenerId });
      expect(first.messages).toEqual([]);

      await peer.call("send", { to: name, text: `message for ${cli}` });
      const woke = await waitFor("the wake to hand over the task", async () => {
        const r = await client["turn.wake"]({ sessionId: id, listenerId });
        return r.messages.length > 0 ? r : false;
      });
      expect(JSON.stringify(woke.messages)).toContain(`message for ${cli}`);
      expect(woke.superseded).toBe(false);

      // Handed over once: asking again gives nothing, and the turn end makes the session idle.
      expect((await client["turn.wake"]({ sessionId: id, listenerId })).messages).toEqual([]);
      expect((await client["turn.end"]({ sessionId: id, allowContinue: true })).messages).toEqual(
        [],
      );
      const listed = await peer.call("list_sessions");
      expect(listed.text).toMatch(new RegExp(`${name}\\s.*idle`));
    });
  }

  it("an idle window wakes for a message from another window, both ways", async () => {
    const w = workers.get("codex") as FakeSession;
    const peerId = idOf((await peer.call("whoami")).text);
    const peerName = /^Name: (.+)$/m.exec((await peer.call("whoami")).text)?.[1] ?? "";
    const listenerId = "e2e-peer-listener";
    await client["turn.wake"]({ sessionId: peerId, listenerId });
    await w.call("send", { to: peerName, text: "ping from the other window" });
    const woke = await waitFor("the peer window to wake", async () => {
      const r = await client["turn.wake"]({ sessionId: peerId, listenerId });
      return r.messages.length > 0 ? r : false;
    });
    expect(JSON.stringify(woke.messages)).toContain("ping from the other window");
  });

  it("a busy session is not woken; its message waits for the end of the turn", async () => {
    const w = workers.get("codex") as FakeSession;
    const id = idOf((await w.call("whoami")).text);
    const name = /^Name: (.+)$/m.exec((await w.call("whoami")).text)?.[1] ?? "";
    await client["turn.start"]({ sessionId: id });
    await peer.call("send", { to: name, text: "after this turn" });
    const wake = await client["turn.wake"]({ sessionId: id, listenerId: "e2e-busy-listener" });
    expect(wake.messages).toEqual([]);
    const end = await client["turn.end"]({ sessionId: id, allowContinue: true });
    expect(JSON.stringify(end.messages)).toContain("after this turn");
  });
});
