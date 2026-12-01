import { describe, expect, it } from "vitest";
import { newMessageId, newSessionId, newTicketId } from "./ids.js";
import {
  EVENT_NAMES,
  EventNotification,
  errorResponseFor,
  IPC_METHOD_NAMES,
  ipcMethods,
  makeEventNotification,
  parseIpcRequest,
} from "./ipc.js";
import { makeRequest, RpcErrorCode, RpcResponse } from "./rpc.js";
import { messageFixture, NOW, sessionFixture } from "./test-utils.js";
import { PROTOCOL_VERSION } from "./version.js";

const sid = newSessionId();
const req = (method: string, params?: Record<string, unknown>, id: string | number = 1) =>
  parseIpcRequest(makeRequest(id, method, params));

function okParams(method: string, params?: Record<string, unknown>) {
  const r = req(method, params);
  if (!r.ok) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.request.params as Record<string, unknown>;
}

describe("method table", () => {
  it("defines every method the spec requires", () => {
    expect([...IPC_METHOD_NAMES].sort()).toEqual(
      [
        "hello",
        "auth",
        "session.register",
        "session.heartbeat",
        "session.unregister",
        "session.rename",
        "session.setStatus",
        "session.list",
        "session.byHost",
        "session.hostOf",
        "session.setCliInfo",
        "session.setPeekable",
        "session.peek",
        "session.forget",
        "session.setAuto",
        "turn.start",
        "turn.end",
        "turn.wake",
        "daemon.shutdown",
        "message.deliver",
        "orchestrator.claim",
        "orchestrator.clear",
        "message.send",
        "message.inbox",
        "message.ack",
        "owner.inbox",
        "owner.ack",
        "owner.send",
        "message.history",
        "ticket.create",
        "ticket.answer",
        "ticket.list",
        "ticket.cancel",
        "permission.relay",
        "permission.request",
        "spawn.request",
        "peek.request",
        "events.subscribe",
        "relay.status",
        "devices.list",
        "devices.pair",
        "devices.pairStatus",
        "devices.pairConfirm",
        "devices.revoke",
        "devices.rename",
        "devices.accept",
        "devices.reset",
      ].sort(),
    );
  });

  it("PROTOCOL_VERSION is conveno/1", () => {
    expect(PROTOCOL_VERSION).toBe("conveno/1");
  });
});

