import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

const text = (sessionId: string, to: string, t = "hi") => ({
  sessionId,
  to,
  kind: "text",
  body: { text: t },
});

const all = async (c: RawClient) =>
  (await c.call("session.list", { includeOffline: true })).sessions;
const one = async (c: RawClient, id: string) => (await all(c)).find((s) => s.id === id);
const holder = async (c: RawClient) => (await all(c)).find((s) => s.isOrchestrator)?.id ?? null;
const unread = async (c: RawClient, id: string): Promise<Message[]> =>
  (await c.call("message.inbox", { sessionId: id })).messages;

/** Wait until `h1` shows its permission request: the ask runs on another socket. */
async function askShown(c: RawClient, id: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await one(c, id))?.needsYou?.length) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the permission request never showed");
}

/** Every text message unread in a mailbox (more than one inbox page). */
async function allText(c: RawClient, id: string): Promise<Message[]> {
  const out: Message[] = [];
  for (;;) {
    const page = (await c.call("message.inbox", { sessionId: id, limit: 200 })).messages;
    if (page.length === 0) return out;
    out.push(...page.filter((m) => m.kind === "text"));
  }
}

const settings = (s: Record<string, unknown>) =>
  writeFileSync(join(h.dir, "settings.json"), JSON.stringify(s));

