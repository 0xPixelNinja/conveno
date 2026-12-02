import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OFFLINE_GRACE_MS } from "./server.js";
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

  it("are removed after the grace, with their mail", async () => {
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
    h.clock.ms += OFFLINE_GRACE_MS - 2_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect(stored()).toContain(a.id);
    h.clock.ms += 3_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect(stored()).toEqual([b.id]);
  });

  it("come back with a heartbeat inside the grace while their host lives", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001 })).session;
    // Missed heartbeats alone take it offline; the host process is still alive.
    h.clock.ms += 10 * 60_000;
    h.daemon.sweep();
    expect(await ids()).toEqual([]);
    await c.call("session.heartbeat", { sessionId: a.id });
    expect(await ids()).toEqual([a.id]);
  });

  it("are all removed when the daemon starts", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001 })).session;
    await c.call("session.unregister", { sessionId: a.id });
    // Within the grace the row is still stored; a restart clears it.
    expect(stored()).toEqual([a.id]);
    await h.restart();
    expect(stored()).toEqual([]);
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

  it("logs the lead going offline as departed", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 7001, name: "alpha" })).session;
    await register(c, { hostPid: 7002, name: "beta" });
    await c.call("orchestrator.claim", { sessionId: a.id, via: "cli" });
    await goOffline(7001);
    const out = lines();
    expect(out.at(-1)).toMatch(/^\S+ lead=none previous=alpha via=departed$/);
  });
});
