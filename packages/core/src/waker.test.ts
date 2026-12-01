import {
  type EventPayload,
  type Message,
  newSessionId,
  RpcErrorCode,
  type TurnDelivery,
} from "@conveno/protocol";
import { describe, expect, it, vi } from "vitest";
import type { ConvenoClient } from "./client.js";
import { ConvenoError } from "./errors.js";
import { requeueEntries } from "./mailbox.js";
import { NOT_FROM_USER_NOTICE } from "./message-format.js";
import { textMessage } from "./test-utils.js";
import { runWaker, waitForWake } from "./waker.js";

type Wake = TurnDelivery & { superseded: boolean };
const idle = (over: Partial<Wake> = {}): Wake => ({
  messages: [],
  remaining: 0,
  orchestrator: null,
  superseded: false,
  ...over,
});

/**
 * A fake daemon: `turn.wake` answers from `wake` (called with the attempt number), events are
 * fired by hand, and requeues are recorded.
 */
function fakeDaemon(wake: (n: number) => Wake | Promise<Wake>) {
  let handler: ((e: EventPayload) => void) | undefined;
  let calls = 0;
  const requeued: string[][] = [];
  const listenerIds = new Set<string>();
  const sessionId = newSessionId();
  const client = {
    "events.subscribe": async () => ({ subscribed: [] }),
    "turn.wake": async (p: { listenerId: string }) => {
      listenerIds.add(p.listenerId);
      return wake(calls++);
    },
    "message.requeue": async (p: { ids: string[] }) => {
      requeued.push(p.ids);
      return { requeued: p.ids.length };
    },
    onEvent: (h: (e: EventPayload) => void) => {
      handler = h;
      return () => {
        handler = undefined;
      };
    },
  } as unknown as ConvenoClient;
  return {
    client,
    sessionId,
    requeued,
    listenerIds,
    calls: () => calls,
    fire: (e: EventPayload) => handler?.(e),
    listening: () => handler !== undefined,
  };
}

const arrived = (m: Message): EventPayload => ({ event: "message.received", data: { message: m } });

describe("waitForWake", () => {
  it("returns the batch framed as a turn Conveno started", async () => {
    const m = textMessage("build it");
    const f = fakeDaemon(() => idle({ messages: [m], remaining: 2 }));
    const r = await waitForWake({ client: f.client, sessionId: f.sessionId });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.batch.messages).toEqual([m]);
    expect(r.batch.remaining).toBe(2);
    expect(r.batch.text).toContain("Conveno started this turn");
    expect(r.batch.text).toContain("2 more wait");
    expect(r.batch.text).toContain(NOT_FROM_USER_NOTICE);
    expect(f.listening()).toBe(false);
  });

  it("asks again on an event, without waiting for the poll", async () => {
    const m = textMessage("arrived");
    const f = fakeDaemon((n) => idle(n === 0 ? {} : { messages: [m] }));
    const pending = waitForWake({ client: f.client, sessionId: f.sessionId, pollMs: 3_600_000 });
    await vi.waitFor(() => expect(f.calls()).toBe(1));
    f.fire(arrived(m));
    const r = await pending;
    expect(r.ok && r.batch.messages).toEqual([m]);
  });

  it("does not lose an event that arrives while turn.wake is in flight", async () => {
    const m = textMessage("raced");
    let fire: (() => void) | undefined;
    const f = fakeDaemon((n) => {
      if (n === 0) {
        fire?.();
        return idle();
      }
      return idle({ messages: [m] });
    });
    fire = () => f.fire(arrived(m));
    const r = await waitForWake({ client: f.client, sessionId: f.sessionId, pollMs: 3_600_000 });
    expect(r.ok).toBe(true);
    expect(f.calls()).toBe(2);
  });

  it("says why it stopped", async () => {
    const sup = fakeDaemon(() => idle({ superseded: true }));
    expect(await waitForWake({ client: sup.client, sessionId: sup.sessionId })).toEqual({
      ok: false,
      reason: "superseded",
    });

    const gone = fakeDaemon(() => {
      throw new ConvenoError(RpcErrorCode.NotFound, "offline");
    });
    expect(await waitForWake({ client: gone.client, sessionId: gone.sessionId })).toEqual({
      ok: false,
      reason: "offline",
    });

    const broken = fakeDaemon(() => {
      throw new Error("socket closed");
    });
    expect(await waitForWake({ client: broken.client, sessionId: broken.sessionId })).toEqual({
      ok: false,
      reason: "disconnected",
    });

    const ac = new AbortController();
    const quiet = fakeDaemon(() => idle());
    const pending = waitForWake({
      client: quiet.client,
      sessionId: quiet.sessionId,
      signal: ac.signal,
    });
    await vi.waitFor(() => expect(quiet.calls()).toBe(1));
    ac.abort();
    expect(await pending).toEqual({ ok: false, reason: "aborted" });

    let alive = true;
    const host = fakeDaemon(() => idle());
    const hostPending = waitForWake({
      client: host.client,
      sessionId: host.sessionId,
      isHostAlive: () => alive,
      hostCheckMs: 1,
    });
    await vi.waitFor(() => expect(host.calls()).toBe(1));
    alive = false;
    expect(await hostPending).toEqual({ ok: false, reason: "host_exited" });

    const late = fakeDaemon(() => idle());
    expect(await waitForWake({ client: late.client, sessionId: late.sessionId, maxMs: 0 })).toEqual(
      { ok: false, reason: "timeout" },
    );
  });
});

