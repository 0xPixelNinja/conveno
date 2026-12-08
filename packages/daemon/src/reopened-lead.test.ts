import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

const lists = async (c: RawClient) =>
  (await c.call("session.list", { includeOffline: true })).sessions;
const inbox = async (c: RawClient, sessionId: string) =>
  (await c.call("message.inbox", { sessionId, unreadOnly: false })).messages;

/** A lead window in the folder (host 6001) that closes, with a helper holding its task. */
async function leadWithTask(cli = "claude") {
  h = await startHarness();
  const c = await h.authed();
  const lead = (await register(c, { cli, hostPid: 6001, pid: 6001 })).session;
  await c.call("orchestrator.claim", { sessionId: lead.id });
  const worker = (await register(c, { cli: "opencode", cwd: join(tmpdir(), "other"), name: "agy" }))
    .session;
  await c.call("message.send", {
    sessionId: lead.id,
    to: "agy",
    kind: "text",
    body: { text: "Build it" },
  });
  return { c, lead, worker };
}

const close = (pid: number) => {
  h?.dead.add(pid);
  h?.daemon.sweep();
};

describe("a lead window opened again in its folder", () => {
  for (const cli of ["claude", "codex", "grok", "antigravity"]) {
    it(`${cli}: the new window is the lead, with the old name, tasks and results`, async () => {
      const { c, lead, worker } = await leadWithTask(cli);
      close(6001);
      const again = (await register(c, { cli, hostPid: 6002, pid: 6002 })).session;
      expect(again.id).toBe(lead.id);
      expect(again.name).toBe(lead.name);
      expect(again.isOrchestrator).toBe(true);
      expect(again.status).toBe("idle");
      const all = (await lists(c)).filter((s) => s.cli === cli);
      expect(all).toHaveLength(1);
      // The task the old window sent comes back to the new one.
      await c.call("turn.wake", { sessionId: worker.id, listenerId: "listener-1xx" });
      await c.call("turn.end", {
        sessionId: worker.id,
        allowContinue: false,
        outcome: "completed",
        finalText: "Done.",
        nativeTurnId: "t1",
      });
      const got = (await inbox(c, lead.id)).filter((m) => m.result !== undefined);
      expect(got.map((m) => bodyOf(m).text)).toEqual(["Done."]);
    });
  }

  it("a task the new window sends gets its result", async () => {
    const { c, lead, worker } = await leadWithTask();
    close(6001);
    const again = (await register(c, { hostPid: 6002, pid: 6002 })).session;
    await c.call("message.send", {
      sessionId: again.id,
      to: "agy",
      kind: "text",
      body: { text: "Second job" },
    });
    await c.call("turn.wake", { sessionId: worker.id, listenerId: "listener-2xx" });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Second done.",
      nativeTurnId: "t2",
    });
    const got = (await inbox(c, lead.id)).filter((m) => m.result !== undefined);
    expect(got.map((m) => bodyOf(m).text)).toContain("Second done.");
  });

  it("takes over a lead that is away with its host gone, and the first window wins", async () => {
    h = await startHarness();
    const c = await h.authed();
    const lead = (await register(c, { hostPid: 6001, pid: 6001 })).session;
    await c.call("orchestrator.claim", { sessionId: lead.id });
    h.dead.add(6001);
    h.clock.ms += 60_000;
    h.daemon.sweep();
    const first = (await register(c, { hostPid: 6002, pid: 6002 })).session;
    const second = (await register(c, { hostPid: 6003, pid: 6003 })).session;
    expect(first.id).toBe(lead.id);
    expect(second.id).not.toBe(lead.id);
    expect(second.isOrchestrator).toBe(false);
    const names = (await lists(c)).map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("leaves a live lead alone: a second window is a second session", async () => {
    h = await startHarness();
    const c = await h.authed();
    const lead = (await register(c, { hostPid: 6001, pid: 6001 })).session;
    await c.call("orchestrator.claim", { sessionId: lead.id });
    const other = (await register(c, { hostPid: 6002, pid: 6002 })).session;
    expect(other.id).not.toBe(lead.id);
    expect(other.isOrchestrator).toBe(false);
  });

  it("does not hand the lead to another folder, another tool or a helper", async () => {
    const { c, lead } = await leadWithTask();
    close(6001);
    const elsewhere = (
      await register(c, { hostPid: 6002, pid: 6002, cwd: join(tmpdir(), "elsewhere") })
    ).session;
    const codex = (await register(c, { cli: "codex", hostPid: 6003, pid: 6003 })).session;
    const helper = (
      await register(c, { hostPid: 6004, pid: 6004, spawned: true, spawnedBy: lead.id })
    ).session;
    for (const s of [elsewhere, codex, helper]) {
      expect(s.id).not.toBe(lead.id);
      expect(s.isOrchestrator).toBe(false);
    }
    // The closed lead keeps its name: no other row shares it.
    const names = (await lists(c)).map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("mail for a closed session", () => {
  it("the revoked notice stays with the closed row and never reaches the new window", async () => {
    h = await startHarness();
    const c = await h.authed();
    const old = (await register(c, { hostPid: 6001, pid: 6001 })).session;
    const mate = (await register(c, { hostPid: 6005, pid: 6005, name: "mate" })).session;
    await c.call("orchestrator.claim", { sessionId: old.id });
    close(6001);
    // The person picks another session as the lead while the old one is closed.
    await c.call("orchestrator.claim", { sessionId: mate.id });
    h.clock.ms += 10 * 60_000;
    const fresh = (await register(c, { hostPid: 6002, pid: 6002, name: old.name })).session;
    h.daemon.sweep();
    h.daemon.sweep();
    const heard = (await inbox(c, fresh.id)).filter(
      (m) => m.kind === "system" && String(bodyOf(m).event).startsWith("orchestrator."),
    );
    expect(heard).toHaveLength(0);
  });
});
