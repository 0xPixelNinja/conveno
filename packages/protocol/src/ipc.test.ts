import { describe, expect, it } from "vitest";
import { newDeviceId, newMessageId, newSessionId } from "./ids.js";
import {
  DELIVER_MAX_CHARS,
  DELIVER_MIN_CHARS,
  EVENT_NAMES,
  EventNotification,
  errorResponseFor,
  IPC_METHOD_NAMES,
  ipcMethods,
  makeEventNotification,
  parseIpcRequest,
} from "./ipc.js";
import { makeRequest, RpcErrorCode, RpcResponse } from "./rpc.js";
import { messageFixture, sessionFixture } from "./test-utils.js";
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
        "session.remove",
        "session.rename",
        "session.setStatus",
        "session.list",
        "session.byHost",
        "session.hostOf",
        "session.setNative",
        "session.bind",
        "session.window",
        "session.setCwd",
        "turn.start",
        "turn.end",
        "turn.wake",
        "wake.host",
        "wake.token",
        "daemon.shutdown",
        "message.deliver",
        "permission.ask",
        "message.send",
        "message.inbox",
        "message.ack",
        "message.requeue",
        "message.recent",
        "owner.send",
        "spawn.request",
        "events.subscribe",
        "relay.status",
        "relay.recheck",
        "devices.list",
        "devices.link",
        "devices.linkStatus",
        "devices.linkAnswer",
        "devices.requests",
        "devices.requestAnswer",
        "devices.keep",
        "devices.webApproval",
        "devices.revoke",
        "devices.rename",
        "devices.accept",
        "devices.reset",
        "needs.set",
        "needs.clear",
        "needs.answer",
        "needs.wait",
        "needs.present",
        "needs.release",
        "message.report",
        "message.status",
        "session.notifyWhenDone",
        "session.note",
        "helper.stop",
        "helper.lastAnswer",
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
    // The start time is optional: older daemons do not send it.
    expect(
      ipcMethods.hello.result.safeParse({ ...result, startedAt: "2026-12-14T08:00:00.000Z" })
        .success,
    ).toBe(true);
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

  it("heartbeat/unregister/remove require a session id", () => {
    for (const m of ["session.heartbeat", "session.unregister", "session.remove"]) {
      expect(req(m, { sessionId: sid }).ok, m).toBe(true);
      expect(req(m, {}).ok, m).toBe(false);
      expect(req(m, { sessionId: "nope" }).ok, m).toBe(false);
    }
  });

  it("rename validates the name", () => {
    expect(req("session.rename", { sessionId: sid, name: "planner" }).ok).toBe(true);
    expect(req("session.rename", { sessionId: sid, name: "Bad Name" }).ok).toBe(false);
    // Reserved names pass the schema; the daemon refuses them with a plain message.
    expect(req("session.rename", { sessionId: sid, name: "conveno" }).ok).toBe(true);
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

describe("helper.*", () => {
  it("stop takes a target by id or name, and an optional caller", () => {
    expect(req("helper.stop", { target: "planner" }).ok).toBe(true);
    expect(req("helper.stop", { sessionId: sid, target: sid }).ok).toBe(true);
    expect(req("helper.stop", {}).ok).toBe(false);
    expect(req("helper.stop", { target: "Bad Name" }).ok).toBe(false);
    const r = ipcMethods["helper.stop"].result;
    expect(r.safeParse({ target: { id: sid, name: "planner" }, stopped: false }).success).toBe(
      true,
    );
  });

  it("lastAnswer may have no answer yet", () => {
    expect(req("helper.lastAnswer", { sessionId: sid }).ok).toBe(true);
    const r = ipcMethods["helper.lastAnswer"].result;
    expect(r.safeParse({}).success).toBe(true);
    const at = "2026-11-27T09:30:00.000Z";
    expect(r.safeParse({ answer: { text: "done", outcome: "completed", at } }).success).toBe(true);
  });
});

describe("message.*", () => {
  it("send: text with defaults", () => {
    const p = okParams("message.send", {
      sessionId: sid,
      to: "planner",
      kind: "text",
      body: { text: "hi" },
    });
    expect(p.urgent).toBe(false);
  });

  it("send: every kind", () => {
    const bodies: [string, unknown][] = [
      ["text", { text: "t" }],
      ["handoff", { goal: "g", state: "s", nextSteps: [], filesTouched: [] }],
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

  it("send result names a local session, a session on another computer, or the owner", () => {
    const schema = ipcMethods["message.send"].result;
    const ok = (name: string) =>
      schema.safeParse({
        message: messageFixture(),
        delivery: "inbox",
        deliveredTo: { id: newSessionId(), name },
      }).success;
    expect(ok("api")).toBe(true);
    expect(ok("desktop:api")).toBe(true);
    expect(ok("you")).toBe(true);
    expect(ok("desktop:")).toBe(false);
    expect(ok("a:b:c")).toBe(false);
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
        superseded: false,
      }).success,
    ).toBe(true);
  });

  it("sessions carry an unread count", () => {
    const r = ipcMethods["session.byHost"].result;
    expect(
      r.safeParse({
        session: sessionFixture({
          unreadCount: 3,
        }),
      }).success,
    ).toBe(true);
    expect(r.safeParse({ session: sessionFixture({ unreadCount: -1 }) }).success).toBe(false);
  });

  it("permission.ask: result accepts worker_offline and rejects unknown answers", () => {
    const r = ipcMethods["permission.ask"].result;
    expect(r.safeParse({ answer: "worker_offline" }).success).toBe(true);
    expect(r.safeParse({ answer: "unanswered" }).success).toBe(true);
    expect(r.safeParse({ answer: "gone" }).success).toBe(false);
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

describe("spawn.request", () => {
  it("defaults window to false", () => {
    expect(okParams("spawn.request", { sessionId: sid, cli: "codex", prompt: "do x" }).window).toBe(
      false,
    );
  });

  it("accepts window with cwd and name; rejects bad input", () => {
    expect(
      req("spawn.request", {
        sessionId: sid,
        cli: "claude",
        prompt: "p",
        window: true,
        cwd: "/r",
        name: "w-1",
      }).ok,
    ).toBe(true);
    expect(req("spawn.request", { sessionId: sid, cli: "claude", prompt: "" }).ok).toBe(false);
    expect(
      req("spawn.request", { sessionId: sid, cli: "claude", prompt: "p", window: "yes" }).ok,
    ).toBe(false);
    expect(req("spawn.request", { sessionId: sid, cli: "nano", prompt: "p" }).ok).toBe(false);
  });
});

describe("message.recent", () => {
  it("takes a limit up to 200, default 50", () => {
    expect(okParams("message.recent", {})).toEqual({ limit: 50 });
    expect(okParams("message.recent", { limit: 200 })).toEqual({ limit: 200 });
    expect(req("message.recent", { limit: 0 }).ok).toBe(false);
    expect(req("message.recent", { limit: 201 }).ok).toBe(false);
  });
});

describe("the owner", () => {
  it("owner.send takes a recipient and text, and defaults urgent to false", () => {
    expect(okParams("owner.send", { to: "worker", text: "hi" })).toEqual({
      to: "worker",
      text: "hi",
      urgent: false,
      wake: true,
    });
    expect(req("owner.send", { to: "you", text: "hi", replyTo: newMessageId() }).ok).toBe(true);
    expect(req("owner.send", { to: "worker" }).ok).toBe(false);
    expect(req("owner.send", { to: "Not A Name", text: "hi" }).ok).toBe(false);
  });

  it("message.send accepts `you` as the recipient", () => {
    expect(
      req("message.send", { sessionId: sid, to: "you", kind: "text", body: { text: "x" } }).ok,
    ).toBe(true);
  });
});

describe("events", () => {
  it("subscribe accepts known topics only", () => {
    expect(req("events.subscribe", { sessionId: sid }).ok).toBe(true);
    expect(
      req("events.subscribe", { sessionId: sid, topics: ["message.received", "session.updated"] })
        .ok,
    ).toBe(true);
    expect(req("events.subscribe", { sessionId: sid, topics: ["nope"] }).ok).toBe(false);
    expect(req("events.subscribe", { sessionId: sid, topics: [] }).ok).toBe(false);
  });

  it("subscribe may leave out the session (the daemon allows it for cli connections only)", () => {
    expect(req("events.subscribe", {}).ok).toBe(true);
    expect(req("events.subscribe", { topics: ["session.updated"] }).ok).toBe(true);
    expect(req("events.subscribe", { sessionId: "nope" }).ok).toBe(false);
  });

  it("validates every notification type", () => {
    const payloads = [
      { event: "message.received", data: { message: messageFixture() } },
      { event: "session.updated", data: { session: sessionFixture(), change: "registered" } },
      { event: "needs.answered", data: { sessionId: sid, id: "n1", answer: { optionId: "a" } } },
      {
        event: "message.state",
        data: { id: newMessageId(), from: sid, to: sid, state: "held", detail: "queued" },
      },
      {
        event: "devices.request",
        data: {
          request: {
            requestId: "r1",
            deviceId: newDeviceId(),
            name: "Dev-PC",
            platform: "windows",
            since: "2026-12-12T10:00:00.000Z",
            state: "new",
          },
        },
      },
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
        params: { event: "session.updated", data: { message: messageFixture() } },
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

describe("wake methods", () => {
  const sessionId = newSessionId();
  const messageId = newMessageId();
  it("validates message.requeue ids", () => {
    const ok = parseIpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "message.requeue",
      params: { sessionId, ids: [messageId] },
    });
    expect(ok.ok).toBe(true);
    const empty = parseIpcRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "message.requeue",
      params: { sessionId, ids: [] },
    });
    expect(empty.ok).toBe(false);
  });

  it("takes the CLI's own id on session.setNative and session.byHost", () => {
    const set = parseIpcRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "session.setNative",
      params: { sessionId, nativeId: "019a-thread" },
    });
    expect(set.ok).toBe(true);
    const tooLong = parseIpcRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "session.setNative",
      params: { sessionId, nativeId: "x".repeat(257) },
    });
    expect(tooLong.ok).toBe(false);
    const by = parseIpcRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "session.byHost",
      params: { pid: 7, nativeId: "019a-thread" },
    });
    expect(by.ok && by.request.params).toEqual({ pid: 7, nativeId: "019a-thread" });
    const offline = parseIpcRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "session.byHost",
      params: { pid: 7, includeOffline: true },
    });
    expect(offline.ok && offline.request.params).toEqual({ pid: 7, includeOffline: true });
  });

  it("session.bind takes a session or a host pid, a turn start flag and a listener id on turn.wake", () => {
    const bind = (params: Record<string, unknown>) =>
      parseIpcRequest({ jsonrpc: "2.0", id: 1, method: "session.bind", params });
    const mcp = bind({ cli: "codex", nativeId: "thread-1", sessionId, pid: 9, turnStart: true });
    expect(mcp.ok && mcp.request.params).toMatchObject({ sessionId, turnStart: true, pid: 9 });
    const hook = bind({ cli: "grok", nativeId: "s-1", hostPid: 7, cwd: "/w" });
    expect(hook.ok && (hook.request.params as { turnStart: boolean }).turnStart).toBe(false);
    expect(bind({ cli: "grok", nativeId: "s-1" }).ok).toBe(false);
    expect(bind({ cli: "grok", nativeId: "", hostPid: 7 }).ok).toBe(false);
    expect(bind({ cli: "grok", nativeId: "x".repeat(257), hostPid: 7 }).ok).toBe(false);
    expect(bind({ cli: "nope", nativeId: "s", hostPid: 7 }).ok).toBe(false);
    const wake = parseIpcRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "turn.wake",
      params: { sessionId, listenerId: "abcdef0123", nativeId: "conv-1" },
    });
    expect(wake.ok && (wake.request.params as { nativeId?: string }).nativeId).toBe("conv-1");
    const beat = parseIpcRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "session.heartbeat",
      params: { sessionId, pid: 12 },
    });
    expect(beat.ok).toBe(true);
    const unreg = parseIpcRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "session.unregister",
      params: { sessionId, pid: 12 },
    });
    expect(unreg.ok).toBe(true);
  });

  it("takes an optional character budget on deliver, turn.end and turn.wake, within bounds", () => {
    const listenerId = "listener-1";
    for (const [method, base] of [
      ["message.deliver", { sessionId }],
      ["turn.end", { sessionId }],
      ["turn.wake", { sessionId, listenerId }],
    ] as const) {
      const p = (maxChars?: number) =>
        parseIpcRequest({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: maxChars === undefined ? base : { ...base, maxChars },
        });
      expect(p().ok).toBe(true);
      const ok = p(9_000);
      expect(ok.ok && (ok.request.params as { maxChars?: number }).maxChars).toBe(9_000);
      expect(p(DELIVER_MIN_CHARS - 1).ok).toBe(false);
      expect(p(DELIVER_MAX_CHARS + 1).ok).toBe(false);
      expect(p(1.5e3 + 0.5).ok).toBe(false);
    }
  });
});
