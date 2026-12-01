import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FROM_USER_NOTICE,
  formatContinuation,
  formatHookContext,
  formatInbox,
  NOT_FROM_USER_NOTICE,
} from "@conveno/core";
import { OWNER_SESSION_ID, RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

const repoDir = join(tmpdir(), "proj");

async function peer(name: string, over: Record<string, unknown> = {}) {
  const c = await h.authed("mcp");
  const { session } = await register(c, { name, repo: { root: repoDir }, cwd: repoDir, ...over });
  return { c, id: session.id };
}

const text = (t: string) => ({ kind: "text", body: { text: t } });

async function waitFor(c: RawClient, count: number) {
  await c.waitForEvents(count);
  return c.events;
}

describe("events.subscribe without a session", () => {
  it("lets a cli connection hear every event, once", async () => {
    const app = await h.authed("cli");
    expect(await app.call("events.subscribe", {})).toMatchObject({ subscribed: expect.any(Array) });
    const a = await peer("alpha");
    const b = await peer("beta");
    await a.c.call("message.send", { sessionId: a.id, to: "beta", ...text("hi") });
    const events = await waitFor(app, 3);
    expect(events.map((e) => e.event)).toEqual([
      "session.updated",
      "session.updated",
      "message.received",
    ]);
    const received = events[2];
    expect(received?.event === "message.received" && received.data.message.from).toBe(a.id);
    expect(b.id).not.toBe(a.id);
  });

  it("refuses it on other connections and keeps session subscriptions scoped", async () => {
    const mcp = await h.authed("mcp");
    const r = await mcp.rpc("events.subscribe", {});
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);

    const a = await peer("alpha");
    const b = await peer("beta");
    await a.c.call("events.subscribe", { sessionId: a.id, topics: ["message.received"] });
    await b.c.call("message.send", { sessionId: b.id, to: "alpha", ...text("x") });
    await a.c.waitForEvents(1);
    await a.c.call("message.send", { sessionId: a.id, to: "beta", ...text("y") });
    await b.c.call("session.list", {});
    expect(a.c.events).toHaveLength(1);
    expect(b.c.events).toHaveLength(0);
  });
});

describe("messages to you", () => {
  it("stores a message for the owner and tells a global subscriber", async () => {
    const app = await h.authed("cli");
    await app.call("events.subscribe", { topics: ["message.received"] });
    const a = await peer("alpha");
    const sent = await a.c.call("message.send", { sessionId: a.id, to: "you", ...text("done") });
    expect(sent.deliveredTo).toEqual({ id: OWNER_SESSION_ID, name: "you" });
    expect(sent.delivery).toBe("inbox");
    await app.waitForEvents(1);

    const inbox = await app.call("owner.inbox", {});
    expect(inbox.unreadCount).toBe(0);
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({ fromName: "alpha", to: "you" });
    expect(bodyOf(inbox.messages[0]).text).toBe("done");

    // `you` never shows in the session list.
    const list = await app.call("session.list", { includeOffline: true });
    expect(list.sessions.map((s) => s.name)).toEqual(["alpha"]);
  });

  it("counts unread, filters with unreadOnly, and acks", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    await a.c.call("message.send", { sessionId: a.id, to: "you", ...text("one") });
    await a.c.call("message.send", { sessionId: a.id, to: "you", ...text("two") });
    const first = await app.call("owner.inbox", { unreadOnly: true, limit: 1 });
    expect(first.messages.map((m) => bodyOf(m).text)).toEqual(["two"]);
    expect(first.unreadCount).toBe(1);
    const all = await app.call("owner.inbox", {});
    expect(all.messages.map((m) => bodyOf(m).text)).toEqual(["one", "two"]);
    const ids = all.messages.map((m) => m.id);
    expect(await app.call("owner.ack", { ids })).toEqual({ acked: 2 });
    expect(await app.call("owner.ack", { ids })).toEqual({ acked: 0 });
    expect((await app.call("owner.inbox", { unreadOnly: true })).messages).toEqual([]);
  });

  it("answers a reply to the owner's message id too", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    const sent = await app.call("owner.send", { to: "alpha", text: "hello" });
    const reply = await a.c.call("message.send", {
      sessionId: a.id,
      to: sent.message.from,
      ...text("hi back"),
    });
    expect(reply.deliveredTo.name).toBe("you");
    expect((await app.call("owner.inbox", {})).messages).toHaveLength(1);
  });

  it("keeps the owner's mailbox to cli connections", async () => {
    const mcp = await h.authed("mcp");
    for (const [method, params] of [
      ["owner.inbox", {}],
      ["owner.ack", { ids: ["01ARZ3NDEKTSV4RRFFQ69G5FAV"] }],
      ["owner.send", { to: "alpha", text: "x" }],
    ] as const) {
      const r = await mcp.rpc(method, params);
      expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
    }
  });
});

