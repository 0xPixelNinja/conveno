import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

interface Setup {
  boss: { id: string; name: string };
  worker: { id: string; name: string };
  bossC: RawClient;
  workerC: RawClient;
}

async function setup(withSpawner = true): Promise<Setup> {
  const bossC = await h.authed();
  const workerC = await h.authed();
  const boss = (await register(bossC, { name: "boss", hostPid: 50 })).session;
  const worker = (
    await register(workerC, {
      name: "w1",
      hostPid: 60,
      spawned: true,
      ...(withSpawner ? { spawnedBy: boss.id } : {}),
    })
  ).session;
  return { boss, worker, bossC, workerC };
}

const asked = async (c: RawClient, boss: string) => {
  const { messages } = await c.call("message.inbox", { sessionId: boss, unreadOnly: false });
  const m = messages.find((x) => bodyOf(x).event === "permission.asked");
  const detail = String(bodyOf(m).detail ?? "");
  return { message: m, detail, id: /request (\S+),/.exec(detail)?.[1] };
};

describe("permission.ask and permission.answer", () => {
  it("tells the spawner, and resolves with its answer", async () => {
    const s = await setup();
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "rm -rf build",
      kind: "execute",
      timeoutMs: 120_000,
      unanswered: "allow",
    });
    const note = await vi_waitFor(() => asked(s.bossC, s.boss.id).then((a) => a.id && a));
    expect(note.message?.kind).toBe("system");
    expect(note.detail).toContain("w1 wants to run: rm -rf build (execute).");
    expect(note.detail).toContain("answer_permission");
    expect(note.detail).toContain("No answer in 2 min: allow.");
    await s.bossC.call("permission.answer", {
      sessionId: s.boss.id,
      requestId: note.id as string,
      answer: "allow_always",
    });
    expect(await waiting).toEqual({ answer: "allow_always", by: s.boss.id });
    // Answered once: the request is gone.
    await expect(
      s.bossC.call("permission.answer", {
        sessionId: s.boss.id,
        requestId: note.id as string,
        answer: "deny",
      }),
    ).rejects.toThrow(/already answered, or it expired/);
  });

  it("refuses an answer from a session that is not the spawner", async () => {
    const s = await setup();
    const other = await h.authed();
    const x = (await register(other, { name: "x", hostPid: 70 })).session;
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 120_000,
    });
    const note = await vi_waitFor(() => asked(s.bossC, s.boss.id).then((a) => a.id && a));
    await expect(
      other.call("permission.answer", {
        sessionId: x.id,
        requestId: note.id as string,
        answer: "allow_once",
      }),
    ).rejects.toThrow(/Only the session that spawned the worker/);
    await s.bossC.call("permission.answer", {
      sessionId: s.boss.id,
      requestId: note.id as string,
      answer: "deny",
    });
    expect(await waiting).toEqual({ answer: "deny", by: s.boss.id });
  });

  it("answers unanswered after the time is up", async () => {
    const s = await setup();
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 1000,
    });
    expect(r).toEqual({ answer: "unanswered" });
    const note = await asked(s.bossC, s.boss.id);
    expect(note.detail).toContain("No answer in 1 s: deny.");
    await expect(
      s.bossC.call("permission.answer", {
        sessionId: s.boss.id,
        requestId: note.id as string,
        answer: "allow_once",
      }),
    ).rejects.toThrow(/expired/);
  });

  it("answers no_spawner at once when nobody spawned the worker", async () => {
    const s = await setup(false);
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 120_000,
    });
    expect(r).toEqual({ answer: "no_spawner" });
  });

  it("answers no_spawner when the spawner is offline", async () => {
    const s = await setup();
    await s.bossC.call("session.unregister", { sessionId: s.boss.id });
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 120_000,
    });
    expect(r).toEqual({ answer: "no_spawner" });
  });

  it("resolves a waiting request as worker_offline when the worker goes offline", async () => {
    const s = await setup();
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 120_000,
    });
    await vi_waitFor(() => asked(s.bossC, s.boss.id).then((a) => a.id && a));
    const other = await h.authed();
    await other.call("session.unregister", { sessionId: s.worker.id });
    expect(await waiting).toEqual({ answer: "worker_offline" });
  });

  it("processes a heartbeat on the asking connection while the ask is pending", async () => {
    const s = await setup();
    // `call` is strictly one request at a time, so write the ask frame by hand.
    s.workerC.raw(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 9000,
        method: "permission.ask",
        params: { sessionId: s.worker.id, title: "t", timeoutMs: 120_000 },
      })}\n`,
    );
    const note = await vi_waitFor(() => asked(s.bossC, s.boss.id).then((a) => a.id && a));
    const lastSeen = async () =>
      (await s.bossC.call("session.list", {})).sessions.find((x) => x.id === s.worker.id)
        ?.lastSeenAt;
    const before = await lastSeen();
    h.clock.ms += 30_000;
    await s.workerC.call("session.heartbeat", { sessionId: s.worker.id });
    expect(await lastSeen()).not.toBe(before);
    h.clock.ms += 30_000;
    await s.workerC.call("session.heartbeat", { sessionId: s.worker.id });
    h.clock.ms += 30_000;
    await s.bossC.call("session.heartbeat", { sessionId: s.boss.id });
    h.daemon.sweep();
    const stillThere = await s.bossC.call("session.list", {});
    expect(stillThere.sessions.find((x) => x.id === s.worker.id)?.status).not.toBe("offline");
    await s.bossC.call("permission.answer", {
      sessionId: s.boss.id,
      requestId: note.id as string,
      answer: "allow_once",
    });
    const reply = await s.workerC.nextReply();
    expect(reply.id).toBe(9000);
    expect(reply.result).toMatchObject({ answer: "allow_once" });
  });

  it("an answered request resolves even if the asking connection dropped", async () => {
    const s = await setup();
    void s.workerC
      .call("permission.ask", { sessionId: s.worker.id, title: "t", timeoutMs: 120_000 })
      .catch(() => undefined);
    const note = await vi_waitFor(() => asked(s.bossC, s.boss.id).then((a) => a.id && a));
    s.workerC.close();
    await s.bossC.call("permission.answer", {
      sessionId: s.boss.id,
      requestId: note.id as string,
      answer: "allow_once",
    });
    await expect(
      s.bossC.call("permission.answer", {
        sessionId: s.boss.id,
        requestId: note.id as string,
        answer: "allow_once",
      }),
    ).rejects.toThrow(/already answered/);
  });

  it("limits the requests one worker has waiting", async () => {
    const s = await setup();
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      const c = await h.authed();
      pending.push(
        c.call("permission.ask", { sessionId: s.worker.id, title: `t${i}`, timeoutMs: 300 }),
      );
    }
    await vi_waitFor(async () => {
      const { messages } = await s.bossC.call("message.inbox", {
        sessionId: s.boss.id,
        unreadOnly: false,
      });
      return (
        messages.filter((m) => bodyOf(m).event === "permission.asked").length === 5 || undefined
      );
    });
    const c = await h.authed();
    await expect(
      c.call("permission.ask", { sessionId: s.worker.id, title: "t6", timeoutMs: 300 }),
    ).rejects.toThrow(/already has 5 permission requests/);
    await Promise.all(pending);
  });
});

async function vi_waitFor<T>(fn: () => Promise<T | undefined | false | "" | null>): Promise<T> {
  const end = Date.now() + 5_000;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
