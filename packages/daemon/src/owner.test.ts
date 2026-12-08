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
  it("are refused with a plain error, since the owner has no inbox", async () => {
    const a = await peer("alpha");
    const r = await a.c.rpc("message.send", { sessionId: a.id, to: "you", ...text("done") });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(r.error?.message).toContain("The user reads your replies in this session");
  });

  it("are refused when replying to the owner's message id too", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    const sent = await app.call("owner.send", { to: "alpha", text: "hello" });
    const r = await a.c.rpc("message.send", {
      sessionId: a.id,
      to: sent.message.from,
      ...text("hi back"),
    });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
  });

  it("never show `you` in the session list", async () => {
    const app = await h.authed("cli");
    await h.authed("cli");
    const a = await peer("alpha");
    await app.call("owner.send", { to: "alpha", text: "hi" });
    const list = await app.call("session.list", {});
    expect(list.sessions.map((s) => s.name)).toEqual(["alpha"]);
    expect(a.id).toBeDefined();
  });

  it("keep owner.send to cli connections", async () => {
    const mcp = await h.authed("mcp");
    const r = await mcp.rpc("owner.send", { to: "alpha", text: "x" });
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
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

  it("starts an automatic turn in an idle session", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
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
    const lead = await peer("main");
    await lead.c.call("orchestrator.claim", { sessionId: lead.id }).catch(() => undefined);
    const a = await peer("alpha");
    const b = await peer("beta");

    // Hook next-turn delivery and the inbox tool.
    await app.call("owner.send", { to: "beta", text: "from the shell" });
    const inbox = await b.c.call("message.inbox", { sessionId: b.id, unreadOnly: true });
    expectFromUser(formatInbox(inbox.messages, inbox.unreadCount));
    await app.call("owner.send", { to: "beta", text: "again" });
    const delivered = await b.c.call("message.deliver", { sessionId: b.id });
    expectFromUser(formatHookContext(delivered.messages));

    // End-of-turn continuation and idle wake .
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

describe("owner.send to another machine", () => {
  it("goes through the relay as the owner", async () => {
    const app = await h.authed("cli");
    const sent: { to: string; from: string; fromName?: string }[] = [];
    h.daemon.testRelay.set({
      resolveRemote: (to) =>
        to === "far" ? ({ id: "x", name: "far", deliveryTier: "live" } as never) : undefined,
      sendRemote: (target, m) => {
        sent.push({
          to: target.name,
          from: m.from,
          ...(m.fromName ? { fromName: m.fromName } : {}),
        });
      },
      stop: () => undefined,
    });
    const r = await app.call("owner.send", { to: "far", text: "hi" });
    expect(r.delivery).toBe("live");
    expect(sent).toEqual([{ to: "far", from: OWNER_SESSION_ID, fromName: "you" }]);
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
});

describe("message.recent", () => {
  it("lists the last messages between sessions, oldest first, as one plain line each", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    const b = await peer("beta");
    await a.c.call("message.send", { sessionId: a.id, to: "beta", ...text("first\nsecond line") });
    await b.c.call("message.send", { sessionId: b.id, to: "alpha", ...text("a\u001b[31mred\tok") });
    // Not between sessions: the owner's message, and the daemon's notice to the new lead.
    await app.call("owner.send", { to: "alpha", text: "from you" });
    await b.c.call("orchestrator.claim", { sessionId: b.id });
    const { messages } = await app.call("message.recent", {});
    expect(messages.map((m) => [m.fromName, m.toName, m.text])).toEqual([
      ["alpha", "beta", "first"],
      ["beta", "alpha", "a [31mred ok"],
    ]);
    expect(messages[0]).toMatchObject({ from: a.id, to: b.id, fromCli: "claude", toCli: "claude" });
    const last = await app.call("message.recent", { limit: 1 });
    expect(last.messages.map((m) => m.text)).toEqual(["a [31mred ok"]);
  });

  it("cuts a long text and uses a handoff's goal", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    await peer("beta");
    await a.c.call("message.send", { sessionId: a.id, to: "beta", ...text("x".repeat(500)) });
    await a.c.call("message.send", {
      sessionId: a.id,
      to: "beta",
      kind: "handoff",
      body: { goal: "ship it", state: "", nextSteps: [], filesTouched: [] },
    });
    const { messages } = await app.call("message.recent", {});
    expect(messages[0]?.text).toHaveLength(200);
    expect(messages[0]?.text.endsWith("…")).toBe(true);
    expect(messages[1]?.text).toBe("ship it");
  });

  it("is for cli connections only", async () => {
    const mcp = await h.authed("mcp");
    const r = await mcp.rpc("message.recent", {});
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
  });
});