describe("parseIpcRequest: envelope", () => {
  it("rejects non-objects and wrong jsonrpc versions as InvalidRequest", () => {
    for (const bad of [null, 5, "x", [], { jsonrpc: "1.0", id: 1, method: "hello" }]) {
      const r = parseIpcRequest(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe(RpcErrorCode.InvalidRequest);
    }
  });

  it("rejects a request without an id (client notifications are not supported)", () => {
    const r = parseIpcRequest({ jsonrpc: "2.0", method: "session.list" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.id).toBeNull();
  });

  it("echoes a valid id on a malformed request so the reply can be correlated", () => {
    const r = parseIpcRequest({ jsonrpc: "2.0", id: 9, method: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.id).toBe(9);
  });

  it("returns MethodNotFound for unknown methods, including prototype names", () => {
    for (const m of ["nope", "toString", "__proto__", "constructor"]) {
      const r = req(m);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe(RpcErrorCode.MethodNotFound);
    }
  });

  it("returns InvalidParams with issues, and the id, for bad params", () => {
    const r = req("session.rename", { sessionId: sid, name: "BAD NAME" }, "r1");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.id).toBe("r1");
      expect(r.error.code).toBe(RpcErrorCode.InvalidParams);
      expect(Array.isArray(r.error.data)).toBe(true);
      expect(RpcResponse.safeParse(errorResponseFor(r)).success).toBe(true);
    }
  });

  it("treats missing params as an empty object", () => {
    const p = okParams("session.list");
    expect(p).toEqual({ includeOffline: false });
  });
});

const HEX = "ab".repeat(32);

describe("hello and auth", () => {
  it("accepts a handshake with a nonce and validates its result", () => {
    const p = okParams("hello", { protocolVersion: PROTOCOL_VERSION, client: "mcp", nonce: HEX });
    expect(p.client).toBe("mcp");
    const result = {
      protocolVersion: PROTOCOL_VERSION,
      daemonVersion: "0.1.0",
      proof: HEX,
      challenge: HEX,
    };
    expect(ipcMethods.hello.result.safeParse(result).success).toBe(true);
    expect(
      ipcMethods.hello.result.safeParse({ ...result, protocolVersion: "conveno/2" }).success,
    ).toBe(false);
    expect(ipcMethods.hello.result.safeParse({ ...result, proof: undefined }).success).toBe(false);
  });

  it("requires a well formed nonce and a known client kind", () => {
    const base = { protocolVersion: PROTOCOL_VERSION, client: "mcp" };
    expect(req("hello", base).ok).toBe(false);
    expect(req("hello", { ...base, nonce: "short" }).ok).toBe(false);
    expect(req("hello", { ...base, nonce: HEX.toUpperCase() }).ok).toBe(false);
    expect(req("hello", { ...base, client: "browser", nonce: HEX }).ok).toBe(false);
  });

  it("does not take a token in hello", () => {
    const r = req("hello", {
      protocolVersion: PROTOCOL_VERSION,
      client: "mcp",
      nonce: HEX,
      authToken: "t",
    });
    expect(r.ok && "authToken" in r.request.params).toBe(false);
  });

  it("auth takes a hex proof", () => {
    expect(okParams("auth", { proof: HEX }).proof).toBe(HEX);
    expect(req("auth", { proof: "nope" }).ok).toBe(false);
    expect(req("auth", {}).ok).toBe(false);
  });
});

describe("session.*", () => {
  it("register: requires cli and cwd; name optional", () => {
    expect(req("session.register", { cli: "codex", cwd: "/r" }).ok).toBe(true);
    expect(
      req("session.register", {
        cli: "codex",
        cwd: "/r",
        name: "codex-1",
        pid: 1,
        hostPid: 2,
        hostPids: [2, 3],
        repo: { root: "/r" },
      }).ok,
    ).toBe(true);
    expect(req("session.register", { cwd: "/r" }).ok).toBe(false);
    expect(req("session.register", { cli: "emacs", cwd: "/r" }).ok).toBe(false);
    expect(req("session.register", { cli: "codex", cwd: "/r", name: "Bad Name" }).ok).toBe(false);
  });

  it("heartbeat/unregister/claim require a session id", () => {
    for (const m of ["session.heartbeat", "session.unregister", "orchestrator.claim"]) {
      expect(req(m, { sessionId: sid }).ok, m).toBe(true);
      expect(req(m, {}).ok, m).toBe(false);
      expect(req(m, { sessionId: "nope" }).ok, m).toBe(false);
    }
  });

  it("rename validates the name", () => {
    expect(req("session.rename", { sessionId: sid, name: "planner" }).ok).toBe(true);
    expect(req("session.rename", { sessionId: sid, name: "Bad Name" }).ok).toBe(false);
    // Reserved names pass the schema; the daemon refuses them with a plain message.
    expect(req("session.rename", { sessionId: sid, name: "orchestrator" }).ok).toBe(true);
  });

  it("setStatus needs status and/or statusText (null clears)", () => {
    expect(req("session.setStatus", { sessionId: sid, status: "busy" }).ok).toBe(true);
    expect(req("session.setStatus", { sessionId: sid, statusText: "working" }).ok).toBe(true);
    expect(req("session.setStatus", { sessionId: sid, statusText: null }).ok).toBe(true);
    expect(req("session.setStatus", { sessionId: sid }).ok).toBe(false);
    expect(req("session.setStatus", { sessionId: sid, statusText: "x".repeat(201) }).ok).toBe(
      false,
    );
    expect(req("session.setStatus", { sessionId: sid, status: "asleep" }).ok).toBe(false);
  });

  it("list accepts filters and defaults includeOffline to false", () => {
    expect(okParams("session.list", { repo: "/r", cli: "claude" })).toEqual({
      repo: "/r",
      cli: "claude",
      includeOffline: false,
    });
    expect(okParams("session.list", { includeOffline: true }).includeOffline).toBe(true);
    expect(req("session.list", { cli: "vim" }).ok).toBe(false);
    expect(
      ipcMethods["session.list"].result.safeParse({ sessions: [sessionFixture()] }).success,
    ).toBe(true);
  });
});

describe("message.*", () => {
  it("send: text with defaults", () => {
    const p = okParams("message.send", {
      sessionId: sid,
      to: "orchestrator",
      kind: "text",
      body: { text: "hi" },
    });
    expect(p.urgent).toBe(false);
  });

  it("send: every kind", () => {
    const ticketId = newTicketId();
    const bodies: [string, unknown][] = [
      ["text", { text: "t" }],
      ["handoff", { goal: "g", state: "s", nextSteps: [], filesTouched: [] }],
      ["question", { ticketId, question: "q" }],
      ["answer", { ticketId, response: "r" }],
      ["system", { event: "e" }],
    ];
    for (const [kind, body] of bodies) {
      expect(
        req("message.send", {
          sessionId: sid,
          to: "peer-1",
          kind,
          body,
          urgent: true,
          replyTo: newMessageId(),
        }).ok,
        kind,
      ).toBe(true);
    }
  });

  it("send: rejects mismatched body, bad recipient, missing sender", () => {
    expect(
      req("message.send", { sessionId: sid, to: "x", kind: "handoff", body: { text: "t" } }).ok,
    ).toBe(false);
    expect(
      req("message.send", { sessionId: sid, to: "BAD", kind: "text", body: { text: "t" } }).ok,
    ).toBe(false);
    expect(req("message.send", { to: "x", kind: "text", body: { text: "t" } }).ok).toBe(false);
    expect(
      req("message.send", {
        sessionId: sid,
        to: "x",
        kind: "text",
        body: { text: "t" },
        urgent: "yes",
      }).ok,
    ).toBe(false);
  });

  it("send result carries the stored message and the delivery tier", () => {
    const schema = ipcMethods["message.send"].result;
    const deliveredTo = { id: newSessionId(), name: "codex@api-1" };
    expect(
      schema.safeParse({ message: messageFixture(), delivery: "inbox", deliveredTo }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ message: messageFixture(), delivery: "pigeon", deliveredTo }).success,
    ).toBe(false);
    expect(schema.safeParse({ message: messageFixture(), delivery: "inbox" }).success).toBe(false);
  });

  it("register: hostPid is one positive int, hostPids a chain of 1 to 8", () => {
    const reg = (over: Record<string, unknown>) =>
      req("session.register", { cli: "codex", cwd: "/r", ...over });
    expect(reg({ hostPid: 42, hostPids: [400, 42] }).ok).toBe(true);
    expect(reg({ hostPids: [1, 2, 3, 4, 5, 6, 7, 8] }).ok).toBe(true);
    expect(reg({ hostPid: 0 }).ok).toBe(false);
    expect(reg({ hostPid: 1.5 }).ok).toBe(false);
    expect(reg({ hostPids: [] }).ok).toBe(false);
    expect(reg({ hostPids: [1, 2, 3, 4, 5, 6, 7, 8, 9] }).ok).toBe(false);
    expect(reg({ hostPids: [0] }).ok).toBe(false);
    expect(reg({ hostPids: 42 }).ok).toBe(false);
  });

  it("byHost: needs one positive int pid; result allows null", () => {
    expect(req("session.byHost", { pid: 42 }).ok).toBe(true);
    expect(req("session.byHost", { pid: 0 }).ok).toBe(false);
    expect(req("session.byHost", { pid: 1.5 }).ok).toBe(false);
    expect(req("session.byHost", { pids: [42] }).ok).toBe(false);
    expect(req("session.byHost", {}).ok).toBe(false);
    const r = ipcMethods["session.byHost"].result;
    expect(r.safeParse({ session: null }).success).toBe(true);
    expect(
      r.safeParse({ session: sessionFixture({ hostPid: 42, hostPids: [400, 42] }) }).success,
    ).toBe(true);
    expect(r.safeParse({ session: sessionFixture({ hostPids: [] }) }).success).toBe(false);
    expect(r.safeParse({}).success).toBe(false);
  });

  it("hostOf: a CLI kind and a positive parent pid; launcher paths are bounded", () => {
    expect(req("session.hostOf", { cli: "claude", ppid: 42 }).ok).toBe(true);
    expect(
      req("session.hostOf", { cli: "claude", ppid: 42, launcherPaths: ["/a/bin.js"] }).ok,
    ).toBe(true);
    expect(req("session.hostOf", { cli: "claude", ppid: 0 }).ok).toBe(false);
    expect(req("session.hostOf", { cli: "nope", ppid: 42 }).ok).toBe(false);
    expect(req("session.hostOf", { ppid: 42 }).ok).toBe(false);
    expect(
      req("session.hostOf", { cli: "claude", ppid: 42, launcherPaths: Array(5).fill("x") }).ok,
    ).toBe(false);
    const r = ipcMethods["session.hostOf"].result;
    expect(r.safeParse({ online: false, complete: true }).success).toBe(true);
    expect(r.safeParse({ online: true, complete: true, hostPid: 7 }).success).toBe(true);
    expect(r.safeParse({ online: true, complete: true, hostPid: 0 }).success).toBe(false);
    expect(r.safeParse({ online: true }).success).toBe(false);
  });

  it("setAuto: takes a session id or name and a boolean", () => {
    expect(req("session.setAuto", { session: sid, auto: true }).ok).toBe(true);
    expect(req("session.setAuto", { session: "api-worker", auto: false }).ok).toBe(true);
    expect(req("session.setAuto", { session: "api-worker" }).ok).toBe(false);
    expect(req("session.setAuto", { session: "api-worker", resume: true }).ok).toBe(true);
    expect(req("session.setAuto", { session: "api-worker", resume: false }).ok).toBe(false);
    expect(req("session.setAuto", { session: "api-worker", limit: null }).ok).toBe(true);
    expect(req("session.setAuto", { session: "api-worker", limit: 0 }).ok).toBe(false);
    expect(req("session.setAuto", { session: "api-worker", resume: true, sessionId: sid }).ok).toBe(
      true,
    );
    expect(req("session.setAuto", { session: "Not A Name", auto: true }).ok).toBe(false);
  });

  it("turns: end defaults allowContinue, wake needs a listener id", () => {
    expect(okParams("turn.end", { sessionId: sid })).toMatchObject({ allowContinue: true });
    expect(req("turn.start", { sessionId: sid }).ok).toBe(true);
    expect(req("turn.wake", { sessionId: sid, listenerId: "abcdef0123" }).ok).toBe(true);
    expect(req("turn.wake", { sessionId: sid, listenerId: "short" }).ok).toBe(false);
    expect(req("turn.wake", { sessionId: sid, listenerId: "has space in it" }).ok).toBe(false);
    const r = ipcMethods["turn.wake"].result;
    expect(
      r.safeParse({
        messages: [],
        remaining: 0,
        auto: true,
        paused: false,
        orchestrator: null,
        superseded: false,
      }).success,
    ).toBe(true);
  });

  it("register: auto is optional; sessions carry auto state", () => {
    expect(req("session.register", { cli: "claude", cwd: "/r", auto: true }).ok).toBe(true);
    expect(req("session.register", { cli: "claude", cwd: "/r", auto: "yes" }).ok).toBe(false);
    const r = ipcMethods["session.byHost"].result;
    expect(
      r.safeParse({
        session: sessionFixture({
          auto: true,
          autoPausedAt: NOW,
          autoPausedBy: "limit",
          autoLimit: 5,
          unreadCount: 3,
        }),
      }).success,
    ).toBe(true);
    expect(r.safeParse({ session: sessionFixture({ unreadCount: -1 }) }).success).toBe(false);
  });

  it("forget: needs a selector, accepts globs, defaults dryRun to false", () => {
    expect(req("session.forget", {}).ok).toBe(false);
    expect(req("session.forget", { dryRun: true }).ok).toBe(false);
    expect(req("session.forget", { ids: [] }).ok).toBe(false);
    expect(req("session.forget", { names: [] }).ok).toBe(false);
    expect(req("session.forget", { ids: [sid] }).ok).toBe(true);
    expect(req("session.forget", { names: ["conveno-real-*", "claude@repo-1"] }).ok).toBe(true);
    expect(req("session.forget", { olderThanMs: 0 }).ok).toBe(true);
    expect(req("session.forget", { olderThanMs: -1 }).ok).toBe(false);
    expect(req("session.forget", { olderThanMs: 1.5 }).ok).toBe(false);
    expect(req("session.forget", { names: ["Has Space"] }).ok).toBe(false);
    expect(req("session.forget", { names: ["a?"] }).ok).toBe(false);
    expect(req("session.forget", { ids: ["not-an-id"] }).ok).toBe(false);
    expect(okParams("session.forget", { olderThanMs: 1000 }).dryRun).toBe(false);
    const r = ipcMethods["session.forget"].result;
    expect(
      r.safeParse({
        forgotten: [{ id: sid, name: "claude@repo-1" }],
        skippedOnline: [],
      }).success,
    ).toBe(true);
    expect(r.safeParse({ forgotten: [] }).success).toBe(false);
  });

  it("daemon.shutdown: takes no params and answers ok", () => {
    expect(req("daemon.shutdown").ok).toBe(true);
    expect(req("daemon.shutdown", {}).ok).toBe(true);
    const r = ipcMethods["daemon.shutdown"].result;
    expect(r.safeParse({ ok: true }).success).toBe(true);
    expect(r.safeParse({ ok: false }).success).toBe(false);
  });

  it("deliver: defaults and bounds", () => {
    expect(okParams("message.deliver", { sessionId: sid })).toMatchObject({ limit: 20 });
    expect(req("message.deliver", { sessionId: sid, limit: 0 }).ok).toBe(false);
    expect(req("message.deliver", { sessionId: sid, limit: 201 }).ok).toBe(false);
    expect(req("message.deliver", {}).ok).toBe(false);
    const r = ipcMethods["message.deliver"].result;
    expect(r.safeParse({ messages: [messageFixture()], remaining: 0 }).success).toBe(true);
    expect(r.safeParse({ messages: [], remaining: -1 }).success).toBe(false);
  });

  it("inbox: defaults and bounds", () => {
    expect(okParams("message.inbox", { sessionId: sid })).toMatchObject({
      unreadOnly: true,
      limit: 50,
    });
    expect(req("message.inbox", { sessionId: sid, limit: 0 }).ok).toBe(false);
    expect(req("message.inbox", { sessionId: sid, limit: 201 }).ok).toBe(false);
    expect(req("message.inbox", { sessionId: sid, limit: 200, unreadOnly: false }).ok).toBe(true);
  });

  it("ack: 1..100 ids", () => {
    expect(req("message.ack", { sessionId: sid, ids: [newMessageId()] }).ok).toBe(true);
    expect(req("message.ack", { sessionId: sid, ids: [] }).ok).toBe(false);
    expect(
      req("message.ack", { sessionId: sid, ids: Array.from({ length: 101 }, () => newMessageId()) })
        .ok,
    ).toBe(false);
    expect(req("message.ack", { sessionId: sid, ids: ["nope"] }).ok).toBe(false);
  });
});

