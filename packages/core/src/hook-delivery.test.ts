import { type EventPayload, newSessionId, type TurnDelivery } from "@conveno/protocol";
import { describe, expect, it, vi } from "vitest";
import type { HookContext } from "./adapter.js";
import type { ConvenoClient } from "./client.js";
import {
  endTurnContinuation,
  ownSession,
  pendingHookContext,
  startTurnContext,
  waitForWork,
  waitForWorkBatch,
} from "./hook-delivery.js";
import { textMessage } from "./test-utils.js";

const ctxWith = (client: Partial<ConvenoClient>): HookContext => ({
  client: client as ConvenoClient,
  hostPid: 4242,
});

describe("pendingHookContext", () => {
  it("frames the delivered messages for the session that owns the host pid", async () => {
    const asked: unknown[] = [];
    const session = { id: newSessionId() };
    const text = await pendingHookContext(
      ctxWith({
        "session.byHost": async (p) => {
          asked.push(p);
          return { session } as never;
        },
        "message.deliver": async () => ({ messages: [textMessage("hi there")], remaining: 0 }),
      }),
    );
    expect(asked).toEqual([{ pid: 4242 }]);
    expect(text).toContain("1 new message from other sessions");
    expect(text).toContain("hi there");
  });

  it("asks for the session by folder when the hook has one", async () => {
    const asked: unknown[] = [];
    const client = {
      "session.byHost": async (p: unknown) => {
        asked.push(p);
        return { session: null } as never;
      },
    };
    await pendingHookContext({ ...ctxWith(client), cwd: "/work/a" });
    expect(asked).toEqual([{ pid: 4242, cwd: "/work/a" }]);
  });

  it("passes the CLI's own session id so a shared host process tells sessions apart", async () => {
    const asked: unknown[] = [];
    const client = {
      "session.byHost": async (p: unknown) => {
        asked.push(p);
        return { session: null } as never;
      },
    };
    await pendingHookContext({ ...ctxWith(client), cwd: "/work/a", nativeId: "ses_1" });
    expect(asked).toEqual([{ pid: 4242, cwd: "/work/a", nativeId: "ses_1" }]);
  });

  it("takes nothing when the host's session belongs to another CLI", async () => {
    // Grok loads ~/.claude/settings.json, so `conveno hook claude ...` runs inside a Grok session.
    const deliver = vi.fn(async () => ({ messages: [textMessage("for grok")], remaining: 0 }));
    const turnStart = vi.fn(async () => ({}));
    const turnEnd = vi.fn();
    const client = {
      "session.byHost": async () => ({ session: { id: newSessionId(), cli: "grok" } }) as never,
      "message.deliver": deliver,
      "turn.start": turnStart,
      "turn.end": turnEnd,
    } as unknown as ConvenoClient;
    const ctx: HookContext = { client, hostPid: 4242, cli: "claude" };
    expect(await pendingHookContext(ctx)).toBeNull();
    expect(await startTurnContext(ctx)).toBeNull();
    expect(await endTurnContinuation(ctx)).toBeNull();
    expect(await waitForWork(ctx, { listenerId: "listener-1" })).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
    expect(turnStart).not.toHaveBeenCalled();
    expect(turnEnd).not.toHaveBeenCalled();
    // The same session is served when the hook is its own CLI's.
    expect(await pendingHookContext({ ...ctx, cli: "grok" })).toContain("for grok");
  });

  it("is null when no session owns the process", async () => {
    const text = await pendingHookContext(
      ctxWith({ "session.byHost": async () => ({ session: null }) as never }),
    );
    expect(text).toBeNull();
  });

  it("is null when nothing is waiting", async () => {
    const text = await pendingHookContext(
      ctxWith({
        "session.byHost": async () => ({ session: { id: newSessionId() } }) as never,
        "message.deliver": async () => ({ messages: [], remaining: 0 }),
      }),
    );
    expect(text).toBeNull();
  });

  it("is null when the daemon is unreachable", async () => {
    const text = await pendingHookContext(
      ctxWith({
        "session.byHost": async () => {
          throw new Error("no daemon");
        },
      }),
    );
    expect(text).toBeNull();
  });
});