describe("owner.send", () => {
  it("delivers as `you`, like a session's message", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha", { cli: "codex" });
    await a.c.call("events.subscribe", { sessionId: a.id, topics: ["message.received"] });
    const res = await app.call("owner.send", { to: "alpha", text: "status?", urgent: true });
    expect(res.deliveredTo).toMatchObject({ id: a.id, name: "alpha" });
    expect(res.delivery).toBe("next_turn");
    expect(res.message).toMatchObject({
      from: OWNER_SESSION_ID,
      fromName: "you",
      urgent: true,
    });
    await a.c.waitForEvents(1);
    const inbox = await a.c.call("message.inbox", { sessionId: a.id });
    expect(inbox.messages[0]).toMatchObject({ fromName: "you", from: OWNER_SESSION_ID });
    expect(bodyOf(inbox.messages[0]).text).toBe("status?");
  });

  it("starts an automatic turn in an auto-mode session", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha", { auto: true });
    await app.call("owner.send", { to: "alpha", text: "go" });
    const turn = await a.c.call("turn.end", { sessionId: a.id });
    expect(turn.messages.map((m) => bodyOf(m).text)).toEqual(["go"]);
  });

  it("refuses a message to yourself and to a missing session", async () => {
    const app = await h.authed("cli");
    const self = await app.rpc("owner.send", { to: "you", text: "x" });
    expect(self.error?.code).toBe(RpcErrorCode.InvalidParams);
    const none = await app.rpc("owner.send", { to: "nobody", text: "x" });
    expect(none.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("fails cleanly for a session on another device", async () => {
    const app = await h.authed("cli");
    const r = await app.rpc("owner.send", { to: "laptop:you", text: "x" });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
  });
});

describe("how a session reads an owner message", () => {
  const expectFromUser = (t: string) => {
    expect(t).toContain("Message from the user (the person at this computer)");
    expect(t).toContain(FROM_USER_NOTICE);
    expect(t).not.toContain(NOT_FROM_USER_NOTICE);
    expect(t).not.toContain("Task from the orchestrator");
    expect(t).not.toContain("Message from you (system)");
  };

  it("is framed as the user's own on every delivery path", async () => {
    const app = await h.authed("cli");
    const lead = await peer("boss");
    await lead.c.call("orchestrator.claim", { sessionId: lead.id }).catch(() => undefined);
    const a = await peer("alpha", { auto: true });
    const b = await peer("beta");

    // Hook next-turn delivery and the inbox tool.
    await app.call("owner.send", { to: "beta", text: "from the shell" });
    const inbox = await b.c.call("message.inbox", { sessionId: b.id, unreadOnly: true });
    expectFromUser(formatInbox(inbox.messages, inbox.unreadCount));
    await app.call("owner.send", { to: "beta", text: "again" });
    const delivered = await b.c.call("message.deliver", { sessionId: b.id });
    expectFromUser(formatHookContext(delivered.messages));

    // End-of-turn continuation and idle wake in auto mode.
    await app.call("owner.send", { to: "alpha", text: "one" });
    const woke = await a.c.call("turn.wake", { sessionId: a.id, listenerId: "listener-1" });
    expectFromUser(formatContinuation(woke.messages, woke.orchestrator, woke.remaining));
    await app.call("owner.send", { to: "alpha", text: "two" });
    const ended = await a.c.call("turn.end", { sessionId: a.id });
    expectFromUser(formatContinuation(ended.messages, ended.orchestrator, ended.remaining));
  });
});

describe("the name `you`", () => {
  it("is reserved at registration and rename", async () => {
    const c = await h.authed("mcp");
    const r = await register(c, { name: "you" }).catch((e: Error) => e);
    expect(String(r)).toContain("reserved");
    const a = await peer("alpha");
    const rename = await a.c.rpc("session.rename", { sessionId: a.id, name: "you" });
    expect(rename.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(rename.error?.message).toContain("reserved");
  });
});

describe("tickets to you", () => {
  it("opens a ticket for the owner, who answers it from a cli connection", async () => {
    const app = await h.authed("cli");
    await app.call("events.subscribe", {});
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", {
      sessionId: w.id,
      question: "Delete the old table?",
      options: ["yes", "no"],
      to: "you",
    });
    expect(ticket).toMatchObject({ status: "open", toSession: OWNER_SESSION_ID });
    await app.waitForEvents(2);
    expect(app.events.some((e) => e.event === "ticket.created")).toBe(true);

    const open = await app.call("ticket.list", { status: "open" });
    expect(open.tickets.map((t) => t.id)).toEqual([ticket.id]);

    const done = await app.call("ticket.answer", { ticketId: ticket.id, response: "no" });
    expect(done.ticket).toMatchObject({ status: "answered", answeredBy: "human", answer: "no" });
    const inbox = await w.c.call("message.inbox", { sessionId: w.id });
    const answer = inbox.messages.find((m) => m.kind === "answer");
    expect(answer).toMatchObject({ fromName: "you", from: OWNER_SESSION_ID });
    expect(bodyOf(answer).response).toBe("no");
    // Told once, though the asker and the owner are both parties.
    await app.waitForEvents(3);
    expect(app.events.filter((e) => e.event === "ticket.answered")).toHaveLength(1);
  });

  it("does not let another session answer the owner's ticket", async () => {
    const w = await peer("worker");
    const other = await peer("other");
    const { ticket } = await w.c.call("ticket.create", {
      sessionId: w.id,
      question: "q?",
      to: "you",
    });
    const r = await other.c.rpc("ticket.answer", {
      sessionId: other.id,
      ticketId: ticket.id,
      response: "x",
    });
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
  });

  it("lets the owner allow or deny a permission ticket bound to the orchestrator", async () => {
    const boss = await peer("boss");
    await boss.c.call("orchestrator.claim", { sessionId: boss.id });
    const w = await peer("worker", { spawned: true });
    const app = await h.authed("cli");
    await app.call("events.subscribe", {});
    await app.call("permission.relay", { target: w.id, enabled: true });
    const r = await w.c.call("permission.request", {
      sessionId: w.id,
      tool: "Bash",
      command: "pnpm test",
      cwd: repoDir,
    });
    expect(r.relay).toBe(true);
    // Other events (the relay switch, the worker's status) can arrive first.
    while (!app.events.some((e) => e.event === "ticket.created")) {
      await app.waitForEvents(app.events.length + 1);
    }
    const done = await app.call("ticket.answer", {
      ticketId: r.ticket?.id,
      response: "deny",
    });
    expect(done.ticket).toMatchObject({ answer: "deny", answeredBy: "human" });
  });
});