describe("ticket.*", () => {
  it("create and answer", () => {
    expect(req("ticket.create", { sessionId: sid, question: "ok?", options: ["y", "n"] }).ok).toBe(
      true,
    );
    expect(req("ticket.create", { sessionId: sid, question: "ok?", to: "orchestrator" }).ok).toBe(
      true,
    );
    expect(req("ticket.create", { sessionId: sid, question: "" }).ok).toBe(false);
    expect(
      req("ticket.answer", { sessionId: sid, ticketId: newTicketId(), response: "y" }).ok,
    ).toBe(true);
    // The person at the terminal answers without a session.
    expect(req("ticket.answer", { ticketId: newTicketId(), response: "y" }).ok).toBe(true);
    expect(req("ticket.answer", { sessionId: sid, ticketId: "bad", response: "y" }).ok).toBe(false);
    expect(req("ticket.answer", { sessionId: sid, ticketId: newTicketId(), response: "" }).ok).toBe(
      false,
    );
  });

  it("list and cancel", () => {
    expect(req("ticket.list", {}).ok).toBe(true);
    expect(req("ticket.list", { sessionId: sid, status: "open", limit: 10 }).ok).toBe(true);
    expect(req("ticket.list", { status: "nope" }).ok).toBe(false);
    expect(req("ticket.list", { limit: 0 }).ok).toBe(false);
    expect(req("ticket.cancel", { sessionId: sid, ticketId: newTicketId() }).ok).toBe(true);
    expect(req("ticket.cancel", { sessionId: sid }).ok).toBe(false);
  });

  it("permission relay and request", () => {
    expect(req("permission.relay", {}).ok).toBe(true);
    expect(req("permission.relay", { target: sid, enabled: true }).ok).toBe(true);
    expect(req("permission.relay", { target: "x" }).ok).toBe(false);
    expect(req("permission.request", { sessionId: sid, tool: "Bash", command: "ls" }).ok).toBe(
      true,
    );
    expect(req("permission.request", { sessionId: sid, tool: "" }).ok).toBe(false);
  });
});

