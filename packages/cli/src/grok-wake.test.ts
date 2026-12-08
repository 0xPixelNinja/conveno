import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentHostError, type Lease } from "@conveno/adapter-grok";
import { connect } from "@conveno/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type HostApi, MAX_TEXT_CHARS, runGrokWake, wakeText } from "./grok-wake.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const CONV = "ec33ebf9-0cba-4100-8142-c61503f6c587";
const SOCKET = "/tmp/agent-host/daemon-1.sock";
const GROK2 = { code: 0, stdout: "grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]\n" };

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});
async function make(over: Parameters<typeof testCtx>[0] = {}): Promise<TestCtx> {
  const c = await testCtx({ exec: async () => GROK2, ...over });
  ctxs.push(c);
  return c;
}

/** A host whose window is this process, so the session registered with `hostPid` finds it. */
const lease = (): Lease => ({ windowPid: process.pid, socket: SOCKET });
const host = (over: Partial<HostApi> = {}): Partial<HostApi> => ({
  readLease: async () => lease(),
  sessionStatus: async () => "idle",
  sendMessage: async () => ({ turnId: "t1" }),
  turnEnd: async () => undefined,
  lastAnswer: async () => undefined,
  ...over,
});
const logOf = async (c: TestCtx): Promise<string> =>
  readFile(join(c.dataDir, "logs", "grok-wake.log"), "utf8").catch(() => "");

describe("wakeText", () => {
  it("keeps a text that fits and points to the inbox otherwise", () => {
    expect(wakeText("hi", 1)).toBe("hi");
    const long = wakeText("x".repeat(MAX_TEXT_CHARS + 1), 2);
    expect(long).toContain("2 messages");
    expect(long).toContain("inbox tool");
  });
});

describe("runGrokWake: where it does nothing", () => {
  const never = (async () => expect.unreachable()) as never;

  it("asks for exactly one plain conversation id", async () => {
    const c = await make({ connect: never });
    expect(await runGrokWake(c, [])).toBe(2);
    expect(await runGrokWake(c, [CONV, "x"])).toBe(2);
    expect(await runGrokWake(c, ["--x"])).toBe(2);
    expect(await runGrokWake(c, ["a/b"])).toBe(2);
  });

  it("leaves Windows to the watcher", async () => {
    const c = await make({ platform: "win32", connect: never });
    expect(await runGrokWake(c, [CONV], { host: host() })).toBe(0);
    expect(await logOf(c)).toContain("ended: windows");
  });

  it("does nothing in a helper or a run that is not interactive", async () => {
    for (const [env, why] of [
      [{ CONVENO_ACP_WORKER: "1" }, "worker"],
      [{ GROK_AGENT_HOST_RUN_KIND: "headless" }, "not-interactive"],
    ] as const) {
      const c = await make({ env, connect: never });
      expect(await runGrokWake(c, [CONV], { host: host() })).toBe(0);
      expect(await logOf(c)).toContain(`ended: ${why}`);
    }
  });

  it("ends when there is no lease (an older Grok or a window that ended)", async () => {
    const c = await make({ connect: never });
    expect(await runGrokWake(c, [CONV], { host: host({ readLease: async () => undefined }) })).toBe(
      0,
    );
    expect(await logOf(c)).toContain("ended: no-lease");
  });

  it("ends on a Grok older than the agent host's minimum", async () => {
    for (const stdout of [
      "grok 1.0.106 (abc)\n",
      "grok 2.0.14 (abc, public 1.0.106) [unified]\n",
    ]) {
      const c = await make({ exec: async () => ({ code: 0, stdout }), connect: never });
      expect(await runGrokWake(c, [CONV], { host: host() })).toBe(0);
      expect(await logOf(c)).toContain("ended: old-grok");
    }
  });

  it("goes on when the version cannot be read: the status probe decides", async () => {
    const c = await make({
      exec: async () => {
        throw new Error("no grok on PATH");
      },
    });
    const stop = new AbortController();
    stop.abort();
    expect(await runGrokWake(c, [CONV], { host: host(), signal: stop.signal })).toBe(0);
    expect(await logOf(c)).toContain("started");
  });

  it("ends when the host does not answer or does not know the session", async () => {
    for (const sessionStatus of [
      async (): Promise<"missing"> => "missing",
      async (): Promise<never> => {
        throw new AgentHostError("unreachable", "gone");
      },
    ]) {
      const c = await make({ connect: never });
      expect(await runGrokWake(c, [CONV], { host: host({ sessionStatus }) })).toBe(0);
      expect(await logOf(c)).toContain("ended: host-refused");
    }
  });

  it("is the only listener of a conversation", async () => {
    const c = await make({ connect: never, isAlive: () => true });
    await mkdir(join(c.dataDir, "grok-wake"), { recursive: true });
    await writeFile(join(c.dataDir, "grok-wake", CONV), String(process.pid + 1));
    expect(await runGrokWake(c, [CONV], { host: host() })).toBe(0);
    expect(await logOf(c)).toContain("ended: already-running");
  });

  it("takes over the marker of a listener that is gone, and removes its own", async () => {
    const c = await make();
    await mkdir(join(c.dataDir, "grok-wake"), { recursive: true });
    const marker = join(c.dataDir, "grok-wake", CONV);
    await writeFile(marker, "999999");
    const stop = new AbortController();
    const run = runGrokWake(c, [CONV], { host: host(), signal: stop.signal });
    await vi.waitFor(async () => expect(await readFile(marker, "utf8")).toBe(String(process.pid)));
    stop.abort();
    expect(await run).toBe(0);
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });
});