describe("runWaker", () => {
  it("injects each batch and keeps one listener id", async () => {
    const batches = [[textMessage("one")], [textMessage("two")]];
    const ac = new AbortController();
    const f = fakeDaemon((n) => idle({ messages: batches[n] ?? [] }));
    const injected: string[] = [];
    const stop = runWaker({
      client: f.client,
      sessionId: f.sessionId,
      signal: ac.signal,
      pollMs: 3_600_000,
      inject: async (text, _messages, batch) => {
        expect(batch.text).toBe(text);
        injected.push(text);
        if (injected.length === 2) ac.abort();
        return true;
      },
    });
    expect(await stop).toBe("aborted");
    expect(injected[0]).toContain("one");
    expect(injected[1]).toContain("two");
    expect(f.listenerIds.size).toBe(1);
    expect(f.requeued).toEqual([]);
  });

  it("requeues a batch it could not inject, then tries again", async () => {
    const m = textMessage("retry me");
    const ac = new AbortController();
    const f = fakeDaemon(() => idle({ messages: [m] }));
    const seen: boolean[] = [];
    let attempts = 0;
    const stop = runWaker({
      client: f.client,
      sessionId: f.sessionId,
      signal: ac.signal,
      retryMs: 1,
      inject: async () => {
        attempts++;
        if (attempts === 1) return false;
        if (attempts === 2) throw new Error("CLI busy");
        ac.abort();
        return true;
      },
      onBatch: (_b, ok) => seen.push(ok),
    });
    expect(await stop).toBe("aborted");
    expect(f.requeued).toEqual([[m.id], [m.id]]);
    expect(seen).toEqual([false, false, true]);
  });

  it("retries after a lost connection and stops for good when the session is gone", async () => {
    const f = fakeDaemon((n) => {
      if (n < 2) throw new Error("socket closed");
      throw new ConvenoError(RpcErrorCode.NotFound, "offline");
    });
    expect(
      await runWaker({
        client: f.client,
        sessionId: f.sessionId,
        retryMs: 1,
        inject: async () => true,
      }),
    ).toBe("offline");
    expect(f.calls()).toBe(3);
  });

  it("stops when superseded or when the host exits", async () => {
    const sup = fakeDaemon(() => idle({ superseded: true }));
    expect(
      await runWaker({ client: sup.client, sessionId: sup.sessionId, inject: async () => true }),
    ).toBe("superseded");
    const host = fakeDaemon(() => idle({ messages: [textMessage("x")] }));
    expect(
      await runWaker({
        client: host.client,
        sessionId: host.sessionId,
        isHostAlive: () => false,
        inject: async () => true,
      }),
    ).toBe("host_exited");
  });
});

describe("requeueEntries", () => {
  it("moves delivered entries back to queued and leaves the rest", () => {
    const [a, b, c] = [textMessage("a"), textMessage("b"), textMessage("c")];
    const entries = [
      { message: a, state: "delivered" as const, queuedAt: "t0", deliveredAt: "t1" },
      { message: b, state: "read" as const, queuedAt: "t0", deliveredAt: "t1", readAt: "t2" },
      { message: c, state: "queued" as const, queuedAt: "t0" },
    ];
    const r = requeueEntries(entries, [a.id, b.id, c.id]);
    expect(r.changed).toEqual([{ message: a, state: "queued", queuedAt: "t0" }]);
    expect(r.entries.map((e) => e.state)).toEqual(["queued", "read", "queued"]);
  });
});
