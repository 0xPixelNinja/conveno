import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OWNER_SESSION_ID } from "@conveno/protocol";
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
  main: { id: string; name: string };
  worker: { id: string; name: string };
  bossC: RawClient;
  workerC: RawClient;
}

const setLeadAnswers = (on: boolean) =>
  writeFileSync(join(h.dir, "settings.json"), JSON.stringify({ leadAnswersHelpers: on }));

async function setup(withSpawner = true, leadAnswers = true): Promise<Setup> {
  setLeadAnswers(leadAnswers);
  const bossC = await h.authed();
  const workerC = await h.authed();
  const main = (await register(bossC, { name: "main", hostPid: 50 })).session;
  const worker = (
    await register(workerC, {
      name: "w1",
      hostPid: 60,
      spawned: true,
      ...(withSpawner ? { spawnedBy: main.id } : {}),
    })
  ).session;
  return { main, worker, bossC, workerC };
}

const asked = async (c: RawClient, main: string) => {
  const { messages } = await c.call("message.inbox", { sessionId: main, unreadOnly: false });
  const m = messages.find((x) => bodyOf(x).event === "permission.asked");
  const detail = String(bodyOf(m).detail ?? "");
  return { message: m, detail, id: /request (\S+),/.exec(detail)?.[1] };
};