describe("stable identity", () => {
  it("keeps the id, lead role and mail through an MCP reconnect (resume hint)", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900, pid: 11 })).session;
    const b = (await register(c, { hostPid: 901, pid: 21 })).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    await c.call("message.send", text(b.id, "lead", "report"));
    // The old MCP process exits while Claude Code still runs: away, nothing else.
    await c.call("session.unregister", { sessionId: a.id, pid: 11 });
    expect((await one(c, a.id))?.awaySince).toBeDefined();
    expect(await holder(c)).toBe(a.id);
    const again = (await register(c, { hostPid: 900, pid: 12, resume: { sessionId: a.id } }))
      .session;
    expect(again.id).toBe(a.id);
    expect(again.name).toBe(a.name);
    expect(again.isOrchestrator).toBe(true);
    expect(again.awaySince).toBeUndefined();
    expect((await unread(c, a.id)).map((m) => bodyOf(m).text)).toEqual(["report"]);
  });

  it("keeps the id through a reconnect with no hint, by host and folder", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900, pid: 11 })).session;
    await c.call("session.unregister", { sessionId: a.id, pid: 11 });
    expect((await register(c, { hostPid: 900, pid: 12 })).session.id).toBe(a.id);
  });

  it("adopts the row of a resumed conversation (--resume): same id, lead, queued mail", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900, resume: { nativeId: "conv-n" } })).session;
    expect(a.nativeId).toBe("conv-n");
    const b = (await register(c, { hostPid: 901 })).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    // The window is closed.
    h.dead.add(900);
    h.daemon.sweep();
    expect((await one(c, a.id))?.status).toBe("offline");
    for (const t of ["one", "two", "three"]) {
      const r = await c.call("message.send", text(b.id, "lead", t));
      expect(r.deliveredTo).toMatchObject({ id: a.id, presence: "offline" });
    }
    h.clock.ms += 2 * 60_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    const back = (await register(c, { hostPid: 902, resume: { nativeId: "conv-n" } })).session;
    expect(back.id).toBe(a.id);
    expect(back.isOrchestrator).toBe(true);
    expect(back.status).toBe("idle");
    expect(back.hostPid).toBe(902);
    const w = await c.call("turn.wake", { sessionId: a.id, listenerId: "listener-1" });
    expect(w.messages.map((m) => bodyOf(m).text)).toEqual(["one", "two", "three"]);
  });

  it("does not adopt a conversation another live window holds", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900, resume: { nativeId: "conv-n" } })).session;
    const twin = (await register(c, { hostPid: 902, resume: { nativeId: "conv-n" } })).session;
    expect(twin.id).not.toBe(a.id);
  });

  it("does not adopt by id under a different live host or in another folder", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900 })).session;
    expect((await register(c, { hostPid: 903, resume: { sessionId: a.id } })).session.id).not.toBe(
      a.id,
    );
    h.dead.add(900);
    const other = join(tmpdir(), "elsewhere");
    expect(
      (await register(c, { hostPid: 904, cwd: other, resume: { sessionId: a.id } })).session.id,
    ).not.toBe(a.id);
    expect((await register(c, { hostPid: 905, resume: { sessionId: a.id } })).session.id).toBe(
      a.id,
    );
  });

  it("merges a new session into the closed one that holds the conversation", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900, resume: { nativeId: "conv-n" } })).session;
    const b = (await register(c, { hostPid: 901 })).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    h.dead.add(900);
    h.daemon.sweep();
    await c.call("message.send", text(b.id, "lead", "while closed"));
    // A window opens in the lead's folder while it is closed: it is not the lead's session. Its
    // hook binds the same conversation, which is the real resume.
    const n = (await register(c, { hostPid: 906, pid: 66 })).session;
    expect(n.id).not.toBe(a.id);
    const bound = await c.call("session.bind", {
      cli: "claude",
      nativeId: "conv-n",
      sessionId: n.id,
      pid: 66,
      turnStart: true,
    });
    expect(bound.session?.id).toBe(a.id);
    expect(bound.session?.isOrchestrator).toBe(true);
    expect(bound.session?.status).not.toBe("offline");
    expect((await unread(c, a.id)).map((m) => bodyOf(m).text)).toEqual(["while closed"]);
  });

  it("codex resume: the window's hook binds the thread and the ended session comes back", async () => {
    const c = await h.authed();
    const a = (await register(c, { cli: "codex", hostPid: 800, pid: 81 })).session;
    await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-t",
      hostPid: 800,
      turnStart: true,
    });
    const b = (await register(c, { cli: "codex", hostPid: 801, pid: 82 })).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    // Codex's SessionEnd: the window says the session ended. A stray process cannot bring it back.
    await c.call("session.unregister", { sessionId: a.id });
    expect((await c.rpc("session.heartbeat", { sessionId: a.id, pid: 81 })).error).toBeDefined();
    await c.call("message.send", text(b.id, "lead", "while closed"));
    // `codex resume`: a new window registers, and its first turn's hook binds the same thread.
    const n = (await register(c, { cli: "codex", hostPid: 802, pid: 83 })).session;
    expect(n.id).not.toBe(a.id);
    const bound = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-t",
      hostPid: 802,
      turnStart: true,
    });
    expect(bound.session?.id).toBe(a.id);
    expect(bound.session?.isOrchestrator).toBe(true);
    expect(await one(c, n.id)).toBeUndefined();
    expect((await unread(c, a.id)).map((m) => bodyOf(m).text)).toEqual(["while closed"]);
    expect(
      (await c.call("session.heartbeat", { sessionId: a.id, pid: 83 })).lastSeenAt,
    ).toBeDefined();
  });

  it("codex resume with no session in the window: the hook brings the closed session back", async () => {
    const c = await h.authed();
    const cwd = join(tmpdir(), "proj");
    const a = (await register(c, { cli: "codex", hostPid: 810, pid: 91 })).session;
    await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-u",
      hostPid: 810,
      cwd,
      turnStart: true,
    });
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    await c.call("session.unregister", { sessionId: a.id });
    await c.call("owner.send", { to: "lead", text: "kept" });
    // The hook knows only its parent pid first: it is told to find its host.
    const first = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-u",
      ppid: 4,
      cwd,
      turnStart: true,
    });
    expect(first).toMatchObject({ session: null, needsHost: true });
    // Codex hooks send no folder: only the same host process (the shared app-server) resumes.
    const stranger = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-u",
      hostPid: 811,
      turnStart: true,
    });
    expect(stranger.session).toBeNull();
    const back = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-u",
      hostPid: 810,
      turnStart: true,
    });
    expect(back.session?.id).toBe(a.id);
    expect(back.session?.isOrchestrator).toBe(true);
    expect(back.session?.status).toBe("idle");
    // A hook that sends its folder (OpenCode) resumes from a new host process in that folder.
    await c.call("session.unregister", { sessionId: a.id });
    const moved = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-u",
      hostPid: 812,
      cwd,
      turnStart: true,
    });
    expect(moved.session?.id).toBe(a.id);
    expect(moved.session?.hostPid).toBe(812);
  });

  it("answers an ended session with its own reason", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 900 })).session;
    await c.call("session.unregister", { sessionId: a.id });
    const r = await c.rpc("turn.end", { sessionId: a.id });
    expect((r.error?.data as { reason?: string } | undefined)?.reason).toBe("session_ended");
    const gone = await c.rpc("turn.end", { sessionId: "01J0000000000000000000000A" });
    expect((gone.error?.data as { reason?: string } | undefined)?.reason).toBe("session_gone");
  });
});