describe("runGrokWake: waking a window", () => {
  async function setup(
    hostOver: Partial<HostApi>,
    ctxOver: Parameters<typeof testCtx>[0] = {},
  ): Promise<{
    c: TestCtx;
    client: Awaited<ReturnType<typeof connect>>;
    me: { id: string; name: string };
    peer: { id: string; name: string };
    stop: AbortController;
    done(): Promise<void>;
    close(): Promise<void>;
  }> {
    const c = await make(ctxOver);
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    const reg = (cli: string, cwd: string, hostPid?: number) =>
      client["session.register"]({
        cli,
        cwd,
        pid: process.pid,
        ...(hostPid ? { hostPid } : {}),
      } as never);
    // The window's MCP server registered under the window's pid and no conversation yet.
    const me = await reg("grok", "/work/grok", process.pid);
    const peer = await reg("claude", "/work/peer");
    const stop = new AbortController();
    const run = runGrokWake(c, [CONV], {
      host: host(hostOver),
      signal: stop.signal,
      pollMs: 10,
      statusMs: 10,
      startGraceMs: 30,
      retryMs: 5,
      answerWaitMs: 2,
    });
    return {
      c,
      client,
      me: me.session,
      peer: peer.session,
      stop,
      done: async () => {
        stop.abort();
        expect(await run).toBe(0);
      },
      close: async () => {
        stop.abort();
        await run.catch(() => undefined);
        await client.close();
        await d.stop();
      },
    };
  }
  const say = (
    t: Awaited<ReturnType<typeof setup>>,
    text: string,
  ): Promise<{ message: { id: string } }> =>
    t.client["message.send"]({
      sessionId: t.peer.id,
      to: t.me.name,
      kind: "text",
      body: { text },
    } as never) as Promise<{ message: { id: string } }>;
  const tier = async (t: Awaited<ReturnType<typeof setup>>): Promise<string | undefined> => {
    const { sessions } = await t.client["session.list"]({ cli: "grok" });
    return sessions.find((s) => s.id === t.me.id)?.deliveryTier;
  };

  it("binds a fresh window's session to the conversation, sends the message and ends the turn when the host is idle", async () => {
    const sent: string[] = [];
    const states: ("idle" | "busy")[] = ["busy", "busy", "idle"];
    const t = await setup({
      sendMessage: async (_socket, id, text) => {
        expect(id).toBe(CONV);
        sent.push(text);
        return { turnId: "t1" };
      },
      sessionStatus: async () => (sent.length === 0 ? "idle" : (states.shift() ?? "idle")),
    });
    try {
      await vi.waitFor(async () => expect(await tier(t)).toBe("live"), { timeout: 5_000 });
      const { sessions } = await t.client["session.list"]({ cli: "grok" });
      expect(sessions.find((s) => s.id === t.me.id)?.nativeId).toBe(CONV);
      await say(t, "rename the migration");
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5_000 });
      expect(sent[0]).toContain("rename the migration");
      expect(sent[0]).toContain("Conveno started this turn");
      // The daemon marked the session busy for the turn; the host going idle ends it.
      await vi.waitFor(
        async () => {
          const { sessions } = await t.client["session.list"]({ cli: "grok" });
          expect(sessions.find((s) => s.id === t.me.id)?.status).toBe("idle");
        },
        { timeout: 5_000 },
      );
      await t.done();
      expect(await logOf(t.c)).toContain("ended: stopped");
    } finally {
      await t.close();
    }
  });

  describe("reports how the woken turn ended to the lead", () => {
    /** The peer leads and gives the window a task; the host runs the turn and ends as `end` says. */
    async function task(end: {
      turnEnd?: Awaited<ReturnType<NonNullable<HostApi["turnEnd"]>>>;
      answer?: string;
    }) {
      const sent: string[] = [];
      let done = false;
      const t = await setup({
        sendMessage: async (_s, _id, text) => {
          sent.push(text);
          return { turnId: "turn-7" };
        },
        sessionStatus: async () =>
          sent.length > 0 && done ? "idle" : sent.length > 0 ? "busy" : "idle",
        turnEnd: async () => end.turnEnd,
        lastAnswer: async () => end.answer,
      });
      await vi.waitFor(async () => expect(await tier(t)).toBe("live"), { timeout: 5_000 });
      await t.client["orchestrator.claim"]({ sessionId: t.peer.id } as never);
      const m = await say(t, "reply with just PINEAPPLE");
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5_000 });
      done = true;
      const results = async () => {
        const { messages } = await t.client["message.inbox"]({
          sessionId: t.peer.id,
          unreadOnly: false,
        } as never);
        return messages.filter((x) => x.result !== undefined);
      };
      await vi.waitFor(async () => expect(await results()).toHaveLength(1), { timeout: 5_000 });
      return { t, m, got: (await results())[0] };
    }
    const textOf = (x: { body: unknown } | undefined) =>
      ((x?.body ?? {}) as { text?: string }).text;

    it("a finished turn posts the answer from the transcript as the result", async () => {
      const { t, m, got } = await task({ turnEnd: "completed", answer: "PINEAPPLE" });
      try {
        expect(textOf(got)).toBe("PINEAPPLE");
        expect(got?.replyTo).toBe(m.message.id);
        expect(got?.result).toMatchObject({
          outcome: "completed",
          title: "reply with just PINEAPPLE",
        });
        expect(got?.result?.afterPerson).toBeUndefined();
      } finally {
        await t.close();
      }
    });

    it("a cancelled turn posts an interrupted result with what it wrote so far", async () => {
      const { t, got } = await task({ turnEnd: "interrupted", answer: "Rivers are" });
      try {
        expect(got?.result).toMatchObject({ outcome: "interrupted" });
        expect(textOf(got)).toBe("Rivers are");
      } finally {
        await t.close();
      }
    });

    it("a failed turn posts a failed result, with a line when it wrote nothing", async () => {
      const { t, got } = await task({ turnEnd: "failed" });
      try {
        expect(got?.result).toMatchObject({ outcome: "failed", noText: true });
        expect(textOf(got)).toContain("failed before it finished");
      } finally {
        await t.close();
      }
    });

    it("a host that does not say how it ended still closes the task, so no later turn takes it", async () => {
      const { t, got } = await task({ answer: "OK" });
      try {
        expect(got?.result).toMatchObject({ outcome: "completed" });
        expect(textOf(got)).toBe("OK");
      } finally {
        await t.close();
      }
    });
  });

  it("keeps the session busy while the host waits for the person", async () => {
    let calls = 0;
    const t = await setup({
      sendMessage: async () => {
        calls++;
        return {};
      },
      sessionStatus: async () => (calls === 0 ? "idle" : "busy"),
    });
    try {
      await vi.waitFor(async () => expect(await tier(t)).toBe("live"), { timeout: 5_000 });
      await say(t, "ask me something");
      await vi.waitFor(() => expect(calls).toBe(1), { timeout: 5_000 });
      await new Promise((r) => setTimeout(r, 150));
      const { sessions } = await t.client["session.list"]({ cli: "grok" });
      expect(sessions.find((s) => s.id === t.me.id)?.status).toBe("busy");
    } finally {
      await t.close();
    }
  });

  it("reports a send that got no answer as unknown and never sends it twice", async () => {
    const send = vi.fn(async () => {
      throw new AgentHostError("timeout", "SendMessage did not answer in time");
    });
    const t = await setup({ sendMessage: send });
    try {
      await vi.waitFor(async () => expect(await tier(t)).toBe("live"), { timeout: 5_000 });
      const { message } = await say(t, "slow one");
      await vi.waitFor(
        async () => {
          const { statuses } = await t.client["message.status"]({
            sessionId: t.peer.id,
            ids: [message.id],
          });
          expect(statuses[0]?.state).toBe("unknown");
        },
        { timeout: 5_000 },
      );
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await t.close();
    }
  });

  it("gives the window back to the watcher after three failed sends, with the messages kept", async () => {
    const send = vi.fn(async () => {
      throw new AgentHostError("rejected", "SendMessage was refused (unimplemented)");
    });
    const c = await make();
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const me = await client["session.register"]({
        cli: "grok",
        cwd: "/work/grok",
        pid: process.pid,
        hostPid: process.pid,
      } as never);
      const peer = await client["session.register"]({
        cli: "claude",
        cwd: "/work/peer",
        pid: process.pid,
      } as never);
      const run = runGrokWake(c, [CONV], {
        host: host({ sendMessage: send }),
        pollMs: 10,
        statusMs: 10,
        retryMs: 5,
      });
      await vi.waitFor(async () => {
        const { sessions } = await client["session.list"]({ cli: "grok" });
        expect(sessions.find((s) => s.id === me.session.id)?.deliveryTier).toBe("live");
      });
      await client["message.send"]({
        sessionId: peer.session.id,
        to: me.session.name,
        kind: "text",
        body: { text: "never lost" },
      } as never);
      expect(await run).toBe(0);
      expect(send).toHaveBeenCalledTimes(3);
      expect(await logOf(c)).toContain("ended: send-failed");
      const { sessions } = await client["session.list"]({ cli: "grok" });
      const row = sessions.find((s) => s.id === me.session.id);
      // No listener is left, so the Stop hook asks for the watcher; the message waits.
      expect(row?.deliveryTier).not.toBe("live");
      const inbox = await client["message.inbox"]({
        sessionId: me.session.id,
        unreadOnly: false,
      } as never);
      expect(JSON.stringify(inbox)).toContain("never lost");
    } finally {
      await client.close();
      await d.stop();
    }
  });

  it("ends with the window", async () => {
    let open = true;
    const t = await setup({}, { isAlive: (pid) => (pid === process.pid ? open : false) });
    try {
      await vi.waitFor(async () => expect(await tier(t)).toBe("live"), { timeout: 5_000 });
      open = false;
      await vi.waitFor(async () => expect(await logOf(t.c)).toContain("ended: window-closed"), {
        timeout: 8_000,
      });
    } finally {
      await t.close();
    }
  });
});
