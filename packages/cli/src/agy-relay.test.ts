import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "@conveno/client";
import type { ConvenoClient, HostedWakeRequest } from "@conveno/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agyAbove,
  agyEnvOf,
  agyRelayHost,
  conversationKnown,
  type Detach,
  type HandOver,
  MAX_TEXT_CHARS,
  type RelayWindow,
  type RunWaker,
  relayText,
  replyNamesRecipient,
  runAgyRelay,
  runSend,
  SEND_TIMEOUT_MS,
  type SendRun,
  type ServeDeps,
  sendOutcome,
  sendToConversation,
  serveRelay,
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

describe("agyAbove and agyEnvOf", () => {
  it("finds the nearest agy above the command, and whether it is a one-shot run", () => {
    const a = (cmds: [number, string][]) => ({
      entries: cmds.map(([pid, command]) => ({ pid, command })),
      pids: cmds.map(([pid]) => pid),
      hostPid: undefined,
      complete: true,
    });
    expect(
      agyAbove(
        a([
          [10, "bash -c x"],
          [11, "/home/me/.local/bin/agy"],
        ]),
      ),
    ).toEqual({
      pid: 11,
      oneShot: false,
    });
    expect(agyAbove(a([[11, `"C:/Program Files/agy/agy.exe" --print "do it"`]]))).toEqual({
      pid: 11,
      oneShot: true,
    });
    expect(agyAbove(a([[10, "node agy-tools.js"]]))).toEqual({ oneShot: false });
    expect(agyAbove(undefined)).toEqual({ oneShot: false });
  });

  it("hands over only agy's own variables", () => {
    expect(
      agyEnvOf({
        ANTIGRAVITY_CSRF_TOKEN: "t",
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
        PATH: "/bin",
        GEMINI_API_KEY: "k",
        antigravity_x: "y",
      }),
    ).toEqual({ ANTIGRAVITY_CSRF_TOKEN: "t", ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1" });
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

  it("does nothing in an ACP helper", async () => {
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
    const handOver = vi.fn<HandOver>(async () => true);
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
    expect(await runAgyRelay(c, [], { handOver })).toBe(0);
    expect(c.outText()).toContain("one-shot");
    expect(handOver).not.toHaveBeenCalled();
  });

  it("hands the window to the daemon and exits at once with no output", async () => {
    const started: HostedWakeRequest[] = [];
    const stops: string[] = [];
    const c = await make({
      env: {
        ...agyEnv,
        ANTIGRAVITY_APP_DATA_DIR: "C:/Users/me/.gemini/antigravity-cli",
        ANTIGRAVITY_CSRF_TOKEN: "secret-token",
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567",
        GEMINI_API_KEY: "not-for-the-daemon",
      },
      ancestry: async () => ({
        entries: [
          { pid: 20, command: "powershell -NoProfile" },
          { pid: 21, command: "C:/Users/me/AppData/Local/agy/agy.exe" },
        ],
        pids: [20, 21],
        hostPid: 20,
        complete: true,
      }),
    });
    const d = await startTestDaemon(c, {
      wakeHosts: {
        antigravity: {
          exeNames: ["agy", "agy.exe"],
          start: (req) => {
            started.push(req);
            let end: () => void = () => undefined;
            const done = new Promise<void>((r) => {
              end = r;
            });
            return {
              stop: () => {
                stops.push(req.nativeId);
                end();
              },
              done,
            };
          },
        },
      },
    });
    const detach = vi.fn<Detach>(async () => undefined);
    try {
      expect(await runAgyRelay(c, [], { detach })).toBe(0);
      expect(c.outText()).toBe("Relay on. End your turn now.\n");
      expect(detach).not.toHaveBeenCalled();
      expect(started).toEqual([
        {
          nativeId: CONV,
          exe: EXE,
          env: {
            ANTIGRAVITY_CONVERSATION_ID: CONV,
            ANTIGRAVITY_AGENTAPI_EXE: EXE,
            ANTIGRAVITY_APP_DATA_DIR: "C:/Users/me/.gemini/antigravity-cli",
            ANTIGRAVITY_CSRF_TOKEN: "secret-token",
            ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567",
          },
          hostPid: 21,
        },
      ]);
      // The same window again (after /clear, say) replaces its relay: one per window.
      expect(await runAgyRelay(c, [], { detach })).toBe(0);
      expect(started).toHaveLength(2);
      expect(stops).toEqual([CONV]);
      // Harmless: it exits 0 and says the relay was already on.
      expect(c.outText()).toBe(
        "Relay on. End your turn now.\nRelay is already on. End your turn now.\n",
      );
    } finally {
      await d.stop();
    }
    // The daemon stops what it runs when it stops, and logs nothing of the token.
    expect(stops).toEqual([CONV, CONV]);
    const { readFile } = await import("node:fs/promises");
    const { dataPaths } = await import("@conveno/core");
    const log = await readFile(dataPaths("win32", c.dataDir).daemonLog, "utf8").catch(() => "");
    expect(log).not.toContain("secret-token");
    expect(log).not.toContain("4567");
  });

  it("starts a relay of its own outside agy's command when the daemon cannot take it", async () => {
    const c = await make({
      ancestry: async () => ({
        entries: [{ pid: 31, command: "/usr/local/bin/agy" }],
        pids: [31],
        hostPid: 31,
        complete: true,
      }),
    });
    const d = await startTestDaemon(c);
    const detach = vi.fn<Detach>(async () => undefined);
    try {
      // This daemon has no host for Antigravity, like an older one.
      expect(await runAgyRelay(c, [], { detach })).toBe(0);
      expect(detach).toHaveBeenCalledWith(c, 31);
      expect(c.outText()).toBe("Relay on. End your turn now.\n");
    } finally {
      await d.stop();
    }
    // No daemon at all.
    detach.mockClear();
    const none = await make({ connect: (async () => Promise.reject(new Error("down"))) as never });
    expect(await runAgyRelay(none, [], { detach })).toBe(0);
    expect(detach).toHaveBeenCalledOnce();
  });

  it("leaves a mark for the hook that ends the turn after the hand-over", async () => {
    const c = await make({
      ancestry: async () => ({
        entries: [{ pid: 41, command: "C:/agy/agy.exe" }],
        pids: [41],
        hostPid: 41,
        complete: true,
      }),
    });
    const { askedMarker } = await import("@conveno/core");
    const mark = askedMarker("agy-relay-handed", c.dataDir);
    expect(await runAgyRelay(c, [], { handOver: async () => true })).toBe(0);
    expect(await mark.take(CONV)).toBe(true);
    expect(await runAgyRelay(c, [], { handOver: async () => "already" })).toBe(0);
    expect(await mark.take(CONV)).toBe(true);
  });

  it("serves the window itself in the relay process it started", async () => {
    const c = await make({
      env: {
        ...agyEnv,
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567",
        CONVENO_AGY_RELAY_CHILD: "1",
        CONVENO_AGY_PID: "4242",
      },
      ancestry: async () => expect.unreachable(),
    });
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
    const handOver = vi.fn<HandOver>(async () => true);
    const run = vi.fn<SendRun>(async () => ok("{}"));
    expect(await runAgyRelay(c, [], { runWaker, run, handOver })).toBe(0);
    expect(seen).toBe(CONV);
    expect(handOver).not.toHaveBeenCalled();
    expect(c.outText()).toBe("");
  });
});

describe("serveRelay", () => {
  const win = (over: Partial<RelayWindow> = {}): RelayWindow => ({
    conversationId: CONV,
    exe: EXE,
    env: { ANTIGRAVITY_CSRF_TOKEN: "t", ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567" },
    ...over,
  });
  const fakeClient = (sessions: () => unknown[]) =>
    ({
      "session.list": async () => ({ sessions: sessions() }),
      close: async () => undefined,
    }) as unknown as ConvenoClient;
  const deps = (over: Partial<ServeDeps> = {}): ServeDeps => ({
    platform: "win32",
    connect: async () => fakeClient(() => []),
    isAlive: () => true,
    signal: new AbortController().signal,
    run: async () => ok("{}"),
    // Never the real ~/.gemini or /proc in a test.
    serverFile: async () => undefined,
    startTime: async () => undefined,
    ...over,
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
      const relay = serveRelay(
        win(),
        deps({
          connect: () =>
            c.connect({
              kind: "cli",
              dataDir: c.dataDir,
              socketPath: c.socketPath,
              autoStart: false,
            } as never),
          signal: stop.signal,
          pollMs: 10,
          run: exec,
        }),
      );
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
      expect(await relay).toBe("stopped");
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
      const relay = serveRelay(
        win(),
        deps({
          connect: () =>
            c.connect({
              kind: "cli",
              dataDir: c.dataDir,
              socketPath: c.socketPath,
              autoStart: false,
            } as never),
          signal: stop.signal,
          pollMs: 10,
          run: exec,
        }),
      );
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
      expect(await relay).toBe("stopped");
    } finally {
      stop.abort();
      await client.close();
      await d.stop();
    }
  });

  it("finds the window's address in agy's log and never sends to its TLS port", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-log-"));
    try {
      await mkdir(join(dir, "log"));
      const head = (pid: number, tls: number, http: number) =>
        [
          `I1212 04:39:42.197344     114 server.go:3345] Starting language server process with pid ${pid}`,
          `I1212 04:39:42.209541     114 server.go:1565] Language server listening on random port at ${tls} for HTTPS (gRPC)`,
          `I1212 04:39:42.209918     114 server.go:1573] Language server listening on random port at ${http} for HTTP`,
          "",
        ].join("\r\n");
      await writeFile(join(dir, "log", "cli-20261212_043942.log"), head(77, 6001, 6002));
      await writeFile(join(dir, "log", "cli-20261212_044500.log"), head(78, 7001, 7002));
      const tried: string[] = [];
      const run = vi.fn<SendRun>(async (_f, _args, _t, env) => {
        tried.push(env?.ANTIGRAVITY_LS_ADDRESS ?? "");
        return ok("{}");
      });
      const runWaker: RunWaker = async (o) => {
        await o.inject("hi", [], {} as never);
        return "aborted";
      };
      const sessions = () => [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }];
      const end = await serveRelay(
        win({ env: { ANTIGRAVITY_CSRF_TOKEN: "t" }, agyPid: 77, appDataDir: dir }),
        deps({
          run,
          runWaker,
          watch: async () => undefined,
          connect: async () => fakeClient(sessions),
        }),
      );
      expect(end).toBe("stopped");
      expect(new Set(tried)).toEqual(new Set(["127.0.0.1:6002"]));
      const none = await serveRelay(
        win({ env: { ANTIGRAVITY_CSRF_TOKEN: "t" }, agyPid: 79, appDataDir: dir }),
        deps({ run, connect: async () => expect.unreachable() }),
      );
      expect(none).toBe("no_address");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ends without a send when agy does not know its conversation", async () => {
    const run = vi.fn<SendRun>(async () => ({
      result: "failed",
      stdout: '{"response":{},"error":"rpc error: code = NotFound desc = not_found"}',
    }));
    expect(await serveRelay(win(), deps({ run, connect: async () => expect.unreachable() }))).toBe(
      "gone",
    );
    expect(run.mock.calls.every((call) => call[1][1] === "get-conversation-metadata")).toBe(true);
  });

  it("waits quietly while the daemon is down, then stops when another relay takes over", async () => {
    let tries = 0;
    const client = fakeClient(() => [
      { id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV },
    ]);
    const runWaker: RunWaker = async () => "superseded";
    expect(
      await serveRelay(
        win(),
        deps({
          connect: async () => {
            if (++tries < 3) throw new Error("no daemon");
            return client;
          },
          runWaker,
          retryMs: 1,
        }),
      ),
    ).toBe("superseded");
    expect(tries).toBe(3);
  });

  it("a wake after /clear goes to the new conversation", async () => {
    const NEXT = "0b9c5f3e-1d2a-4c3b-9e8f-7a6b5c4d3e2f";
    const SID = "01JABCDEFGHJKMNPQRSTVWXYZ0";
    const relay = async (w: RelayWindow) => {
      let native = CONV;
      const served: string[] = [];
      const stop = new AbortController();
      const runWaker: RunWaker = async (o) => {
        served.push(o.nativeId as string);
        if (served.length === 1) {
          // /clear: the window's session moves to a new conversation, so this one is superseded.
          native = NEXT;
          return "superseded";
        }
        stop.abort();
        return "aborted";
      };
      const end = await serveRelay(
        w,
        deps({
          connect: async () =>
            fakeClient(() => [{ id: SID, status: "idle", nativeId: native, hostPid: 777 }]),
          runWaker,
          signal: stop.signal,
          pollMs: 1,
        }),
      );
      return { served, end };
    };
    // Handed over by the hook, with no conversation in its variables: it follows the window.
    expect(await relay(win({ agyPid: 777 }))).toEqual({ served: [CONV, NEXT], end: "stopped" });
    // Handed over from the agent's shell, whose variables name the old conversation: agy would run
    // the turn there, so it ends and the new conversation is asked for the relay.
    const fromShell = win({ agyPid: 777 });
    fromShell.env = { ...fromShell.env, ANTIGRAVITY_CONVERSATION_ID: CONV };
    expect(await relay(fromShell)).toEqual({ served: [CONV], end: "superseded" });
  });

  it("a serve host's relay stays on its own chat: the process holds other chats, never a move", async () => {
    const OTHER = "0b9c5f3e-1d2a-4c3b-9e8f-7a6b5c4d3e2f";
    const served: string[] = [];
    const stop = new AbortController();
    const runWaker: RunWaker = async (o) => {
      served.push(o.nativeId as string);
      // This chat's session is gone from the list while another chat of the process is there.
      stop.abort();
      return "superseded";
    };
    const end = await serveRelay(
      win({ agyPid: 777, serve: true }),
      deps({
        connect: async () =>
          fakeClient(() => [
            { id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: OTHER, hostPid: 777 },
          ]),
        runWaker,
        signal: stop.signal,
        pollMs: 1,
        findMs: 20,
      }),
    );
    // A plain window's relay would move to the other conversation; this one finds no session.
    expect(served).toEqual([]);
    expect(end).toBe("no_session");
  });

  it("a message sent right after /clear waits for the next turn instead of waking the old conversation", async () => {
    const run = vi.fn<SendRun>(async () => ok(sentTo(CONV)));
    const shown = vi.fn(async () => false);
    let injected: boolean | undefined;
    const runWaker: RunWaker = async (o) => {
      injected = await o.inject("hi", [], {} as never);
      return "aborted";
    };
    const sessions = () => [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }];
    const end = await serveRelay(
      win(),
      deps({ run, shown, runWaker, connect: async () => fakeClient(sessions) }),
    );
    expect(end).toBe("stopped");
    expect(shown).toHaveBeenCalledWith(CONV);
    expect(injected).toBe(false);
    expect(run.mock.calls.some((call) => call[1][1] === "send-message")).toBe(false);
  });

  it("stops when another window takes its conversation over", async () => {
    const runWaker: RunWaker = async () => "superseded";
    expect(
      await serveRelay(
        win({ agyPid: 777 }),
        deps({
          connect: async () =>
            fakeClient(() => [
              { id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV, hostPid: 888 },
            ]),
          runWaker,
        }),
      ),
    ).toBe("superseded");
  });

  it("stops soon after agy exits", async () => {
    let alive = true;
    const runWaker: RunWaker = async (o) => {
      await new Promise<void>((r) =>
        o.signal?.addEventListener("abort", () => r(), { once: true }),
      );
      return "aborted";
    };
    const relay = serveRelay(
      win({ agyPid: 999 }),
      deps({
        connect: async () =>
          fakeClient(() => [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }]),
        isAlive: (pid) => pid !== 999 || alive,
        runWaker,
        agyPollMs: 5,
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    alive = false;
    expect(await relay).toBe("stopped");
  });

  it("reads agy's log for its conversation while it runs, and stops reading when it ends", async () => {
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
    const connectOne = async () =>
      fakeClient(() => [{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV }]);
    expect(
      await serveRelay(
        win({ appDataDir: "/home/me/.gemini/antigravity-cli" }),
        deps({ connect: connectOne, runWaker, watch }),
      ),
    ).toBe("superseded");
    expect(stopped).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      sessionId: "01JABCDEFGHJKMNPQRSTVWXYZ0",
      conversationId: CONV,
      appDataDir: "/home/me/.gemini/antigravity-cli",
    });
    // Without agy's data folder there is nothing to read.
    seen.length = 0;
    await serveRelay(
      win(),
      deps({ connect: connectOne, runWaker: async () => "superseded", watch }),
    );
    expect(seen).toHaveLength(0);
  });

  describe("a serve host's route (agy restarts its language server inside the same pid)", () => {
    const PID = 2401020;
    const TOKEN_A = "tokenAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const TOKEN_B = "tokenBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    const before = {
      pid: PID,
      port: 43655,
      csrfToken: TOKEN_A,
      startedAt: "2026-12-14T09:00:00Z",
      logFile: "/home/u/.gemini/antigravity-cli/log/cli-20261214_090000.log",
      mode: "remote-control",
    };
    const after = {
      ...before,
      port: 39481,
      csrfToken: TOKEN_B,
      startedAt: "2026-12-20T17:25:16Z",
      logFile: "/home/u/.gemini/antigravity-cli/log/cli-20261220_172516.log",
    };
    const sessions = () => [
      { id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: "idle", nativeId: CONV, hostPid: PID },
    ];
    const refused = (port: string) => ({
      result: "failed" as const,
      stdout: "",
      stderr: `Error: dial tcp 127.0.0.1:${port}: connect: connection refused`,
    });
    /** agentapi that answers only on `live` ports with the token the server has for that port. */
    const agentapi = (live: () => Map<string, string>, calls: string[][]) =>
      vi.fn<SendRun>(async (_f, args, _t, env) => {
        const port = (env?.ANTIGRAVITY_LS_ADDRESS ?? "").split(":").pop() ?? "";
        calls.push([args[1] ?? "", port, env?.ANTIGRAVITY_CSRF_TOKEN ?? ""]);
        const token = live().get(port);
        if (token === undefined) return refused(port);
        if (token !== env?.ANTIGRAVITY_CSRF_TOKEN) {
          return { result: "failed" as const, stdout: "HTTP 403 Forbidden" };
        }
        return ok(args[1] === "send-message" ? sentTo(CONV) : "{}");
      });
    const serveWin = (over: Partial<RelayWindow> = {}) =>
      win({ agyPid: PID, serve: true, env: {}, appDataDir: "/x", ...over });

    it("reads the route from cli-server.json, and takes the new port and token when startedAt changes", async () => {
      let file: typeof before = before;
      let live = new Map([["43655", TOKEN_A]]);
      const calls: string[][] = [];
      const lines: string[] = [];
      const logFiles: (string | undefined)[] = [];
      const runWaker: RunWaker = async (o) => {
        expect(await o.inject("one", [], {} as never)).toBe(true);
        // The self-update: same pid, new port and token, file rewritten.
        file = after;
        live = new Map([["39481", TOKEN_B]]);
        expect(await o.inject("two", [], {} as never)).toBe(true);
        return "aborted";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => live, calls),
          serverFile: async () => file,
          connect: async () => fakeClient(sessions),
          runWaker,
          log: (l) => lines.push(l),
          watch: async (o) => {
            logFiles.push(o.logFile?.());
            await new Promise((r) => o.signal.addEventListener("abort", r));
            logFiles.push(o.logFile?.());
          },
        }),
      );
      expect(end).toBe("stopped");
      const sends = calls.filter((c) => c[0] === "send-message");
      expect(sends).toEqual([
        ["send-message", "43655", TOKEN_A],
        ["send-message", "39481", TOKEN_B],
      ]);
      expect(lines).toEqual(["route changed: port 43655 -> 39481"]);
      expect(logFiles).toEqual([before.logFile, after.logFile]);
      expect(lines.join("\n")).not.toContain("token");
    });

    it("needs no relay hand-over: a serve chat with no token is reached through the record", async () => {
      const calls: string[][] = [];
      const runWaker: RunWaker = async (o) => {
        expect(await o.inject("hi", [], {} as never)).toBe(true);
        return "aborted";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => new Map([["43655", TOKEN_A]]), calls),
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker,
          watch: async () => undefined,
        }),
      );
      expect(end).toBe("stopped");
      expect(calls.at(-1)).toEqual(["send-message", "43655", TOKEN_A]);
    });

    it("ignores a record of another process and keeps the route handed over", async () => {
      const calls: string[][] = [];
      const runWaker: RunWaker = async (o) => {
        await o.inject("hi", [], {} as never);
        return "aborted";
      };
      await serveRelay(
        serveWin({
          env: {
            ANTIGRAVITY_CSRF_TOKEN: "handed-token-xxxxxxxx",
            ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567",
          },
        }),
        deps({
          platform: "linux",
          run: agentapi(() => new Map([["4567", "handed-token-xxxxxxxx"]]), calls),
          serverFile: async () => ({ ...before, pid: 999 }),
          connect: async () => fakeClient(sessions),
          runWaker,
          watch: async () => undefined,
        }),
      );
      expect(calls.map((c) => c[1])).toEqual(["4567", "4567", "4567"]);
      // A dead pid in the record is no route either.
      const none = await serveRelay(
        serveWin(),
        deps({ serverFile: async () => before, isAlive: (pid) => pid !== PID }),
      );
      expect(none).toBe("no_address");
    });

    it("re-resolves after a refused connection and retries once, then delivers", async () => {
      // The record is rewritten only once the old port already refused (the restart in between).
      let file: typeof before = before;
      let live = new Map([["43655", TOKEN_A]]);
      const calls: string[][] = [];
      const run = agentapi(() => live, calls);
      const runWaker: RunWaker = async (o) => {
        live = new Map([["39481", TOKEN_B]]);
        const sent = await o.inject("hi", [], {} as never);
        expect(sent).toBe(true);
        return "aborted";
      };
      const reads = vi.fn(async () => {
        const now = file;
        // The second read of this send sees the rewritten file.
        if (calls.some((c) => c[1] === "43655" && !live.has("43655"))) file = after;
        return now;
      });
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run,
          serverFile: reads,
          connect: async () => fakeClient(sessions),
          runWaker,
          watch: async () => undefined,
        }),
      );
      expect(end).toBe("stopped");
      expect(calls.filter((c) => c[0] === "send-message")).toEqual([
        ["send-message", "39481", TOKEN_B],
      ]);
    });

    it("ends the wake with a reason when the route stays refused, so the next turn end re-arms it", async () => {
      let live = new Map([["43655", TOKEN_A]]);
      const calls: string[][] = [];
      const stale: string[] = [];
      const lines: string[] = [];
      let injected: boolean | undefined;
      const runWaker: RunWaker = async (o) => {
        live = new Map();
        // The first refusal on an unchanged route is retried; refusals that go on end the wake.
        await o.inject("hi", [], {} as never);
        injected = await o.inject("hi", [], {} as never);
        return o.signal?.aborted ? "aborted" : "timeout";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => live, calls),
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker,
          refusalMs: 0,
          log: (l) => lines.push(l),
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(injected).toBe(false);
      expect(end).toBe("route_stale: port 43655 refused");
      expect(stale).toEqual(["port 43655 refused"]);
      // One probe, one re-resolve and probe again: no send, no endless retry.
      expect(calls.filter((c) => c[0] === "send-message")).toEqual([]);
      expect(JSON.stringify([end, stale, lines])).not.toContain(TOKEN_A);
    });

    it("ends with the token rejected after a restart that changed it", async () => {
      const stale: string[] = [];
      const runWaker: RunWaker = async (o) => {
        await o.inject("hi", [], {} as never);
        await o.inject("hi", [], {} as never);
        return "aborted";
      };
      let live = new Map([["4567", "t"]]);
      const end = await serveRelay(
        win({ agyPid: PID }),
        deps({
          platform: "linux",
          run: agentapi(() => live, []),
          connect: async () => fakeClient(sessions),
          runWaker: async (o) => {
            live = new Map([["4567", "new-token-xxxxxxxxxxx"]]);
            return runWaker(o);
          },
          refusalMs: 0,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      // win() hands over token "t" on 4567: rejected once the server has another token.
      expect(end).toBe("route_stale: port 4567 rejected the token");
      expect(stale).toEqual(["port 4567 rejected the token"]);
    });

    it("a window's relay re-reads the port from agy's newest log after a refusal", async () => {
      const dir = await mkdtemp(join(tmpdir(), "agy-log-"));
      try {
        await mkdir(join(dir, "log"));
        await writeFile(
          join(dir, "log", "cli-20261220_172516.log"),
          `Starting language server process with pid 77\nLanguage server listening on random port at 6002 for HTTP\n`,
        );
        let live = new Map([["4567", "t"]]);
        const calls: string[][] = [];
        const runWaker: RunWaker = async (o) => {
          live = new Map([["6002", "t"]]);
          expect(await o.inject("hi", [], {} as never)).toBe(true);
          return "aborted";
        };
        const lines: string[] = [];
        const end = await serveRelay(
          win({ agyPid: 77, appDataDir: dir }),
          deps({
            platform: "linux",
            run: agentapi(() => live, calls),
            connect: async () => fakeClient(sessions),
            runWaker,
            log: (l) => lines.push(l),
            watch: async () => undefined,
          }),
        );
        expect(end).toBe("stopped");
        expect(calls.filter((c) => c[0] === "send-message").map((c) => c[1])).toEqual(["6002"]);
        expect(lines).toEqual(["route changed: port 4567 -> 6002"]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("an idle probe finds a dead route and ends the wake", async () => {
      let live = new Map([["43655", TOKEN_A]]);
      const stale: string[] = [];
      const runWaker: RunWaker = async (o) => {
        live = new Map();
        await new Promise((r) => o.signal?.addEventListener("abort", r));
        return "aborted";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => live, []),
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker,
          probeMs: 10,
          refusalMs: 0,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(end).toBe("route_stale: port 43655 refused");
      expect(stale).toEqual(["port 43655 refused"]);
    });

    it("looks at the route again when the daemon says a hook or an MCP registration arrived", async () => {
      let file: typeof before = before;
      const lines: string[] = [];
      let refresh: (() => void) | undefined;
      const runWaker: RunWaker = async () => {
        file = after;
        refresh?.();
        await vi.waitFor(() => expect(lines).toEqual(["route changed: port 43655 -> 39481"]));
        return "aborted";
      };
      await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => new Map([["43655", TOKEN_A]]), []),
          serverFile: async () => file,
          connect: async () => fakeClient(sessions),
          runWaker,
          log: (l) => lines.push(l),
          onRefresh: (f) => {
            refresh = f;
          },
          watch: async () => undefined,
        }),
      );
      expect(lines).toEqual(["route changed: port 43655 -> 39481"]);
    });

    it("does not end the wake on one refusal while agy restarts: the route is the same, the next try delivers", async () => {
      let up = false;
      const stale: string[] = [];
      const calls: string[] = [];
      const run = vi.fn<SendRun>(async (_f, args) => {
        calls.push(args[1] ?? "");
        if (!up) return refused("43655");
        return ok(args[1] === "send-message" ? sentTo(CONV) : "{}");
      });
      const results: boolean[] = [];
      const runWaker: RunWaker = async (o) => {
        results.push(await o.inject("hi", [], {} as never));
        up = true;
        results.push(await o.inject("hi", [], {} as never));
        return "aborted";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run,
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(results).toEqual([false, true]);
      expect(stale).toEqual([]);
      expect(end).toBe("stopped");
      expect(calls).toContain("send-message");
    });

    it("sends when a later probe is inconclusive, and counts only a real send failure", async () => {
      let probes = 0;
      const run = vi.fn<SendRun>(async (_f, args) => {
        if (args[1] === "get-conversation-metadata") {
          probes++;
          if (probes > 1) return { result: "unknown" as const, stdout: "" };
        }
        return ok(args[1] === "send-message" ? sentTo(CONV) : "{}");
      });
      let sent: boolean | undefined;
      const runWaker: RunWaker = async (o) => {
        sent = await o.inject("hi", [], {} as never);
        return "aborted";
      };
      await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run,
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker,
          watch: async () => undefined,
        }),
      );
      expect(sent).toBe(true);
      expect(run.mock.calls.some((c) => c[1]?.[1] === "send-message")).toBe(true);
    });

    it("ignores an idle probe that a send overlapped", async () => {
      let file: typeof before = before;
      let held = false;
      let blocked = false;
      let release: (() => void) | undefined;
      let mode: "ok" | "hold" | "inject" | "after" = "ok";
      const stale: string[] = [];
      const run = vi.fn<SendRun>(async (_f, args) => {
        if (args[1] === "get-conversation-metadata") {
          if (mode === "inject") return { result: "unknown" as const, stdout: "" };
          if (mode === "hold" && !held) {
            held = true;
            blocked = true;
            await new Promise<void>((r) => (release = r));
            return refused("39481");
          }
          if (mode === "after") {
            mode = "ok";
            return refused("39481");
          }
          return ok("{}");
        }
        return mode === "inject" ? { result: "failed" as const, stdout: "" } : ok(sentTo(CONV));
      });
      const runWaker: RunWaker = async (o) => {
        // The idle check finds the new route, then waits on a probe that will be refused.
        file = after;
        mode = "hold";
        await vi.waitFor(() => expect(blocked).toBe(true));
        mode = "inject";
        await o.inject("hi", [], {} as never);
        mode = "after";
        release?.();
        await new Promise((r) => setTimeout(r, 40));
        return "aborted";
      };
      await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run,
          serverFile: async () => file,
          connect: async () => fakeClient(sessions),
          runWaker,
          probeMs: 5,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(stale).toEqual([]);
    });

    it("keeps retrying refusals inside the window and ends once they go on past it", async () => {
      let clock = 0;
      const stale: string[] = [];
      const results: boolean[] = [];
      const runWaker: RunWaker = async (o) => {
        results.push(await o.inject("hi", [], {} as never));
        clock = 10_000;
        results.push(await o.inject("hi", [], {} as never));
        clock = 29_999;
        results.push(await o.inject("hi", [], {} as never));
        expect(stale).toEqual([]);
        clock = 30_000;
        results.push(await o.inject("hi", [], {} as never));
        return "aborted";
      };
      let live = new Map([["43655", TOKEN_A]]);
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => live, []),
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker: async (o) => {
            live = new Map();
            return runWaker(o);
          },
          now: () => clock,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(results).toEqual([false, false, false, false]);
      expect(end).toBe("route_stale: port 43655 refused");
      expect(stale).toEqual(["port 43655 refused"]);
    });

    it("ends an idle route that changed and still refuses, though the change was read before the probe", async () => {
      let file: typeof before = before;
      const stale: string[] = [];
      const runWaker: RunWaker = async (o) => {
        file = after;
        await new Promise((r) => o.signal?.addEventListener("abort", r));
        return "aborted";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run: agentapi(() => new Map([["43655", TOKEN_A]]), []),
          serverFile: async () => file,
          connect: async () => fakeClient(sessions),
          runWaker,
          probeMs: 10,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(end).toBe("route_stale: port 39481 refused");
      expect(stale).toEqual(["port 39481 refused"]);
    });

    it("a window's handed route that the log names at the same port is not a change", async () => {
      const dir = await mkdtemp(join(tmpdir(), "agy-log-"));
      try {
        await mkdir(join(dir, "log"));
        await writeFile(
          join(dir, "log", "cli-20261220_172516.log"),
          `Starting language server process with pid 77\nLanguage server listening on random port at 4567 for HTTP\n`,
        );
        let live = new Map([["4567", "t"]]);
        const stale: string[] = [];
        const lines: string[] = [];
        const calls: string[][] = [];
        const sent: boolean[] = [];
        const runWaker: RunWaker = async (o) => {
          live = new Map();
          sent.push(await o.inject("hi", [], {} as never));
          expect(stale).toEqual([]);
          live = new Map([["4567", "t"]]);
          sent.push(await o.inject("hi", [], {} as never));
          return "aborted";
        };
        await serveRelay(
          win({ agyPid: 77, appDataDir: dir }),
          deps({
            platform: "linux",
            run: agentapi(() => live, calls),
            connect: async () => fakeClient(sessions),
            runWaker,
            log: (l) => lines.push(l),
            onStale: (r) => stale.push(r),
            watch: async () => undefined,
          }),
        );
        expect(sent).toEqual([false, true]);
        expect(stale).toEqual([]);
        expect(lines).toEqual([]);
        expect(calls.filter((c) => c[0] === "send-message")).toHaveLength(1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("ends after a capped number of failed sends instead of requeueing forever", async () => {
      const stale: string[] = [];
      let n = 0;
      const run = vi.fn<SendRun>(async (_f, args) =>
        args[1] === "send-message" ? { result: "failed" as const, stdout: "" } : ok("{}"),
      );
      const runWaker: RunWaker = async (o) => {
        while (!o.signal?.aborted && n < 20) {
          n++;
          await o.inject("hi", [], {} as never);
        }
        return "aborted";
      };
      const end = await serveRelay(
        serveWin(),
        deps({
          platform: "linux",
          run,
          serverFile: async () => before,
          connect: async () => fakeClient(sessions),
          runWaker,
          onStale: (r) => stale.push(r),
          watch: async () => undefined,
        }),
      );
      expect(n).toBe(5);
      expect(end).toBe("route_stale: 5 sends in a row failed");
      expect(stale).toEqual(["5 sends in a row failed"]);
    });
  });

  it("gives up when no session ever holds its conversation", async () => {
    expect(await serveRelay(win(), deps({ pollMs: 1, findMs: 20 }))).toBe("no_session");
  });

  it.skipIf(process.platform === "win32")(
    "runs agentapi with the window's variables, not ones the daemon inherited",
    async () => {
      const { mkdtemp, readFile, writeFile, rm } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const dir = await mkdtemp(join(tmpdir(), "agy-env-"));
      const exe = join(dir, "agy");
      // Records its environment, then answers that it does not know the conversation.
      await writeFile(exe, '#!/bin/sh\nenv > "$(dirname "$0")/env.txt"\necho NotFound\nexit 1\n', {
        mode: 0o755,
      });
      const was = process.env.ANTIGRAVITY_CSRF_TOKEN;
      process.env.ANTIGRAVITY_CSRF_TOKEN = "another-window";
      process.env.ANTIGRAVITY_OTHER = "x";
      const lines: string[] = [];
      try {
        const host = agyRelayHost.start(
          {
            nativeId: CONV,
            exe,
            env: {
              ANTIGRAVITY_CSRF_TOKEN: "this-window",
              ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567",
            },
          },
          { socketPath: join(dir, "none.sock"), dataDir: dir, log: (l) => lines.push(l) },
        );
        await host?.done;
        const env = await readFile(join(dir, "env.txt"), "utf8");
        expect(env).toContain("ANTIGRAVITY_CSRF_TOKEN=this-window");
        expect(env).not.toContain("another-window");
        expect(env).not.toContain("ANTIGRAVITY_OTHER");
        expect(lines).toEqual(["ended (gone)"]);
      } finally {
        if (was === undefined) delete process.env.ANTIGRAVITY_CSRF_TOKEN;
        else process.env.ANTIGRAVITY_CSRF_TOKEN = was;
        delete process.env.ANTIGRAVITY_OTHER;
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
