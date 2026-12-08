import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEEP_REPLACED_MS, KEEP_WITH_MAIL_MS, KEEP_WITHOUT_MAIL_MS } from "./server.js";
import { Store } from "./store.js";
import { type Harness, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

/** Make a session offline by killing its host, then sweep. */
async function goOffline(hostPid: number): Promise<void> {
  h.dead.add(hostPid);
  h.clock.ms += 1_000;
  h.daemon.sweep();
}

const ids = async (): Promise<string[]> => {
  const c = await h.authed();
  const { sessions } = await c.call("session.list", {});
  return sessions.map((s: { id: string }) => s.id);
};

/** The session rows in the database file, offline ones included. */
function stored(): string[] {
  const store = new Store(join(h.dir, "conveno.db"));
  try {
    return store.allSessions().map((r) => r.id);
  } finally {
    store.close();
  }
}

describe("retired sessions", () => {
  it("a stray heartbeat does not revive a session unregistered without a pid", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, pid: 5 })).session;
    await c.call("session.unregister", { sessionId: a.id });
    await expect(c.call("session.heartbeat", { sessionId: a.id, pid: 5 })).rejects.toThrow(
      /will not come back/,
    );
    expect(await ids()).toEqual([]);
  });

  it("a session whose last process detached can still come back (restart of that process)", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, pid: 5 })).session;
    await c.call("session.unregister", { sessionId: a.id, pid: 5 });
    await c.call("session.heartbeat", { sessionId: a.id, pid: 5 });
    expect(await ids()).toEqual([a.id]);
  });
});

describe("offline sessions", () => {
  it("are not listed", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001 })).session;
    const b = (await register(c, { hostPid: 7002 })).session;
    await goOffline(7001);
    expect(await ids()).toEqual([b.id]);
    expect(a.id).not.toBe(b.id);
  });

  it("are kept 7 days with unread mail, then removed with it", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, name: "alpha" })).session;
    const b = (await register(c, { hostPid: 7002, name: "beta" })).session;
    await c.call("message.send", {
      sessionId: b.id,
      to: "alpha",
      kind: "text",
      body: { text: "unread" },
    });
    await goOffline(7001);
    h.clock.ms += KEEP_WITH_MAIL_MS - 2_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect(stored()).toContain(a.id);
    h.clock.ms += 3_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect(stored()).toEqual([b.id]);
  });

  it("are kept 24 hours without unread mail", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, name: "alpha" })).session;
    const b = (await register(c, { hostPid: 7002, name: "beta" })).session;
    await goOffline(7001);
    h.clock.ms += KEEP_WITHOUT_MAIL_MS - 2_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect(stored()).toContain(a.id);
    h.clock.ms += 3_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect(stored()).toEqual([b.id]);
  });

  it("hand their mail to a newer live session that took their name, 5 minutes on", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, name: "alpha" })).session;
    const b = (await register(c, { hostPid: 7002, name: "beta" })).session;
    await c.call("message.send", {
      sessionId: b.id,
      to: "alpha",
      kind: "text",
      body: { text: "kept" },
    });
    await goOffline(7001);
    const a2 = (await register(c, { hostPid: 7003, name: "alpha" })).session;
    h.clock.ms += KEEP_REPLACED_MS - 2_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    await c.call("session.heartbeat", { sessionId: a2.id });
    h.daemon.sweep();
    expect(stored()).toContain(a.id);
    h.clock.ms += 3_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    await c.call("session.heartbeat", { sessionId: a2.id });
    h.daemon.sweep();
    expect(stored()).not.toContain(a.id);
    const inbox = await c.call("message.inbox", { sessionId: a2.id });
    expect(inbox.messages.map((m) => (m.body as { text: string }).text)).toEqual(["kept"]);
    // The old id still reaches the replacement.
    const sent = await c.call("message.send", {
      sessionId: b.id,
      to: a.id,
      kind: "text",
      body: { text: "late" },
    });
    expect(sent.deliveredTo.id).toBe(a2.id);
  });

  it("come back with a heartbeat while their host lives", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001 })).session;
    // Missed heartbeats alone make it away, then closed; the host process is still alive.
    h.clock.ms += 60_000;
    h.daemon.sweep();
    h.clock.ms += 10 * 60_000;
    h.daemon.sweep();
    expect(await ids()).toEqual([]);
    await c.call("session.heartbeat", { sessionId: a.id });
    expect(await ids()).toEqual([a.id]);
  });

  it("are not wiped when the daemon starts", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001 })).session;
    await goOffline(7001);
    expect(stored()).toEqual([a.id]);
    await h.restart();
    expect(stored()).toEqual([a.id]);
  });

  it("never removes an online session", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    for (let i = 0; i < 100; i++) {
      h.clock.ms += 3_600_000;
      await c.call("session.heartbeat", { sessionId: a.id });
      h.daemon.sweep();
    }
    expect(await ids()).toEqual([a.id]);
  });
});