/** A lead with two background helpers: a waiting permission request, a need, a done watch. */
async function team(c: RawClient, w: RawClient) {
  settings({ leadAnswersHelpers: true });
  const lead = (await register(c, { name: "lead1", hostPid: 910 })).session;
  await c.call("orchestrator.claim", { sessionId: lead.id });
  const h1 = (
    await register(w, { name: "h1", hostPid: 911, acp: true, spawned: true, spawnedBy: lead.id })
  ).session;
  const h2 = (
    await register(c, { name: "h2", hostPid: 912, acp: true, spawned: true, spawnedBy: lead.id })
  ).session;
  // The ask resolves only when answered; `w` is not awaited for it.
  const ask = w.rpc("permission.ask", {
    sessionId: h1.id,
    title: "Run tests",
    kind: "execute",
    timeoutMs: 1_800_000,
  });
  // Still waiting when the test ends: the socket closes under it.
  ask.catch(() => undefined);
  await askShown(c, h1.id);
  await c.call("turn.start", { sessionId: h2.id });
  await c.call("session.notifyWhenDone", { sessionId: lead.id, target: h2.id });
  return { lead, h1, h2, ask };
}

describe("a sleep or a clock step", () => {
  const check = async (c: RawClient, ids: { lead: string; h1: string; h2: string }) => {
    expect(await holder(c)).toBe(ids.lead);
    const h1 = await one(c, ids.h1);
    expect(h1?.needsYou?.map((n) => n.kind)).toEqual(["permission"]);
    expect(h1?.status).not.toBe("offline");
  };

  it("after a sleep detected by the clocks, nobody goes away", async () => {
    const c = await h.authed();
    const w = await h.authed();
    const t = await team(c, w);
    h.daemon.sweep();
    h.clock.ms += 20 * 60_000;
    h.clock.slept += 20 * 60_000;
    h.daemon.sweep();
    await check(c, { lead: t.lead.id, h1: t.h1.id, h2: t.h2.id });
    for (const id of [t.lead.id, t.h1.id, t.h2.id]) {
      expect((await one(c, id))?.awaySince).toBeUndefined();
    }
  });

  it("after a clock step without a sleep (wall +5 min, monotonic +15 s), nobody goes away", async () => {
    const c = await h.authed();
    const w = await h.authed();
    const t = await team(c, w);
    h.daemon.sweep();
    h.clock.ms += 5 * 60_000;
    h.clock.slept += 5 * 60_000 - 15_000;
    h.daemon.sweep();
    await check(c, { lead: t.lead.id, h1: t.h1.id, h2: t.h2.id });
    expect((await one(c, t.lead.id))?.awaySince).toBeUndefined();
  });

  it("an undetected jump only makes sessions away: lead, ask, need and watch stay", async () => {
    const c = await h.authed();
    const w = await h.authed();
    const t = await team(c, w);
    h.daemon.sweep();
    h.clock.ms += 20 * 60_000;
    h.daemon.sweep();
    expect((await one(c, t.lead.id))?.awaySince).toBeDefined();
    await check(c, { lead: t.lead.id, h1: t.h1.id, h2: t.h2.id });
    // A helper's call before its heartbeat is proof of life, not an error.
    const r = await c.rpc("turn.wake", { sessionId: t.h1.id, listenerId: "listener-1" });
    expect(r.error).toBeUndefined();
    expect((await one(c, t.h1.id))?.awaySince).toBeUndefined();
    // The watch still fires when h2 finishes.
    await c.call("turn.end", { sessionId: t.h2.id });
    expect((await unread(c, t.lead.id)).map((m) => bodyOf(m).event)).toContain("session.done");
    // And the ask is still waiting: the lead may answer it.
    const { messages } = await c.call("message.inbox", { sessionId: t.lead.id, unreadOnly: false });
    const detail = String(
      bodyOf(messages.find((m) => bodyOf(m).event === "permission.asked")).detail,
    );
    const id = /request (\S+),/.exec(detail)?.[1];
    await c.call("permission.answer", {
      sessionId: t.lead.id,
      requestId: id,
      answer: "allow_once",
    });
    expect((await t.ask).result).toMatchObject({ answer: "allow_once" });
  });
});