const turn = (over: Partial<TurnDelivery> = {}): TurnDelivery => ({
  messages: [],
  remaining: 0,
  orchestrator: null,
  ...over,
});

describe("startTurnContext", () => {
  it("marks the turn started, then frames what waits", async () => {
    const calls: string[] = [];
    const session = { id: newSessionId() };
    const text = await startTurnContext(
      ctxWith({
        "session.byHost": async () => ({ session }) as never,
        "turn.start": async () => {
          calls.push("start");
          return { session } as never;
        },
        "message.deliver": async () => {
          calls.push("deliver");
          return { messages: [textMessage("queued")], remaining: 0 };
        },
      }),
    );
    expect(calls).toEqual(["start", "deliver"]);
    expect(text).toContain("queued");
  });

  it("still delivers when the daemon is too old for turn.start", async () => {
    const text = await startTurnContext(
      ctxWith({
        "session.byHost": async () => ({ session: { id: newSessionId() } }) as never,
        "turn.start": async () => {
          throw new Error("Method not found");
        },
        "message.deliver": async () => ({ messages: [textMessage("x")], remaining: 0 }),
      }),
    );
    expect(text).toContain("x");
  });
});

describe("endTurnContinuation", () => {
  it("returns the continuation prompt when the daemon hands messages over", async () => {
    const asked: unknown[] = [];
    const text = await endTurnContinuation(
      ctxWith({
        "session.byHost": async () => ({ session: { id: newSessionId() } }) as never,
        "turn.end": async (p) => {
          asked.push(p);
          return turn({ messages: [textMessage("next task")] });
        },
      }),
      { allowContinue: false },
    );
    expect((asked[0] as { allowContinue: boolean }).allowContinue).toBe(false);
    expect(text).toContain("Conveno started this turn");
    expect(text).toContain("next task");
  });

  it("is null with nothing to continue with, or on failure", async () => {
    const none = await endTurnContinuation(
      ctxWith({
        "session.byHost": async () => ({ session: { id: newSessionId() } }) as never,
        "turn.end": async () => turn(),
      }),
    );
    expect(none).toBeNull();
    const broken = await endTurnContinuation(
      ctxWith({
        "session.byHost": async () => {
          throw new Error("no daemon");
        },
      }),
    );
    expect(broken).toBeNull();
  });
});

/** A fake client whose events the test fires by hand. */
function eventClient(wake: (n: number) => TurnDelivery & { superseded: boolean }) {
  let handler: ((e: EventPayload) => void) | undefined;
  let calls = 0;
  const id = newSessionId();
  const client = {
    "session.byHost": async () => ({ session: { id } }) as never,
    "events.subscribe": async () => ({ subscribed: [] }) as never,
    "turn.wake": async () => wake(calls++),
    onEvent: (h: (e: EventPayload) => void) => {
      handler = h;
      return () => {
        handler = undefined;
      };
    },
  } as Partial<ConvenoClient>;
  return {
    client,
    fire: (e: EventPayload) => handler?.(e),
    calls: () => calls,
    subscribed: () => handler !== undefined,
  };
}

