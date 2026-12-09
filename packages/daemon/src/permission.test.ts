import { RpcErrorCode } from "@conveno/protocol";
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
  mainC: RawClient;
  workerC: RawClient;
}

async function setup(withStarter = true): Promise<Setup> {
  const mainC = await h.authed();
  const workerC = await h.authed();
  const main = (await register(mainC, { name: "main", hostPid: 50 })).session;
  const worker = (
    await register(workerC, {
      name: "w1",
      hostPid: 60,
      spawned: true,
      acp: true,
      ...(withStarter ? { startedBy: main.id } : {}),
    })
  ).session;
  return { main, worker, mainC, workerC };
}

/** The need that shows the worker's request on Conveno's screen. */
const needOf = (tui: RawClient, worker: string) =>
  vi_waitFor(async () => {
    const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === worker);
    return row?.needsYou?.find((n) => n.id.startsWith("ask-"));
  });

const answer = (tui: RawClient, worker: string, id: string, optionId: string) =>
  tui.call("needs.answer", { sessionId: worker, id, answer: { optionId }, via: "tui" });

describe("permission.ask: only the person answers", () => {
  it("answers unanswered after the time is up", async () => {
    const s = await setup();
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 1000,
    });
    expect(r).toEqual({ answer: "unanswered" });
  });

  it("waits for the person when nobody started the helper, then answers unanswered", async () => {
    const s = await setup(false);
    const r = await s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 1000,
    });
    expect(r).toEqual({ answer: "unanswered" });
  });

  it("still waits for the person when the starter is offline", async () => {
    const s = await setup();
    await s.workerC.call("turn.start", { sessionId: s.worker.id });
    await s.mainC.call("session.unregister", { sessionId: s.main.id });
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
    await needOf(await h.authed("cli"), s.worker.id);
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
    const tui = await h.authed("cli");
    const need = await needOf(tui, s.worker.id);
    const lastSeen = async () =>
      (await s.mainC.call("session.list", {})).sessions.find((x) => x.id === s.worker.id)
        ?.lastSeenAt;
    const before = await lastSeen();
    h.clock.ms += 30_000;
    await s.workerC.call("session.heartbeat", { sessionId: s.worker.id });
    expect(await lastSeen()).not.toBe(before);
    h.clock.ms += 30_000;
    await s.workerC.call("session.heartbeat", { sessionId: s.worker.id });
    h.clock.ms += 30_000;
    await s.mainC.call("session.heartbeat", { sessionId: s.main.id });
    h.daemon.sweep();
    const stillThere = await s.mainC.call("session.list", {});
    expect(stillThere.sessions.find((x) => x.id === s.worker.id)?.status).not.toBe("offline");
    await answer(tui, s.worker.id, need.id, "allow");
    const reply = await s.workerC.nextReply();
    expect(reply.id).toBe(9000);
    expect(reply.result).toEqual({ answer: "allow_once" });
  });

  it("an answered request resolves even if the asking connection dropped", async () => {
    const s = await setup();
    void s.workerC
      .call("permission.ask", { sessionId: s.worker.id, title: "t", timeoutMs: 120_000 })
      .catch(() => undefined);
    const tui = await h.authed("cli");
    const need = await needOf(tui, s.worker.id);
    s.workerC.close();
    await answer(tui, s.worker.id, need.id, "allow");
    const again = await tui.rpc("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "allow" },
      via: "tui",
    });
    expect(again.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("limits the requests one helper has waiting", async () => {
    const s = await setup();
    const tui = await h.authed("cli");
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      const c = await h.authed();
      pending.push(
        c.call("permission.ask", { sessionId: s.worker.id, title: `t${i}`, timeoutMs: 300 }),
      );
    }
    await vi_waitFor(async () => {
      const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
      return (row?.needsYou ?? []).length === 5 || undefined;
    });
    const c = await h.authed();
    await expect(
      c.call("permission.ask", { sessionId: s.worker.id, title: "t6", timeoutMs: 300 }),
    ).rejects.toThrow(/already has 5 permission requests/);
    await Promise.all(pending);
  });

  it("never sends the starter a request to answer, and has no method for a session to answer", async () => {
    const s = await setup();
    const waiting = s.workerC.call("permission.ask", {
      sessionId: s.worker.id,
      title: "t",
      timeoutMs: 120_000,
    });
    const tui = await h.authed("cli");
    const need = await needOf(tui, s.worker.id);
    const { messages } = await s.mainC.call("message.inbox", {
      sessionId: s.main.id,
      unreadOnly: false,
    });
    expect(messages.filter((m) => bodyOf(m).event === "permission.asked")).toEqual([]);
    const r = await s.mainC.rpc("permission.answer", {
      sessionId: s.main.id,
      requestId: need.id.replace(/^ask-/, ""),
      answer: "allow_once",
    });
    expect(r.error?.code).toBe(RpcErrorCode.MethodNotFound);
    await answer(tui, s.worker.id, need.id, "deny");
    expect(await waiting).toEqual({ answer: "deny" });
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
    const s = await setup();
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
    expect(await waiting).toEqual({ answer: "deny" });
  });

  it("shows a need on the helper, and the person's answer settles the ask", async () => {
    const s = await setup();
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
    expect(await waiting).toEqual({ answer: "allow_once" });
    const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
    expect(row?.needsYou).toBeUndefined();
  });

  it("maps a deny to deny", async () => {
    const s = await setup();
    const { waiting, tui, need } = await ask(s);
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "deny" },
      via: "tui",
    });
    expect(await waiting).toEqual({ answer: "deny" });
  });

  it("clears the need when the ask times out", async () => {
    const s = await setup();
    const { waiting, tui } = await ask(s, 300);
    expect(await waiting).toEqual({ answer: "unanswered" });
    const row = (await tui.call("session.list", {})).sessions.find((x) => x.id === s.worker.id);
    expect(row?.needsYou).toBeUndefined();
  });

  it("works for a helper nobody started", async () => {
    const s = await setup(false);
    const { waiting, tui, need } = await ask(s);
    await tui.call("needs.answer", {
      sessionId: s.worker.id,
      id: need.id,
      answer: { optionId: "allow" },
      via: "tui",
    });
    expect(await waiting).toEqual({ answer: "allow_once" });
  });

  it("tells the starter once when its helper first waits, and not about itself", async () => {
    const s = await setup();
    const notes = async () =>
      (await s.mainC.call("message.inbox", { sessionId: s.main.id, unreadOnly: false })).messages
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
      "is waiting for the user: Bash: Run npm test in api. Only the user can answer",
    );
    expect(got[0]).toContain("(w1)");
    await s.mainC.call("needs.set", { sessionId: s.main.id, need });
    expect(await notes()).toHaveLength(1);
    // A question keeps its own question mark.
    await s.workerC.call("needs.set", {
      sessionId: s.worker.id,
      need: { id: "n2", kind: "question", text: "Pick: Which one?", answerable: "here" },
    });
    expect((await notes()).at(-1)).toContain(
      "is waiting for the user: Pick: Which one? Only the user",
    );
  });

  it("does not tell a session about a session it did not start", async () => {
    const s = await setup();
    const strayC = await h.authed();
    const stray = (await register(strayC, { name: "stray", hostPid: 90 })).session;
    await strayC.call("needs.set", {
      sessionId: stray.id,
      need: { id: "n1", kind: "question", text: "Which one?", answerable: "here" },
    });
    const { messages } = await s.mainC.call("message.inbox", {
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