describe("store and forward", () => {
  it("queues for an away session and says so", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "alpha", hostPid: 920 })).session;
    const b = (await register(c, { name: "beta", hostPid: 921 })).session;
    h.clock.ms += 50_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    const r = await c.call("message.send", text(b.id, "alpha"));
    expect(r.deliveredTo).toEqual({ id: a.id, name: "alpha", presence: "away" });
  });

  it("a helper's report to the lead with no lead reaches the session it reports to, even away", async () => {
    const c = await h.authed();
    const main = (await register(c, { name: "main", hostPid: 930 })).session;
    const helper = (
      await register(c, { name: "w1", hostPid: 931, spawned: true, spawnedBy: main.id })
    ).session;
    h.clock.ms += 50_000;
    await c.call("session.heartbeat", { sessionId: helper.id });
    h.daemon.sweep();
    const r = await c.call("message.send", text(helper.id, "lead", "done"));
    expect(r.deliveredTo).toMatchObject({ id: main.id, presence: "away" });
    const r2 = await c.call("message.send", text(helper.id, "@reports-to", "also"));
    expect(r2.deliveredTo.id).toBe(main.id);
  });
});

describe("hot swap", () => {
  it("moves reports, helpers, asks and watches to the new lead in one step", async () => {
    settings({ leadAnswersHelpers: true });
    const c = await h.authed();
    const w = await h.authed();
    const ev = await h.authed();
    await ev.call("events.subscribe", { topics: ["orchestrator.changed"] });
    const l1 = (await register(c, { name: "l1", hostPid: 940 })).session;
    const l2 = (await register(c, { name: "l2", hostPid: 941 })).session;
    // h2 was started by l1 before it led; h1 after.
    const h2 = (await register(c, { name: "h2", hostPid: 943, spawned: true, spawnedBy: l1.id }))
      .session;
    await c.call("orchestrator.claim", { sessionId: l1.id });
    await c.call("message.inbox", { sessionId: l1.id });
    const h1 = (await register(w, { name: "h1", hostPid: 942, spawned: true, spawnedBy: l1.id }))
      .session;
    // A task l1 sends as lead, not yet handed over.
    await c.call("message.send", text(l1.id, "h1", "task from l1"));
    await c.call("message.send", text(h1.id, "lead", "report 1"));
    await c.call("message.send", text(h1.id, "lead", "report 2"));
    await c.call("message.send", text(h2.id, "l1", "by name"));
    const ask = w.rpc("permission.ask", {
      sessionId: h1.id,
      title: "Run tests",
      kind: "execute",
      timeoutMs: 1_800_000,
    });
    await askShown(c, h1.id);
    await c.call("turn.start", { sessionId: h1.id });
    await c.call("session.notifyWhenDone", { sessionId: l1.id, target: h1.id });

    await c.call("orchestrator.claim", { sessionId: l2.id, via: "home" });

    const mine = await unread(c, l2.id);
    const texts = mine.map((m) => bodyOf(m).text ?? bodyOf(m).event);
    expect(texts).toContain("report 1");
    expect(texts).toContain("report 2");
    expect(texts).not.toContain("by name");
    const granted = mine.find((m) => bodyOf(m).event === "orchestrator.granted");
    expect(String(bodyOf(granted).detail)).toContain("Helpers reporting to you: h1");
    expect(String(bodyOf(granted).detail)).toContain("moved to you");
    const asked = mine.filter((m) => bodyOf(m).event === "permission.asked");
    expect(asked).toHaveLength(1);
    const old = await unread(c, l1.id);
    expect(old.map((m) => bodyOf(m).text ?? bodyOf(m).event)).toEqual([
      "by name",
      "orchestrator.revoked",
    ]);
    expect(String(bodyOf(old[1]).detail)).toContain("(l2) is the lead now");
    expect((await one(c, h1.id))?.reportsTo).toBe(l2.id);
    expect((await one(c, h2.id))?.reportsTo).toBe(l1.id);
    // The new lead may answer the request; the old one may not.
    const id = /request (\S+),/.exec(String(bodyOf(asked[0]).detail))?.[1];
    const refused = await c.rpc("permission.answer", {
      sessionId: l1.id,
      requestId: id,
      answer: "deny",
    });
    expect(refused.error).toBeDefined();
    await c.call("permission.answer", { sessionId: l2.id, requestId: id, answer: "allow_once" });
    expect((await ask).result).toMatchObject({ answer: "allow_once" });
    // The task l1 sent before the swap is still a task.
    const r = await c.call("turn.end", { sessionId: h1.id });
    expect(r.messages.find((m) => bodyOf(m).text === "task from l1")?.fromLead).toBe(true);
    // The watch moved: l2 hears when h1 is done.
    await c.call("turn.end", { sessionId: h1.id });
    expect((await unread(c, l2.id)).map((m) => bodyOf(m).event)).toContain("session.done");
    // l1 sending after the swap: not a task.
    const late = await c.call("message.send", text(l1.id, "h1", "late"));
    expect(late.message.fromLead).toBe(false);
    // Both notices wake: they come with a turn.
    await ev.waitForEvents(2);
    const changed = ev.events.at(-1);
    expect(changed?.data).toMatchObject({
      orchestrator: l2.id,
      previous: l1.id,
      moved: { messages: 3, helpers: 1, asks: 1, watches: 1 },
    });
  });

  it("a helper's question asked in the old lead's window moves to the new lead's window", async () => {
    const c = await h.authed("mcp");
    const l1 = (await register(c, { name: "l1", hostPid: 945, forms: true })).session;
    const l2 = (await register(c, { name: "l2", hostPid: 946, forms: true })).session;
    await c.call("orchestrator.claim", { sessionId: l1.id });
    const h1 = (await register(c, { name: "h1", hostPid: 947, spawned: true, spawnedBy: l1.id }))
      .session;
    await c.call("needs.set", {
      sessionId: h1.id,
      need: { id: "q1", kind: "question", text: "Which branch?", answerable: "here" },
    });
    expect((await one(c, h1.id))?.needsYou?.[0]?.askIn).toBe(l1.id);
    await c.call("orchestrator.claim", { sessionId: l2.id });
    expect((await one(c, h1.id))?.needsYou?.[0]?.askIn).toBe(l2.id);
    // The note asking for show_need moved with the role too.
    const mine = await unread(c, l2.id);
    expect(mine.map((m) => bodyOf(m).event)).toContain("needs.you");
  });

  it("a swap alone wakes neither lead, and a moved report wakes the new one", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "a", hostPid: 965 })).session;
    const b = (await register(c, { name: "b", hostPid: 966 })).session;
    const s = (await register(c, { name: "s", hostPid: 967 })).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    await c.call("orchestrator.claim", { sessionId: b.id });
    const wa = await c.call("turn.wake", { sessionId: a.id, listenerId: "listener-a" });
    expect(wa.messages).toEqual([]);
    const wb = await c.call("turn.wake", { sessionId: b.id, listenerId: "listener-b" });
    expect(wb.messages).toEqual([]);
    // A report sent to the lead is an ordinary message: it wakes whoever leads now.
    await c.call("message.send", text(s.id, "lead", "helper result"));
    const wb2 = await c.call("turn.wake", { sessionId: b.id, listenerId: "listener-b" });
    expect(wb2.messages.map((m) => bodyOf(m).text)).toEqual(["helper result"]);
  });

  it("every report to lead ends in the final holder's mailbox when claims race sends", async () => {
    const c = await h.authed();
    const d = await h.authed();
    const l1 = (await register(c, { name: "l1", hostPid: 950 })).session;
    const l2 = (await register(c, { name: "l2", hostPid: 951 })).session;
    const s = (await register(c, { name: "s", hostPid: 952 })).session;
    await c.call("orchestrator.claim", { sessionId: l1.id });
    const sends: Promise<unknown>[] = [];
    const claims: Promise<unknown>[] = [];
    for (let i = 0; i < 200; i++) {
      sends.push(c.call("message.send", text(s.id, "lead", `m${i}`)));
      if (i % 10 === 0) {
        claims.push(d.call("orchestrator.claim", { sessionId: (i / 10) % 2 ? l1.id : l2.id }));
      }
    }
    await Promise.all([...sends, ...claims]);
    const final = (await holder(c)) as string;
    const other = final === l1.id ? l2.id : l1.id;
    const got = await allText(c, final);
    const left = await allText(c, other);
    expect(got).toHaveLength(200);
    expect(left).toHaveLength(0);
  });

  it("two claims at once leave one holder and consistent notices", async () => {
    const c = await h.authed();
    const d = await h.authed();
    const a = (await register(c, { name: "a", hostPid: 960 })).session;
    const b = (await register(c, { name: "b", hostPid: 961 })).session;
    await Promise.all([
      c.call("orchestrator.claim", { sessionId: a.id, via: "home" }),
      d.call("orchestrator.claim", { sessionId: b.id }),
    ]);
    const final = await holder(c);
    expect([a.id, b.id]).toContain(final);
    const loser = final === a.id ? b.id : a.id;
    const events = (await unread(c, loser)).map((m) => bodyOf(m).event);
    expect(events).toEqual(["orchestrator.granted", "orchestrator.revoked"]);
  });

  it("a person can make an away session the lead", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "a", hostPid: 970 })).session;
    const b = (await register(c, { name: "b", hostPid: 971 })).session;
    h.clock.ms += 50_000;
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect((await one(c, a.id))?.awaySince).toBeDefined();
    await c.call("orchestrator.claim", { sessionId: a.id, via: "home" });
    expect(await holder(c)).toBe(a.id);
  });
});