describe("spawn.request", () => {
  it("defaults mode to visible", () => {
    expect(okParams("spawn.request", { sessionId: sid, cli: "codex", prompt: "do x" }).mode).toBe(
      "visible",
    );
  });

  it("accepts headless with cwd and name; rejects bad input", () => {
    expect(
      req("spawn.request", {
        sessionId: sid,
        cli: "claude",
        prompt: "p",
        mode: "headless",
        cwd: "/r",
        name: "w-1",
      }).ok,
    ).toBe(true);
    expect(req("spawn.request", { sessionId: sid, cli: "claude", prompt: "" }).ok).toBe(false);
    expect(
      req("spawn.request", { sessionId: sid, cli: "claude", prompt: "p", mode: "background" }).ok,
    ).toBe(false);
    expect(req("spawn.request", { sessionId: sid, cli: "nano", prompt: "p" }).ok).toBe(false);
  });
});

describe("peek.request", () => {
  it("accepts all modes and either id or name as target", () => {
    for (const mode of ["recent", "full", "summary"]) {
      expect(req("peek.request", { sessionId: sid, session: "codex-1", mode }).ok, mode).toBe(true);
    }
    expect(
      req("peek.request", { sessionId: sid, session: newSessionId(), mode: "recent", n: 20 }).ok,
    ).toBe(true);
  });

  it("rejects bad mode, n and target", () => {
    expect(req("peek.request", { sessionId: sid, session: "x", mode: "tail" }).ok).toBe(false);
    expect(req("peek.request", { sessionId: sid, session: "x", mode: "recent", n: 0 }).ok).toBe(
      false,
    );
    expect(req("peek.request", { sessionId: sid, session: "X Y", mode: "recent" }).ok).toBe(false);
  });

  it("result must be flagged redacted", () => {
    const schema = ipcMethods["peek.request"].result;
    const base = {
      session: sid,
      mode: "recent",
      turns: [{ role: "user", text: "hi" }],
      truncated: false,
    };
    expect(schema.safeParse({ ...base, redacted: true }).success).toBe(true);
    expect(schema.safeParse({ ...base, redacted: false }).success).toBe(false);
  });
});