describe("maxChars and deadline", () => {
  const session = { id: newSessionId() };

  it("passes the budget to the daemon", async () => {
    const deliver = vi.fn(async (_p: unknown) => ({ messages: [], remaining: 0 }));
    const end = vi.fn(async (_p: unknown) => ({ messages: [], remaining: 0, orchestrator: null }));
    const client = {
      "session.byHost": async () => ({ session }) as never,
      "message.deliver": deliver,
      "turn.start": async () => ({}),
      "turn.end": end,
    } as unknown as ConvenoClient;
    await pendingHookContext(ctxWith(client), { maxChars: 9_000 });
    await startTurnContext(ctxWith(client), { maxChars: 9_000 });
    await endTurnContinuation(ctxWith(client), { maxChars: 9_000 });
    expect(deliver.mock.calls.map((c) => c[0])).toEqual([
      { sessionId: session.id, maxChars: 9_000 },
      { sessionId: session.id, maxChars: 9_000 },
    ]);
    expect(end.mock.calls[0]?.[0]).toEqual({
      sessionId: session.id,
      allowContinue: true,
      maxChars: 9_000,
    });
  });

  it("puts messages handed over after the deadline back and prints nothing", async () => {
    const m = textMessage("late");
    const requeue = vi.fn(async (_p: unknown) => ({ requeued: 1 }));
    let now = 1_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const client = {
        "session.byHost": async () => ({ session }) as never,
        "message.deliver": async () => {
          now = 3_000;
          return { messages: [m], remaining: 0 };
        },
        "message.requeue": requeue,
      } as unknown as ConvenoClient;
      expect(await pendingHookContext(ctxWith(client), { deadline: 2_000 })).toBeNull();
      expect(requeue).toHaveBeenCalledWith({ sessionId: session.id, ids: [m.id] });
    } finally {
      spy.mockRestore();
    }
  });

  it("a late end of turn puts the batch back and records the end without continuing", async () => {
    const m = textMessage("late");
    const requeue = vi.fn(async (_p: unknown) => ({ requeued: 1 }));
    const ends: unknown[] = [];
    let now = 1_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const client = {
        "session.byHost": async () => ({ session }) as never,
        "turn.end": async (p: unknown) => {
          ends.push(p);
          now = 3_000;
          return { messages: ends.length === 1 ? [m] : [], remaining: 0, orchestrator: null };
        },
        "message.requeue": requeue,
      } as unknown as ConvenoClient;
      expect(await endTurnContinuation(ctxWith(client), { deadline: 2_000 })).toBeNull();
      expect(requeue).toHaveBeenCalledWith({ sessionId: session.id, ids: [m.id] });
      expect(ends[1]).toEqual({ sessionId: session.id, allowContinue: false });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the runner's deadline", () => {
  it("wins over a later one the adapter set", async () => {
    const session = { id: newSessionId() };
    const m = textMessage("late");
    const requeue = vi.fn(async (_p: unknown) => ({ requeued: 1 }));
    let now = 1_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const client = {
        "session.byHost": async () => ({ session }) as never,
        "message.deliver": async () => {
          now = 2_500;
          return { messages: [m], remaining: 0 };
        },
        "message.requeue": requeue,
      } as unknown as ConvenoClient;
      const ctx = { ...ctxWith(client), deadline: 2_000 };
      expect(await pendingHookContext(ctx, { deadline: 3_000 })).toBeNull();
      expect(requeue).toHaveBeenCalledWith({ sessionId: session.id, ids: [m.id] });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("waitForWork", () => {
  it("returns at once when work is waiting", async () => {
    const f = eventClient(() => ({
      ...turn({ messages: [textMessage("go")] }),
      superseded: false,
    }));
    const text = await waitForWork(ctxWith(f.client), { listenerId: "listener-a" });
    expect(text).toContain("go");
    expect(f.subscribed()).toBe(false);
  });

  it("asks again when a message event arrives", async () => {
    const f = eventClient((n) => ({
      ...turn(n === 0 ? {} : { messages: [textMessage("arrived")] }),
      superseded: false,
    }));
    const pending = waitForWork(ctxWith(f.client), { pollMs: 60_000 });
    await vi.waitFor(() => expect(f.calls()).toBe(1));
    f.fire({ event: "message.received", data: { message: textMessage("arrived") } });
    expect(await pending).toContain("arrived");
  });

  it("stops quietly when superseded", async () => {
    const f = eventClient(() => ({ ...turn(), superseded: true }));
    expect(await waitForWork(ctxWith(f.client))).toBeNull();
  });

  it("stops when the host CLI exits", async () => {
    const f = eventClient(() => ({ ...turn(), superseded: false }));
    let alive = true;
    const pending = waitForWork(
      { ...ctxWith(f.client), isAlive: () => alive },
      { pollMs: 60_000, hostCheckMs: 5 },
    );
    await vi.waitFor(() => expect(f.calls()).toBe(1));
    alive = false;
    expect(await pending).toBeNull();
  });

  it("stops when the session is gone", async () => {
    const f = eventClient(() => {
      throw new Error("Session is offline");
    });
    expect(await waitForWork(ctxWith(f.client))).toBeNull();
  });

  it("gives up after maxMs", async () => {
    const f = eventClient(() => ({ ...turn(), superseded: false }));
    expect(await waitForWork(ctxWith(f.client), { maxMs: 20, hostCheckMs: 5 })).toBeNull();
  });

  describe("with reconnectMs", () => {
    /**
     * A daemon that stops while the listener waits and comes back knowing the session under a new
     * id (its MCP server registered again). Calls throw while it is down, as the client does.
     */
    function restartingDaemon() {
      const before = newSessionId();
      const after = newSessionId();
      let up = true;
      let restarted = false;
      const down = (): never => {
        throw new Error("Connection to the Conveno daemon closed.");
      };
      const wakes: { sessionId: string; listenerId: string }[] = [];
      const client = {
        "session.byHost": async () =>
          up ? { session: { id: restarted ? after : before } } : down(),
        "events.subscribe": async () => (up ? { subscribed: [] } : down()),
        "turn.wake": async (p: { sessionId: string; listenerId: string }) => {
          if (!up) return down();
          wakes.push(p);
          if (!restarted) {
            up = false;
            return down();
          }
          return { ...turn({ messages: [textMessage("after restart")] }), superseded: false };
        },
        onEvent: () => () => undefined,
      } as unknown as Partial<ConvenoClient>;
      return {
        client,
        after,
        wakes,
        restart: () => {
          up = true;
          restarted = true;
        },
      };
    }

    it("goes on listening after a daemon restart, under the session's new id", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
      try {
        const d = restartingDaemon();
        const pending = waitForWorkBatch(ctxWith(d.client), { reconnectMs: 1_000 });
        await vi.advanceTimersByTimeAsync(2_500);
        d.restart();
        await vi.advanceTimersByTimeAsync(5_000);
        const r = await pending;
        expect(r?.sessionId).toBe(d.after);
        expect(r?.batch.text).toContain("after restart");
        // The same listener id every round: going round again never retires a newer listener.
        expect(new Set(d.wakes.map((w) => w.listenerId)).size).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("still stops when the host exits while the daemon is down", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
      try {
        const d = restartingDaemon();
        let alive = true;
        const pending = waitForWorkBatch(
          { ...ctxWith(d.client), isAlive: () => alive },
          { reconnectMs: 1_000, hostCheckMs: 100 },
        );
        await vi.advanceTimersByTimeAsync(500);
        alive = false;
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await pending).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("returns null on a lost connection without it", async () => {
      const d = restartingDaemon();
      expect(await waitForWorkBatch(ctxWith(d.client))).toBeNull();
    });
  });
});

describe("ownSession without the host pid", () => {
  const session = { id: newSessionId(), cli: "claude" };
  const lazy = (
    bind: (p: Record<string, unknown>) => Promise<unknown>,
    walk = vi.fn(async () => 777 as number | undefined),
  ) => ({
    walk,
    ctx: {
      client: { "session.bind": bind } as unknown as ConvenoClient,
      cli: "claude" as const,
      nativeId: "cc-1",
      turnStart: true,
      ppid: 55,
      resolveHostPid: walk,
    } satisfies HookContext,
  });

  it("does not walk when the daemon answers from the parent pid", async () => {
    const asked: unknown[] = [];
    const { ctx, walk } = lazy(async (p) => {
      asked.push(p);
      return { session };
    });
    expect(await ownSession(ctx)).toBe(session);
    expect(walk).not.toHaveBeenCalled();
    expect(asked).toEqual([{ cli: "claude", nativeId: "cc-1", ppid: 55, turnStart: true }]);
  });

  it("walks once and asks again with the host pid when the daemon says needsHost", async () => {
    const asked: Record<string, unknown>[] = [];
    const { ctx, walk } = lazy(async (p) => {
      asked.push(p);
      return p.hostPid === undefined ? { session: null, needsHost: true } : { session };
    });
    expect(await ownSession(ctx)).toBe(session);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(asked.map((p) => [p.ppid, p.hostPid])).toEqual([
      [55, undefined],
      [undefined, 777],
    ]);
  });

  it("owns nothing when the walk finds no host, and walks when the daemon predates ppid", async () => {
    const none = lazy(
      async () => ({ session: null, needsHost: true }),
      vi.fn(async () => undefined),
    );
    expect(await ownSession(none.ctx)).toBeNull();
    const old = lazy(async (p) => {
      if (p.ppid !== undefined) throw Object.assign(new Error("bad"), { code: -32602 });
      return { session };
    });
    expect(await ownSession(old.ctx)).toBe(session);
    expect(old.walk).toHaveBeenCalledTimes(1);
  });
});

describe("ownSession for a window that names itself", () => {
  const session = { id: newSessionId(), cli: "opencode" };
  const ctx = (client: Record<string, unknown>): HookContext => ({
    client: client as unknown as ConvenoClient,
    cli: "opencode",
    cwd: "/work/a",
    hostPid: 4321,
    windowPid: 4321,
  });

  it("asks the daemon for the window's session, with the conversation when it has one", async () => {
    const asked: unknown[] = [];
    const client = {
      "session.window": async (p: unknown) => {
        asked.push(p);
        return { session };
      },
    };
    expect(await ownSession(ctx(client))).toBe(session);
    expect(await ownSession({ ...ctx(client), nativeId: "ses_1" })).toBe(session);
    expect(asked).toEqual([
      { cli: "opencode", cwd: "/work/a", windowPid: 4321 },
      { cli: "opencode", cwd: "/work/a", windowPid: 4321, nativeId: "ses_1" },
    ]);
  });

  it("owns nothing when the daemon has no session for the window or it is another CLI's", async () => {
    expect(await ownSession(ctx({ "session.window": async () => ({ session: null }) }))).toBeNull();
    expect(
      await ownSession(
        ctx({ "session.window": async () => ({ session: { ...session, cli: "claude" } }) }),
      ),
    ).toBeNull();
  });

  it("falls back to the host pid and the folder for a daemon that cannot tell windows apart", async () => {
    const asked: unknown[] = [];
    const client = {
      "session.window": async () => {
        throw Object.assign(new Error("no"), { code: -32601 });
      },
      "session.byHost": async (p: unknown) => {
        asked.push(p);
        return { session };
      },
    };
    expect(await ownSession(ctx(client))).toBe(session);
    expect(asked).toEqual([{ pid: 4321, cwd: "/work/a" }]);
  });

  it("passes holderOnly on to the conversation bind", async () => {
    const asked: Record<string, unknown>[] = [];
    const client = {
      "session.bind": async (p: Record<string, unknown>) => {
        asked.push(p);
        return { session };
      },
    };
    const c: HookContext = {
      client: client as unknown as ConvenoClient,
      cli: "opencode",
      nativeId: "ses_1",
      hostPid: 9,
      turnStart: true,
      holderOnly: true,
    };
    await ownSession(c);
    expect(asked[0]).toMatchObject({ holderOnly: true, turnStart: true });
  });
});