describe("daemon restart", () => {
  it("keeps needs, done watches, the lead and its mail", async () => {
    const c = await h.authed();
    const lead = (await register(c, { name: "boss1", hostPid: 980 })).session;
    const helper = (await register(c, { name: "w", hostPid: 981 })).session;
    await c.call("orchestrator.claim", { sessionId: lead.id });
    await c.call("needs.set", {
      sessionId: helper.id,
      need: { id: "q1", kind: "question", text: "Which branch?", answerable: "here" },
    });
    await c.call("turn.start", { sessionId: helper.id });
    await c.call("session.notifyWhenDone", { sessionId: lead.id, target: helper.id });
    h.dead.add(980);
    h.daemon.sweep();
    await c.call("message.send", text(helper.id, "lead", "kept"));
    await h.restart();
    const d = await h.authed();
    expect((await one(d, helper.id))?.needsYou?.map((n) => n.id)).toEqual(["q1"]);
    expect(await holder(d)).toBe(lead.id);
    await d.call("turn.end", { sessionId: helper.id });
    const mail = (await unread(d, lead.id)).map((m) => bodyOf(m).text ?? bodyOf(m).event);
    expect(mail).toContain("kept");
    expect(mail).toContain("session.done");
  });
});

describe("preferred lead", () => {
  it("never takes the role by itself: not from an away lead, not when nobody leads", async () => {
    settings({ leadCli: "claude" });
    const c = await h.authed();
    const a = (await register(c, { name: "a", hostPid: 990 })).session;
    expect(a.isOrchestrator).toBe(false);
    await c.call("orchestrator.claim", { sessionId: a.id });
    h.clock.ms += 50_000;
    h.daemon.sweep();
    const b = (await register(c, { name: "b", hostPid: 991 })).session;
    expect(b.isOrchestrator).toBe(false);
    expect(await holder(c)).toBe(a.id);
    await c.call("orchestrator.clear", {});
    const d = (await register(c, { name: "d", hostPid: 992 })).session;
    expect(d.isOrchestrator).toBe(false);
    expect(await holder(c)).toBeNull();
  });
});

describe("removing the lead", () => {
  it("leaves no lead; a helper's report goes to the session it reports to", async () => {
    const c = await h.authed();
    const main = (await register(c, { name: "main", hostPid: 995 })).session;
    const lead = (await register(c, { name: "lead2", hostPid: 996 })).session;
    const helper = (
      await register(c, { name: "w", hostPid: 997, spawned: true, spawnedBy: main.id })
    ).session;
    await c.call("orchestrator.claim", { sessionId: lead.id });
    await c.call("session.remove", { sessionId: lead.id });
    expect(await holder(c)).toBeNull();
    const r = await c.call("message.send", text(helper.id, "lead"));
    expect(r.deliveredTo.id).toBe(main.id);
  });
});