describe("the owner", () => {
  it("owner.inbox takes optional filters with defaults", () => {
    expect(okParams("owner.inbox", {})).toEqual({ unreadOnly: false, limit: 50 });
    expect(req("owner.inbox", { unreadOnly: true, limit: 5 }).ok).toBe(true);
    expect(req("owner.inbox", { limit: 0 }).ok).toBe(false);
  });

  it("owner.ack needs message ids", () => {
    expect(req("owner.ack", { ids: [newMessageId()] }).ok).toBe(true);
    expect(req("owner.ack", { ids: [] }).ok).toBe(false);
  });

  it("owner.send takes a recipient and text, and defaults urgent to false", () => {
    expect(okParams("owner.send", { to: "worker", text: "hi" })).toEqual({
      to: "worker",
      text: "hi",
      urgent: false,
    });
    expect(req("owner.send", { to: "you", text: "hi", replyTo: newMessageId() }).ok).toBe(true);
    expect(req("owner.send", { to: "worker" }).ok).toBe(false);
    expect(req("owner.send", { to: "Not A Name", text: "hi" }).ok).toBe(false);
  });

  it("message.send and ticket.create accept `you` as the recipient", () => {
    expect(
      req("message.send", { sessionId: sid, to: "you", kind: "text", body: { text: "x" } }).ok,
    ).toBe(true);
    expect(req("ticket.create", { sessionId: sid, question: "q?", to: "you" }).ok).toBe(true);
  });
});