describe("permission.ask and permission.answer (leadAnswersHelpers on)", () => {
  it("tells the spawner, and resolves with its answer", async () => {
    const s = await setup();
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "rm -rf build",
      kind: "execute",
      timeoutMs: 120_000,
      unanswered: "allow",
    });
    const note = await vi_waitFor(() => asked(s.bossC, s.main.id).then((a) => a.id && a));
    expect(note.message?.kind).toBe("system");
    expect(note.detail).toContain("w1 wants to run: rm -rf build (execute).");
    expect(note.detail).toContain("answer_permission");
    expect(note.detail).toContain("No answer in 2 min: allow.");
    await s.bossC.call("permission.answer", {
      sessionId: s.main.id,
      requestId: note.id as string,
      answer: "allow_always",
    });
    expect(await waiting).toEqual({ answer: "allow_always", by: s.main.id });
    // Answered once: the request is gone.
    await expect(
      s.bossC.call("permission.answer", {
        sessionId: s.main.id,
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
    const note = await vi_waitFor(() => asked(s.bossC, s.main.id).then((a) => a.id && a));
    await expect(
      other.call("permission.answer", {
        sessionId: x.id,
        requestId: note.id as string,
        answer: "allow_once",
      }),
    ).rejects.toThrow(/Only the session that spawned the helper/);
    await s.bossC.call("permission.answer", {
      sessionId: s.main.id,
      requestId: note.id as string,
      answer: "deny",
    });
    expect(await waiting).toEqual({ answer: "deny", by: s.main.id });
  });

  it("answers unanswered after the time is up", async () => {
    const s = await setup();
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 1000,
    });
    expect(r).toEqual({ answer: "unanswered" });
    const note = await asked(s.bossC, s.main.id);
    expect(note.detail).toContain("No answer in 1 s: deny.");
    await expect(
      s.bossC.call("permission.answer", {
        sessionId: s.main.id,
        requestId: note.id as string,
        answer: "allow_once",
      }),
    ).rejects.toThrow(/expired/);
  });

  it("waits for the person when nobody spawned the helper, then answers unanswered", async () => {
    const s = await setup(false);
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 1000,
    });
    expect(r).toEqual({ answer: "unanswered" });
  });

  it("sends no notice when the spawner is offline, and still waits for the person", async () => {
    const s = await setup();
    await s.bossC.call("session.unregister", { sessionId: s.main.id });
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 1000,
    });
    expect(r).toEqual({ answer: "unanswered" });
  });

  it("resolves a waiting request as worker_offline when the helper goes offline", async () => {
    const s = await setup();
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 120_000,
    });
    await vi_waitFor(() => asked(s.bossC, s.main.id).then((a) => a.id && a));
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
    const note = await vi_waitFor(() => asked(s.bossC, s.main.id).then((a) => a.id && a));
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
    await s.bossC.call("session.heartbeat", { sessionId: s.main.id });
    h.daemon.sweep();
    const stillThere = await s.bossC.call("session.list", {});
    expect(stillThere.sessions.find((x) => x.id === s.worker.id)?.status).not.toBe("offline");
    await s.bossC.call("permission.answer", {
      sessionId: s.main.id,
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
    const note = await vi_waitFor(() => asked(s.bossC, s.main.id).then((a) => a.id && a));
    s.workerC.close();
    await s.bossC.call("permission.answer", {
      sessionId: s.main.id,
      requestId: note.id as string,
      answer: "allow_once",
    });
    await expect(
      s.bossC.call("permission.answer", {
        sessionId: s.main.id,
        requestId: note.id as string,
        answer: "allow_once",
      }),
    ).rejects.toThrow(/already answered/);
  });

  it("limits the requests one helper has waiting", async () => {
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
        sessionId: s.main.id,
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

describe("permission.ask is human first", () => {
  const options = (need: { options?: { id: string; effect: string }[] }) => need.options ?? [];

  async function ask(s: Setup, timeoutMs = 120_000) {
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "npm test",
      kind: "execute",
      timeoutMs,
    });
    const tui = await h.authed("cli");
    const need = await vi_waitFor(async () => {
      const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
      return row?.needsYou?.[0];
    });
    return { waiting, tui, need };
  }

  it("with no time limit (0) the need has no expiry and waits until the person answers", async () => {
    const s = await setup(true, false);
    const { waiting, tui, need } = await ask(s, 0);
    expect(need.expiresAt).toBeUndefined();
    // A long time later nothing has settled it.
    h.clock.ms += 7 * 24 * 3_600_000;
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "deny" },
      via: "tui",
    });
    expect(await waiting).toEqual({ answer: "deny", by: OWNER_SESSION_ID });
  });

  it("shows a need on the helper, and the person's answer settles the ask", async () => {
    const s = await setup(true, false);
    const { waiting, tui, need } = await ask(s);
    expect(need).toMatchObject({
      kind: "permission",
      text: "npm test",
      tool: "execute",
      answerable: "here",
      expiresAt: new Date(h.clock.ms + 120_000).toISOString(),
    });
    expect(options(need).map((o) => o.effect)).toEqual(["allow_once", "allow_always", "deny"]);
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "allow" },
      via: "tui",
    });
    expect(await waiting).toEqual({ answer: "allow_once", by: OWNER_SESSION_ID });
    const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
    expect(row?.needsYou).toBeUndefined();
  });

  it("maps a deny to deny", async () => {
    const s = await setup(true, false);
    const { waiting, tui, need } = await ask(s);
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "deny" },
      via: "tui",
    });
    expect(await waiting).toEqual({ answer: "deny", by: OWNER_SESSION_ID });
  });

  it("clears the need when the ask times out", async () => {
    const s = await setup(true, false);
    const { waiting, tui } = await ask(s, 300);
    expect(await waiting).toEqual({ answer: "unanswered" });
    const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
    expect(row?.needsYou).toBeUndefined();
  });

  it("works for a helper with no spawner", async () => {
    const s = await setup(false, false);
    const { waiting, tui, need } = await ask(s);
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "allow" },
      via: "tui",
    });
    expect(await waiting).toEqual({ answer: "allow_once", by: OWNER_SESSION_ID });
  });

  it("refuses permission.answer and sends the spawner no notice when the setting is off", async () => {
    const s = await setup(true, false);
    const { waiting, tui, need } = await ask(s);
    const { messages } = await s.bossC.call("message.inbox", {
      sessionId: s.main.id,
      unreadOnly: false,
    });
    expect(messages.filter((m) => bodyOf(m).event === "permission.asked")).toEqual([]);
    const r = await s.bossC.rpc("permission.answer", {
      sessionId: s.main.id,
      requestId: need.id.replace(/^ask-/, ""),
      answer: "allow_once",
    });
    expect(r.error?.code).toBe(-32003);
    expect(r.error?.message).toContain("Only the user answers a helper's requests");
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "deny" },
      via: "tui",
    });
    expect(await waiting).toMatchObject({ answer: "deny" });
  });

  it("when the setting is on, the lead's answer settles the ask and clears the need", async () => {
    const s = await setup(true, true);
    const { waiting, tui } = await ask(s);
    const note = await vi_waitFor(() => asked(s.bossC, s.main.id).then((a) => a.id && a));
    await s.bossC.call("permission.answer", {
      sessionId: s.main.id,
      requestId: note.id as string,
      answer: "allow_once",
    });
    expect(await waiting).toEqual({ answer: "allow_once", by: s.main.id });
    const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
    expect(row?.needsYou).toBeUndefined();
  });

  it("tells the lead once when a helper first waits, and not for the lead itself", async () => {
    const s = await setup(true, false);
    await s.bossC.call("orchestrator.claim", { sessionId: s.main.id });
    const notes = async () =>
      (await s.bossC.call("message.inbox", { sessionId: s.main.id, unreadOnly: false })).messages
        .filter((m) => bodyOf(m).event === "needs.you")
        .map((m) => String(bodyOf(m).detail))
        // The whole inbox comes newest first; oldest first reads better here.
        .reverse();
    const need = {
      id: "n1",
      kind: "permission" as const,
      text: "Run npm test in api.",
      tool: "Bash",
      answerable: "here" as const,
    };
    await s.workerC.call("needs.set", { sessionId: s.worker.id, need });
    await s.workerC.call("needs.set", { sessionId: s.worker.id, need: { ...need, text: "again" } });
    const got = await notes();
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(
      "is waiting for you: Bash: Run npm test in api. Only the user can answer",
    );
    expect(got[0]).toContain("(w1)");
    await s.bossC.call("needs.set", { sessionId: s.main.id, need });
    expect(await notes()).toHaveLength(1);
    // A question keeps its own question mark.
    await s.workerC.call("needs.set", {
      sessionId: s.worker.id,
      need: { id: "n2", kind: "question", text: "Pick: Which one?", answerable: "here" },
    });
    expect((await notes()).at(-1)).toContain("is waiting for you: Pick: Which one? Only the user");
  });

  it("does not tell the lead about a session it did not start", async () => {
    const s = await setup(true, false);
    await s.bossC.call("orchestrator.claim", { sessionId: s.main.id });
    const strayC = await h.authed();
    const stray = (await register(strayC, { name: "stray", hostPid: 90 })).session;
    await strayC.call("needs.set", {
      sessionId: stray.id,
      need: { id: "n1", kind: "question", text: "Which one?", answerable: "here" },
    });
    const { messages } = await s.bossC.call("message.inbox", {
      sessionId: s.main.id,
      unreadOnly: false,
    });
    expect(messages.filter((m) => bodyOf(m).event === "needs.you")).toHaveLength(0);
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