describe("owner mailbox size", () => {
  const fill = async (n: number, from: { c: RawClient; id: string }) => {
    for (let i = 0; i < n; i++) {
      await from.c.call("message.send", { sessionId: from.id, to: "you", ...text(`m${i}`) });
    }
  };

  it("returns the newest messages, oldest first, and the newest unread", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    await fill(5, a);
    // An older urgent message must not crowd out the newest ones.
    await a.c.call("message.send", {
      sessionId: a.id,
      to: "you",
      urgent: true,
      ...text("late urgent"),
    });
    const page = await app.call("owner.inbox", { unreadOnly: true, limit: 3 });
    expect(page.messages.map((m) => (m.kind === "text" ? m.body.text : ""))).toEqual([
      "m3",
      "m4",
      "late urgent",
    ]);
    expect(page.unreadCount).toBe(3);
    const all = await app.call("owner.inbox", { limit: 2 });
    expect(all.messages.map((m) => (m.kind === "text" ? m.body.text : ""))).toEqual([
      "m4",
      "late urgent",
    ]);
  });

  it("prunes read mail beyond the newest 500 and read mail older than 30 days, never unread", async () => {
    const { OWNER_KEEP_MESSAGES, OWNER_READ_KEEP_MS } = await import("./server.js");
    const app = await h.authed("cli");
    const a = await peer("alpha");
    await fill(3, a);
    await app.call("owner.inbox", {});
    await a.c.call("message.send", { sessionId: a.id, to: "you", ...text("unread old") });
    h.clock.ms += OWNER_READ_KEEP_MS + 1_000;
    await a.c.call("message.send", { sessionId: a.id, to: "you", ...text("fresh") });
    h.daemon.sweep();
    const left = await app.call("owner.inbox", { limit: 50 });
    expect(left.messages.map((m) => (m.kind === "text" ? m.body.text : ""))).toEqual([
      "unread old",
      "fresh",
    ]);
    expect(OWNER_KEEP_MESSAGES).toBe(500);
  });

  it("pages through a long mailbox newest first and keeps unreadCount exact", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    await fill(12, a);
    const p1 = await app.call("owner.inbox", { unreadOnly: true, limit: 5 });
    expect(p1.unreadCount).toBe(7);
    const p2 = await app.call("owner.inbox", { unreadOnly: true, limit: 5 });
    const names = (r: typeof p1) => r.messages.map((m) => (m.kind === "text" ? m.body.text : ""));
    expect(names(p1)).toEqual(["m7", "m8", "m9", "m10", "m11"]);
    expect(names(p2)).toEqual(["m2", "m3", "m4", "m5", "m6"]);
    expect(p2.unreadCount).toBe(2);
  });
});

describe("owner.send to another machine", () => {
  it("is refused with a plain error", async () => {
    const app = await h.authed("cli");
    h.daemon.testRelay.set({
      resolveRemote: (to) => (to === "far" ? ({ id: "x", name: "far" } as never) : undefined),
      stop: () => undefined,
    });
    const r = await app.rpc("owner.send", { to: "far", text: "hi" });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(r.error?.message).toBe(
      "Sending to another machine from the app isn't supported yet. Message a session on this machine instead.",
    );
  });

  it("still sends to a local session that shares a name with a remote one", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    h.daemon.testRelay.set({
      resolveRemote: () => ({ id: "x", name: "alpha" }) as never,
      stop: () => undefined,
    });
    const res = await app.call("owner.send", { to: "alpha", text: "hi" });
    expect(res.deliveredTo.id).toBe(a.id);
  });

  it("puts a bounce notice for the owner into the owner's mailbox", async () => {
    const app = await h.authed("cli");
    h.daemon.testRelay
      .host()
      .notify(OWNER_SESSION_ID, "message.bounced", "No session by that name.");
    const inbox = await app.call("owner.inbox", {});
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({ kind: "system", body: { event: "message.bounced" } });
  });
});