describe("events", () => {
  it("subscribe accepts known topics only", () => {
    expect(req("events.subscribe", { sessionId: sid }).ok).toBe(true);
    expect(
      req("events.subscribe", { sessionId: sid, topics: ["message.received", "ticket.created"] })
        .ok,
    ).toBe(true);
    expect(req("events.subscribe", { sessionId: sid, topics: ["nope"] }).ok).toBe(false);
    expect(req("events.subscribe", { sessionId: sid, topics: [] }).ok).toBe(false);
  });

  it("subscribe may leave out the session (the daemon allows it for cli connections only)", () => {
    expect(req("events.subscribe", {}).ok).toBe(true);
    expect(req("events.subscribe", { topics: ["ticket.created"] }).ok).toBe(true);
    expect(req("events.subscribe", { sessionId: "nope" }).ok).toBe(false);
  });

  it("validates every notification type", () => {
    const ticket = {
      id: newTicketId(),
      fromSession: sid,
      toSession: sid,
      question: "q",
      status: "open",
      createdAt: NOW,
    };
    const payloads = [
      { event: "message.received", data: { message: messageFixture() } },
      { event: "ticket.created", data: { ticket } },
      {
        event: "ticket.answered",
        data: {
          ticket: { ...ticket, status: "answered", answer: "a", answeredBy: sid, answeredAt: NOW },
        },
      },
      { event: "session.updated", data: { session: sessionFixture(), change: "registered" } },
      { event: "orchestrator.changed", data: { orchestrator: sid, previous: null } },
    ];
    expect(payloads.map((p) => p.event)).toEqual([...EVENT_NAMES]);
    for (const p of payloads) {
      const n = makeEventNotification(p as never);
      expect(EventNotification.safeParse(n).success, p.event).toBe(true);
      expect(n.method).toBe("event");
    }
  });

  it("rejects an event whose data does not match its name", () => {
    expect(
      EventNotification.safeParse({
        jsonrpc: "2.0",
        method: "event",
        params: { event: "ticket.created", data: { message: messageFixture() } },
      }).success,
    ).toBe(false);
    expect(
      EventNotification.safeParse({
        jsonrpc: "2.0",
        method: "event",
        params: { event: "x", data: {} },
      }).success,
    ).toBe(false);
  });
});

