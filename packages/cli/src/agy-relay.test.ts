import { connect } from "@conveno/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  conversationKnown,
  MAX_TEXT_CHARS,
  type RunWaker,
  relayText,
  replyNamesRecipient,
  runAgyRelay,
  runSend,
  SEND_TIMEOUT_MS,
  type SendRun,
  sendOutcome,
  sendToConversation,
} from "./agy-relay.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const CONV = "ec33ebf9-0cba-4100-8142-c61503f6c587";
const EXE = "C:\\Users\\me\\AppData\\Local\\agy\\agy.exe";
const agyEnv = { ANTIGRAVITY_CONVERSATION_ID: CONV, ANTIGRAVITY_AGENTAPI_EXE: EXE };
/** agy 1.5.25's reply to `agentapi send-message <id> <text>`. */
const sentTo = (id: string, content = "x") =>
  JSON.stringify({ response: { sendMessage: { recipientId: id, content } } });
const ok = (stdout = "") => ({ result: "sent" as const, stdout });

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});
async function make(over: Parameters<typeof testCtx>[0] = {}): Promise<TestCtx> {
  const c = await testCtx({ env: agyEnv, platform: "win32", ...over });
  ctxs.push(c);
  return c;
}

describe("sendToConversation", () => {
  it("runs agy.exe agentapi send-message with the text as one argument", async () => {
    const run = vi.fn<SendRun>(async () => ok(sentTo(CONV)));
    const text = 'x" & calc & "';
    expect(await sendToConversation({ run, platform: "win32" }, EXE, CONV, text)).toBe(true);
    expect(run).toHaveBeenCalledWith(
      EXE,
      ["agentapi", "send-message", CONV, text],
      SEND_TIMEOUT_MS,
    );
  });
  it("runs no .cmd or .bat shim on Windows, and reports a failed send", async () => {
    const run = vi.fn<SendRun>(async () => ({ result: "failed", stdout: "" }));
    expect(await sendToConversation({ run, platform: "win32" }, "C:/agy.cmd", CONV, "x")).toBe(
      false,
    );
    expect(run).not.toHaveBeenCalled();
    expect(await sendToConversation({ run, platform: "linux" }, "/opt/agy", CONV, "x")).toBe(false);
    const boom = vi.fn<SendRun>(async () => {
      throw new Error("spawn failed");
    });
    expect(await sendToConversation({ run: boom, platform: "linux" }, "/agy", CONV, "x")).toBe(
      false,
    );
  });
  it("counts a send killed at the time limit as sent, so the waker does not requeue and send it twice", async () => {
    const run = vi.fn<SendRun>(async () => ({ result: "unknown", stdout: "" }));
    expect(await sendToConversation({ run, platform: "linux" }, "/agy", CONV, "x")).toBe(true);
  });
  it("reports a send whose reply names another recipient or an error as not sent", async () => {
    const other = vi.fn<SendRun>(async () => ok(sentTo("00000000-0000-4000-8000-000000000000")));
    expect(await sendToConversation({ run: other, platform: "linux" }, "/agy", CONV, "x")).toBe(
      false,
    );
    const error = vi.fn<SendRun>(async () =>
      ok(JSON.stringify({ response: {}, error: "rpc error: code = Unavailable" })),
    );
    expect(await sendToConversation({ run: error, platform: "linux" }, "/agy", CONV, "x")).toBe(
      false,
    );
  });
  it("tells a cut-off send from a sent one", async () => {
    const slow = vi.fn<SendRun>(async () => ({ result: "unknown", stdout: "" }));
    expect(await sendOutcome({ run: slow, platform: "linux" }, "/agy", CONV, "x")).toBe("unknown");
    const sent = vi.fn<SendRun>(async () => ok(sentTo(CONV)));
    expect(await sendOutcome({ run: sent, platform: "linux" }, "/agy", CONV, "x")).toBe("sent");
    const other = vi.fn<SendRun>(async () => ok(sentTo("someone-else")));
    expect(await sendOutcome({ run: other, platform: "linux" }, "/agy", CONV, "x")).toBe("failed");
  });
  it("gives a slow send far longer than the old 15 s", () => {
    expect(SEND_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });
});

describe("runSend", () => {
  const node = process.execPath;
  it("tells a send that exited 0 from one that failed or could not start", async () => {
    expect((await runSend(node, ["-e", "process.exit(0)"], 10_000)).result).toBe("sent");
    expect((await runSend(node, ["-e", "process.exit(3)"], 10_000)).result).toBe("failed");
    expect((await runSend("/no/such/agy-binary", [], 10_000)).result).toBe("failed");
  });
  it("keeps what the run printed", async () => {
    const r = await runSend(node, ["-e", "process.stdout.write('{}'); process.exit(1)"], 10_000);
    expect(r).toEqual({ result: "failed", stdout: "{}" });
  });
  it("reports a run killed at the time limit as unknown, not failed", async () => {
    expect((await runSend(node, ["-e", "setTimeout(() => {}, 30000)"], 300)).result).toBe(
      "unknown",
    );
  });
});

describe("replyNamesRecipient", () => {
  it("accepts agy's reply for this conversation only", () => {
    expect(replyNamesRecipient(sentTo(CONV), CONV)).toBe(true);
    // agy 1.5.25 echoes any id, even one no conversation has.
    expect(replyNamesRecipient(sentTo("not-a-uuid"), CONV)).toBe(false);
    expect(replyNamesRecipient(JSON.stringify({ response: {} }), CONV)).toBe(false);
    expect(replyNamesRecipient(JSON.stringify({ error: "boom" }), CONV)).toBe(false);
  });
  it("takes a reply that is not JSON at its exit code", () => {
    expect(replyNamesRecipient("", CONV)).toBe(true);
    expect(replyNamesRecipient("sent", CONV)).toBe(true);
  });
});

describe("conversationKnown", () => {
  const notFound = JSON.stringify({
    response: {},
    error: `rpc error: code = NotFound desc = not_found: trajectory not found: ${CONV}: not found`,
  });
  it("asks agentapi get-conversation-metadata", async () => {
    const run = vi.fn<SendRun>(async () => ok("{}"));
    expect(await conversationKnown({ run, platform: "linux" }, "/agy", CONV)).toBe(true);
    expect(run.mock.calls[0]?.[1]).toEqual(["agentapi", "get-conversation-metadata", CONV]);
  });
  it("is false only when agy says the conversation is not found", async () => {
    const gone = vi.fn<SendRun>(async () => ({ result: "failed", stdout: notFound }));
    expect(await conversationKnown({ run: gone, platform: "linux" }, "/agy", CONV)).toBe(false);
    const other = vi.fn<SendRun>(async () => ({ result: "failed", stdout: "" }));
    expect(
      await conversationKnown({ run: other, platform: "linux" }, "/agy", CONV),
    ).toBeUndefined();
    const slow = vi.fn<SendRun>(async () => ({ result: "unknown", stdout: "" }));
    expect(await conversationKnown({ run: slow, platform: "linux" }, "/agy", CONV)).toBeUndefined();
  });
});

describe("relayText", () => {
  it("keeps a text that fits one argument, and points to the inbox otherwise", () => {
    expect(relayText("hi", 1)).toBe("hi");
    const long = relayText("x".repeat(MAX_TEXT_CHARS + 1), 3);
    expect(long).toContain("3 messages");
    expect(long).toContain("inbox tool");
  });
});

describe("runAgyRelay", () => {
  it("exits at once outside an Antigravity agent's command", async () => {
    for (const env of [
      {},
      { ANTIGRAVITY_CONVERSATION_ID: CONV },
      { ANTIGRAVITY_AGENTAPI_EXE: EXE },
      { ...agyEnv, ANTIGRAVITY_CONVERSATION_ID: "--x" },
    ]) {
      const c = await make({ env, connect: (async () => expect.unreachable()) as never });
      expect(await runAgyRelay(c, [])).toBe(0);
      expect(c.outText()).toContain("[conveno] agy-relay ended: it only runs inside");
    }
  });

  it("does nothing in an ACP worker", async () => {
    const c = await make({
      env: { ...agyEnv, CONVENO_ACP_WORKER: "1" },
      connect: (async () => expect.unreachable()) as never,
    });
    expect(await runAgyRelay(c, [])).toBe(0);
    expect(c.outText()).toBe("");
  });

  it("refuses an agy that is not an .exe on Windows", async () => {
    const c = await make({ env: { ...agyEnv, ANTIGRAVITY_AGENTAPI_EXE: "C:/agy/agy.cmd" } });
    expect(await runAgyRelay(c, [])).toBe(0);
    expect(c.outText()).toContain("not an .exe");
  });

  it("exits in a one-shot agy -p run, where nothing can wake it", async () => {
    const c = await make({
      ancestry: async () => ({
        entries: [
          { pid: 10, command: "powershell -NoProfile" },
          { pid: 11, command: `"C:/Program Files/agy/agy.exe" --print "do it"` },
        ],
        pids: [10, 11],
        hostPid: 10,
        complete: true,
      }),
      connect: (async () => expect.unreachable()) as never,
    });
    expect(await runAgyRelay(c, [])).toBe(0);
    expect(c.outText()).toContain("one-shot");
  });

  it("wakes its conversation through agentapi when a message arrives for the session that holds its id", async () => {
    const exec = vi.fn<SendRun>(async () => ok(sentTo(CONV)));
    const c = await make();
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    const stop = new AbortController();
    try {
      const reg = (cli: string, cwd: string) =>
        client["session.register"]({ cli, cwd, pid: process.pid } as never);
      const me = await reg("antigravity", "/work/agy");
      // Another Antigravity session, not holding the id: the relay must not pick it.
      await reg("antigravity", "/work/other");
      const peer = await reg("claude", "/work/peer");
      const relay = runAgyRelay(c, [], { signal: stop.signal, pollMs: 10, run: exec });
      // The hook records the conversation id after the relay started looking.
      await new Promise((r) => setTimeout(r, 30));
      await client["session.setNative"]({ sessionId: me.session.id, nativeId: CONV });
      await client["turn.end"]({ sessionId: me.session.id, allowContinue: false });
      await vi.waitFor(async () => {
        const { sessions } = await client["session.list"]({ cli: "antigravity" });
        expect(sessions.find((s) => s.id === me.session.id)?.deliveryTier).toBe("live");
      });
      await client["message.send"]({
        sessionId: peer.session.id,
        to: me.session.name,
        kind: "text",
        body: { text: "rename the migration" },
      } as never);
      const isSend = (call: Parameters<SendRun>) => call[1][1] === "send-message";
      await vi.waitFor(() => expect(exec.mock.calls.some(isSend)).toBe(true), { timeout: 5_000 });
      const send = exec.mock.calls.find(isSend);
      const [file, args] = send as unknown as [string, string[]];
      expect(file).toBe(EXE);
      expect(args.slice(0, 3)).toEqual(["agentapi", "send-message", CONV]);
      expect(args[3]).toContain("rename the migration");
      expect(args).toHaveLength(4);
      stop.abort();
      expect(await relay).toBe(0);
      expect(c.outText()).toBe("");
    } finally {
      stop.abort();
      await client.close();
      await d.stop();
    }
  });

  it("reports a send cut off at the time limit as unknown, so it is never sent twice", async () => {
    const exec = vi.fn<SendRun>(async (_file, args) =>
      args[1] === "send-message" ? { result: "unknown", stdout: "" } : ok("{}"),
    );
    const c = await make();
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    const stop = new AbortController();
    try {
      const reg = (cli: string, cwd: string) =>
        client["session.register"]({ cli, cwd, pid: process.pid } as never);
      const me = await reg("antigravity", "/work/agy");
      const peer = await reg("claude", "/work/peer");
      await client["session.setNative"]({ sessionId: me.session.id, nativeId: CONV });
      await client["turn.end"]({ sessionId: me.session.id, allowContinue: false });
      const relay = runAgyRelay(c, [], { signal: stop.signal, pollMs: 10, run: exec });
      await vi.waitFor(async () => {
        const { sessions } = await client["session.list"]({ cli: "antigravity" });
        expect(sessions.find((s) => s.id === me.session.id)?.deliveryTier).toBe("live");
      });
      const sent = (await client["message.send"]({
        sessionId: peer.session.id,
        to: me.session.name,
        kind: "text",
        body: { text: "slow one" },
      } as never)) as { message: { id: string } };
      const id = sent.message.id;
      await vi.waitFor(
        async () => {
          const { statuses } = await client["message.status"]({
            sessionId: peer.session.id,
            ids: [id],
          });
          expect(statuses[0]?.state).toBe("unknown");
        },
        { timeout: 5_000 },
      );
      stop.abort();
      expect(await relay).toBe(0);
    } finally {
      stop.abort();
      await client.close();
      await d.stop();
    }
  });

  it("ends without a send when agy does not know its conversation", async () => {
    const run = vi.fn<SendRun>(async () => ({
      result: "failed",
      stdout: '{"response":{},"error":"rpc error: code = NotFound desc = not_found"}',
    }));
    const c = await make({ connect: (async () => expect.unreachable()) as never });
    expect(await runAgyRelay(c, [], { run })).toBe(0);
    expect(c.outText()).toContain("Antigravity does not know this conversation");
    expect(run.mock.calls.every((call) => call[1][1] === "get-conversation-metadata")).toBe(true);
  });

  it("waits quietly while the daemon is down, then says so when another relay takes over", async () => {
    const c = await make();
    let tries = 0;
    const client = {
      "session.list": async () => ({
        sessions: [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }],
      }),
      close: async () => undefined,
    };
    c.connect = (async () => {
      if (++tries < 3) throw new Error("no daemon");
      return client;
    }) as never;
    const runWaker: RunWaker = async () => "superseded";
    expect(await runAgyRelay(c, [], { runWaker, retryMs: 1 })).toBe(0);
    expect(tries).toBe(3);
    expect(c.outText()).toBe(
      "[conveno] agy-relay ended: another relay for this conversation took over. Do not start it again.\n",
    );
  });

  it("reads agy's log for its conversation while it runs, and stops reading when it ends", async () => {
    const mk = async (appData: string | undefined) => {
      const c = await make({
        env: { ...agyEnv, ...(appData ? { ANTIGRAVITY_APP_DATA_DIR: appData } : {}) },
      });
      c.connect = (async () => ({
        "session.list": async () => ({
          sessions: [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }],
        }),
        close: async () => undefined,
      })) as never;
      return c;
    };
    let stopped = false;
    const seen: Record<string, unknown>[] = [];
    const watch = (async (o: { signal: AbortSignal } & Record<string, unknown>) => {
      seen.push(o);
      await new Promise<void>((r) => o.signal.addEventListener("abort", () => r(), { once: true }));
      stopped = true;
    }) as never;
    const runWaker: RunWaker = async () => {
      await new Promise((r) => setTimeout(r, 20));
      expect(stopped).toBe(false);
      return "superseded";
    };
    const run = vi.fn<SendRun>(async () => ok("{}"));
    const c = await mk("/home/me/.gemini/antigravity-cli");
    expect(await runAgyRelay(c, [], { runWaker, watch, run })).toBe(0);
    expect(stopped).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      sessionId: "01JABCDEFGHJKMNPQRSTVWXYZ0",
      conversationId: CONV,
      appDataDir: "/home/me/.gemini/antigravity-cli",
    });
    // Without agy's data folder in the environment there is nothing to read.
    seen.length = 0;
    const bare = await mk(undefined);
    expect(await runAgyRelay(bare, [], { runWaker: async () => "superseded", watch, run })).toBe(0);
    expect(seen).toHaveLength(0);
  });

  it("serves its own conversation: the daemon supersedes it once the session moves on", async () => {
    const c = await make();
    c.connect = (async () => ({
      "session.list": async () => ({
        sessions: [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }],
      }),
      close: async () => undefined,
    })) as never;
    let seen: string | undefined;
    const runWaker: RunWaker = async (o) => {
      seen = o.nativeId;
      return "superseded";
    };
    expect(await runAgyRelay(c, [], { runWaker })).toBe(0);
    expect(seen).toBe(CONV);
    expect(c.outText()).toContain("another relay for this conversation took over");
  });

  it("gives up with one line when no session ever holds its conversation", async () => {
    const c = await make();
    c.connect = (async () => ({
      "session.list": async () => ({ sessions: [] }),
      close: async () => undefined,
    })) as never;
    expect(await runAgyRelay(c, [], { pollMs: 1, findMs: 20 })).toBe(0);
    expect(c.outText()).toContain("no Conveno session belongs to this conversation");
  });
});
