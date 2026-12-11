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
  main: string;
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
    const main = (await reg("main")).session;
    const worker = (await reg("worker")).session;
    await run({ c, client, main: main.id, worker: worker.id });
  } finally {
    await client.close();
    await d.stop();
  }
}

describe("conveno send", () => {
  it("sends as you and the session finds it in its inbox", async () => {
    await withSessions(async ({ c, client, worker }) => {
      expect(await main(["send", "worker", "please", "start", "--urgent"], c)).toBe(0);
      expect(c.outText()).toContain("Sent to worker. Saved");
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
      expect(c.outText()).toContain("Sent to worker. Handed");
      expect(c.outText()).not.toContain("Delivered");
    });
  });

  it("says a message to a closed window is saved for when the window is back", async () => {
    await withSessions(async ({ c, client, worker }) => {
      await client["session.unregister"]({ sessionId: worker as never });
      expect(await main(["send", "worker", "hi"], c)).toBe(0);
      expect(c.outText()).toContain("Sent to worker. Saved");
      expect(c.outText()).not.toContain("Delivered");
    });
  });

  it("sends to any session by name", async () => {
    await withSessions(async ({ c, client, main: first }) => {
      expect(await main(["send", "main", "hello"], c)).toBe(0);
      expect(c.outText()).toContain("Sent to main.");
      const { messages } = await client["message.inbox"]({ sessionId: first as never });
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
    expect(c.errText()).toContain("needs a recipient and");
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
      expect(await main(["rename", "worker", "main"], c)).toBe(1);
      expect(c.errText()).toContain("already used");
      expect(await main(["rename", "ghost", "x"], c)).toBe(1);
      expect(c.errText()).toContain('No session "ghost"');
      expect(c.errText()).not.toContain("Did you mean");
    });
  });

  it("suggests the closest name for a near miss", async () => {
    await withSessions(async ({ c }) => {
      expect(await main(["rename", "wroker", "x"], c)).toBe(1);
      expect(c.errText()).toContain('No session "wroker"');
      expect(c.errText()).toContain("Did you mean worker?");
      expect(c.errText()).toContain("Run conveno status to see the names.");
    });
  });

  it("needs two names", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["rename", "worker"], c)).toBe(2);
  });
});

describe("conveno send to a name that is not a session", () => {
  it("tells a person, not an agent, when there is no such session", async () => {
    await withSessions(async ({ c }) => {
      expect(await main(["send", "lead", "hello"], c)).toBe(1);
      expect(c.errText()).toContain('No session named "lead".');
      expect(c.errText()).not.toMatch(/orchestrate|list_sessions|conveno lead/);
      expect(await main(["send", "nobody", "hello"], c)).toBe(1);
      expect(c.errText()).toContain('No session named "nobody".');
      expect(c.errText()).not.toContain("list_sessions");
    });
  });

  it("has no lead command any more", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["lead", "worker"], c)).toBe(2);
  });
});