describe("session.peek and its helpers", () => {
  it("defaults the window and accepts an id or a name as the target", () => {
    expect(okParams("session.peek", { sessionId: sid, target: "codex@api-2" })).toMatchObject({
      target: "codex@api-2",
      lastTurns: 10,
      maxChars: 20_000,
    });
    expect(req("session.peek", { sessionId: sid, target: newSessionId() }).ok).toBe(true);
  });

  it("bounds lastTurns and maxChars", () => {
    const ok = (extra: Record<string, unknown>) =>
      req("session.peek", { sessionId: sid, target: "a", ...extra }).ok;
    expect(ok({ lastTurns: 0 })).toBe(false);
    expect(ok({ lastTurns: 51 })).toBe(false);
    expect(ok({ lastTurns: 50 })).toBe(true);
    expect(ok({ maxChars: 100 })).toBe(false);
    expect(ok({ maxChars: 100_001 })).toBe(false);
  });

  it("session.setCliInfo needs a pid and one of the two fields", () => {
    expect(req("session.setCliInfo", { pid: 5 }).ok).toBe(false);
    expect(req("session.setCliInfo", { pid: 5, cliSessionId: "abc" }).ok).toBe(true);
    expect(req("session.setCliInfo", { cliSessionId: "abc" }).ok).toBe(false);
  });

  it("session.setPeekable takes an optional session", () => {
    expect(req("session.setPeekable", { peekable: false }).ok).toBe(true);
    expect(req("session.setPeekable", { peekable: true, session: "claude@repo-1" }).ok).toBe(true);
    expect(req("session.setPeekable", {}).ok).toBe(false);
  });

  it("the peek result marks redaction as always on", () => {
    const shape = ipcMethods["session.peek"].result;
    const base = {
      session: { id: sid, name: "a", cli: "claude" },
      turns: [{ role: "user", text: "hi" }],
      truncated: false,
      redactions: 0,
    };
    expect(shape.safeParse({ ...base, redacted: true }).success).toBe(true);
    expect(shape.safeParse({ ...base, redacted: false }).success).toBe(false);
  });
});