describe("lead log", () => {
  const lines = (): string[] =>
    readFileSync(join(h.dir, "logs", "lead.log"), "utf8")
      .trim()
      .split("\n");

  it("logs a claim with its via, and only when the holder changes", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, name: "alpha" })).session;
    const b = (await register(c, { hostPid: 7002, name: "beta" })).session;
    await c.call("orchestrator.claim", { sessionId: a.id, via: "home" });
    await c.call("orchestrator.claim", { sessionId: a.id, via: "home" });
    await c.call("orchestrator.claim", { sessionId: b.id });
    const out = lines();
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^\S+ lead=alpha previous=none via=home$/);
    expect(out[1]).toMatch(/^\S+ lead=beta previous=alpha via=unknown$/);
  });

  it("keeps the lead when it goes offline, and logs a background lead ending", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, name: "alpha", acp: true })).session;
    await register(c, { hostPid: 7002, name: "beta" });
    await c.call("orchestrator.claim", { sessionId: a.id, via: "cli" });
    await goOffline(7001);
    expect(lines()).toHaveLength(1);
    await c.call("session.unregister", { sessionId: a.id });
    expect(lines().at(-1)).toMatch(/^\S+ lead=none previous=alpha via=ended$/);
  });
});

describe("a closed window by name", () => {
  const sendTo = (c: Awaited<ReturnType<Harness["authed"]>>, from: string, to: string) =>
    c.call("message.send", { sessionId: from, to, kind: "text", body: { text: "go" } });

  it("goes to the one window of that tool open in the same folder, and says so", async () => {
    const c = await h.authed();
    const lead = (await register(c, { name: "main", hostPid: 7000 })).session;
    await register(c, { name: "codex@p-1", cli: "codex", hostPid: 7001 });
    await goOffline(7001);
    const open = (await register(c, { name: "codex@p-2", cli: "codex", hostPid: 7002 })).session;
    // A plain tool word already means the open one.
    expect((await sendTo(c, lead.id, "codex")).deliveredTo.id).toBe(open.id);
    // The old name the lead remembers reaches the open window too.
    const r = await sendTo(c, lead.id, "codex@p-1");
    expect(r.deliveredTo).toMatchObject({ id: open.id, insteadOf: "codex@p-1" });
  });

  it("keeps the message for the closed window when no window of that tool is open in its folder", async () => {
    const c = await h.authed();
    const lead = (await register(c, { name: "main", hostPid: 7000 })).session;
    const old = (await register(c, { name: "codex@p-1", cli: "codex", hostPid: 7001 })).session;
    await goOffline(7001);
    await register(c, { name: "codex@q-1", cli: "codex", hostPid: 7002, cwd: "/elsewhere" });
    const r = await sendTo(c, lead.id, "codex@p-1");
    expect(r.deliveredTo).toMatchObject({ id: old.id, presence: "offline" });
    expect(r.deliveredTo.insteadOf).toBeUndefined();
  });

  it("asks the sender to pick when several windows of that tool are open in its folder", async () => {
    const c = await h.authed();
    const lead = (await register(c, { name: "main", hostPid: 7000 })).session;
    await register(c, { name: "codex@p-1", cli: "codex", hostPid: 7001 });
    await goOffline(7001);
    await register(c, { name: "codex@p-2", cli: "codex", hostPid: 7002 });
    await register(c, { name: "codex@p-3", cli: "codex", hostPid: 7003 });
    await expect(sendTo(c, lead.id, "codex@p-1")).rejects.toThrow(
      "codex@p-1 is closed. These Codex windows are open in its folder: codex@p-2, codex@p-3. Pick one.",
    );
  });
});
