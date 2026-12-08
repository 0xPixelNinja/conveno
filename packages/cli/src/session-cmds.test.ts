import { connect } from "@conveno/client";
import type { ConvenoClient } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

interface Fixture {
  c: TestCtx;
  client: ConvenoClient;
  leader: string;
  worker: string;
}

async function withSessions(run: (f: Fixture) => Promise<void>): Promise<void> {
  const c = await testCtx();
  ctxs.push(c);
  const d = await startTestDaemon(c);
  const client = await connect({
    kind: "mcp",
    dataDir: c.dataDir,
    socketPath: c.socketPath as string,
    autoStart: false,
  });
  try {
    const reg = (name: string) =>
      client["session.register"]({
        name,
        cli: "claude",
        cwd: "/work/app",
        repo: { root: "/work/app" },
      } as never);
    const leader = (await reg("leader")).session;
    const worker = (await reg("worker")).session;
    await client["orchestrator.claim"]({ sessionId: leader.id });
    await run({ c, client, leader: leader.id, worker: worker.id });
  } finally {
    await client.close();
    await d.stop();
  }
}

describe("conveno send", () => {
  it("sends as you and the session finds it in its inbox", async () => {
    await withSessions(async ({ c, client, worker }) => {
      expect(await main(["send", "worker", "please", "start", "--urgent"], c)).toBe(0);
      expect(c.outText()).toContain("Sent to worker. Saved for its next turn.");
      const { messages } = await client["message.inbox"]({ sessionId: worker as never });
      expect(messages).toHaveLength(1);
      expect(messages[0]?.urgent).toBe(true);
      expect(messages[0]?.body).toMatchObject({ text: "please start" });
    });
  });

  it("does not claim Delivered for a hand-over to Claude Code that is not confirmed yet", async () => {
    await withSessions(async ({ c, client, worker }) => {
      // An idle Claude Code session with a listener: the message is handed over at once.
      const wake = () =>
        client["turn.wake"]({ sessionId: worker as never, listenerId: "listener-0001" });
      expect((await wake()).messages).toEqual([]);
      const woke = (async () => {
        for (let i = 0; i < 40; i++) {
          const r = await wake();
          if (r.messages.length > 0) return r.messages;
          await new Promise((r) => setTimeout(r, 25));
        }
        return [];
      })();
      expect(await main(["send", "worker", "hi"], c)).toBe(0);
      expect(await woke).toHaveLength(1);
      expect(c.outText()).toContain("Sent to worker. Handed to Claude Code. Run conveno to see");
      expect(c.outText()).not.toContain("Delivered");
    });
  });

  it("says a message to a closed window is saved for when the window is back", async () => {
    await withSessions(async ({ c, client, worker }) => {
      await client["session.unregister"]({ sessionId: worker as never });
      expect(await main(["send", "worker", "hi"], c)).toBe(0);
      expect(c.outText()).toContain("Sent to worker. Saved for when its window is back.");
      expect(c.outText()).not.toContain("Delivered");
    });
  });

  it("sends to lead", async () => {
    await withSessions(async ({ c, client, leader }) => {
      expect(await main(["send", "lead", "hello"], c)).toBe(0);
      expect(c.outText()).toContain("Sent to leader.");
      const { messages } = await client["message.inbox"]({ sessionId: leader as never });
      expect(messages.some((m) => m.kind === "text")).toBe(true);
    });
  });

  it("reads the text from stdin with -", async () => {
    await withSessions(async ({ c, client, worker }) => {
      c.readStdin = async () => "from stdin\n";
      expect(await main(["send", "worker", "-"], c)).toBe(0);
      const { messages } = await client["message.inbox"]({ sessionId: worker as never });
      expect(messages[0]?.body).toMatchObject({ text: "from stdin" });
    });
  });

  it("needs a recipient and a text", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["send", "worker"], c)).toBe(2);
    expect(c.errText()).toContain("needs a recipient and a text");
  });

  it("shows the daemon's refusal plainly", async () => {
    await withSessions(async ({ c }) => {
      expect(await main(["send", "nobody", "hi"], c)).toBe(1);
      expect(c.errText()).toContain("The message was not sent");
    });
  });
});

describe("conveno rename", () => {
  it("renames an online session", async () => {
    await withSessions(async ({ c, client, worker }) => {
      expect(await main(["rename", "worker", "planner"], c)).toBe(0);
      expect(c.outText()).toContain("worker is now planner.");
      const { sessions } = await client["session.list"]({});
      expect(sessions.find((s) => s.id === worker)?.name).toBe("planner");
    });
  });

  it("refuses a taken name and an unknown session", async () => {
    await withSessions(async ({ c }) => {
      expect(await main(["rename", "worker", "leader"], c)).toBe(1);
      expect(c.errText()).toContain("already used");
      expect(await main(["rename", "ghost", "x"], c)).toBe(1);
      expect(c.errText()).toContain('No session "ghost"');
    });
  });

  it("needs two names", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["rename", "worker"], c)).toBe(2);
  });
});

describe("conveno lead", () => {
  it("makes a session the lead", async () => {
    await withSessions(async ({ c, client, worker }) => {
      expect(await main(["lead", "worker"], c)).toBe(0);
      expect(c.outText()).toContain("worker is the lead now.");
      const { sessions } = await client["session.list"]({});
      expect(sessions.find((s) => s.id === worker)?.isOrchestrator).toBe(true);
    });
  });

  it("refuses an unknown session and a missing name", async () => {
    await withSessions(async ({ c }) => {
      expect(await main(["lead", "ghost"], c)).toBe(1);
      expect(await main(["lead"], c)).toBe(2);
    });
  });

  it("--clear leaves no lead, tells the old lead, and is harmless when there is none", async () => {
    await withSessions(async ({ c, client, leader }) => {
      expect(await main(["lead", "--clear"], c)).toBe(0);
      expect(c.outText()).toContain("No session is the lead now.");
      const { sessions } = await client["session.list"]({});
      expect(sessions.some((s) => s.isOrchestrator)).toBe(false);
      const { messages } = await client["message.inbox"]({ sessionId: leader as never });
      expect(JSON.stringify(messages)).toContain("No session is the lead now");
      expect(await main(["lead", "--clear"], c)).toBe(0);
      expect(c.outText()).toContain("No session was the lead.");
      expect(await main(["lead", "--clear", "worker"], c)).toBe(2);
    });
  });

  it("tells a person, not an agent, when there is no lead or no such session", async () => {
    await withSessions(async ({ c }) => {
      expect(await main(["lead", "--clear"], c)).toBe(0);
      expect(await main(["send", "lead", "hello"], c)).toBe(1);
      expect(c.errText()).toContain("No session is the lead yet. Run conveno lead <session>.");
      expect(c.errText()).not.toMatch(/orchestrate|list_sessions/);
      expect(await main(["send", "nobody", "hello"], c)).toBe(1);
      expect(c.errText()).toContain('No session named "nobody".');
      expect(c.errText()).not.toContain("list_sessions");
    });
  });
});
