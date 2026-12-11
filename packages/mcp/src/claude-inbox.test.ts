import type { ConvenoClient, RunWakerOptions, WakeStop } from "@conveno/core";
import {
  deliveryWords,
  type Message,
  newMessageId,
  newSessionId,
  type SessionId,
} from "@conveno/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  HELD_DETAIL,
  INBOX_MAX_CHARS,
  INBOX_MAX_FAILURES,
  type InboxStop,
  type InboxWakerOptions,
  REFUSED_DETAIL,
  startInboxWaker,
} from "./claude-inbox.js";

const msg = (): Message => ({ id: newMessageId() }) as Message;

function fakeClient() {
  const report = vi.fn(async (_p: unknown) => ({ ok: true }));
  const close = vi.fn(async () => undefined);
  const setStatus = vi.fn(async (_p: unknown) => ({}));
  const client = {
    "message.report": report,
    "session.setStatus": setStatus,
    close,
  } as unknown as ConvenoClient;
  return { client, report, setStatus, close };
}

type Loop = NonNullable<InboxWakerOptions["runWaker"]>;

function setup(over: Partial<InboxWakerOptions> & { runWaker: Loop }) {
  const sid = newSessionId();
  const clients: ReturnType<typeof fakeClient>[] = [];
  const stops: InboxStop[] = [];
  const session = vi.fn(async (): Promise<SessionId> => sid);
  const connect = vi.fn(async () => {
    const c = fakeClient();
    clients.push(c);
    return c.client;
  });
  const post = vi.fn<InboxWakerOptions["post"]>(async () => true);
  const onStop = vi.fn((why: InboxStop) => {
    stops.push(why);
  });
  const waker = startInboxWaker({ connect, session, post, onStop, retryMs: 1, ...over });
  return { waker, sid, clients, stops, session, connect, post, onStop };
}

/** A runWaker that runs each script entry in turn: inject some batches, then return a reason. */
const scripted =
  (...rounds: ((o: RunWakerOptions) => Promise<WakeStop>)[]): Loop =>
  async (o) => {
    const next = rounds.shift();
    if (!next) {
      await new Promise<void>((r) =>
        o.signal?.addEventListener("abort", () => r(), { once: true }),
      );
      return "aborted";
    }
    return next(o);
  };

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};

describe("startInboxWaker", () => {
  it("passes the batch to post with a unique msg id and reports a good post as injected", async () => {
    const results: boolean[] = [];
    const m = msg();
    const env = setup({
      runWaker: scripted(async (o) => {
        results.push(await o.inject("hello", [m], {} as never));
        results.push(await o.inject("again", [m], {} as never));
        return "superseded";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
    expect(results).toEqual([true, true]);
    expect(env.post).toHaveBeenCalledTimes(2);
    const ids = env.post.mock.calls.map((c) => c[1]);
    expect(ids[0]).toMatch(new RegExp(`^conveno-${m.id}-[0-9a-f]{12}$`));
    expect(new Set(ids).size).toBe(2);
    expect(env.post.mock.calls[0]?.[0]).toBe("hello");
  });

  it("gives the loop the session, the batch size cap and the retry delay", async () => {
    let seen: RunWakerOptions | undefined;
    const env = setup({
      runWaker: scripted(async (o) => {
        seen = o;
        return "host_exited";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["host_exited"]));
    expect(seen?.sessionId).toBe(env.sid);
    expect(seen?.maxChars).toBe(INBOX_MAX_CHARS);
    expect(seen?.retryMs).toBe(1);
    expect(seen?.client).toBe(env.clients[0]?.client);
  });

  it("waits for ready before connecting, and stops quietly when ready says no", async () => {
    let open: (v: boolean) => void = () => undefined;
    const ready = vi.fn(() => new Promise<boolean>((r) => (open = r)));
    const loop = vi.fn(scripted(async () => "superseded"));
    const env = setup({ ready, runWaker: loop });
    await new Promise((r) => setTimeout(r, 20));
    expect(env.connect).not.toHaveBeenCalled();
    expect(loop).not.toHaveBeenCalled();
    open(false);
    await vi.waitFor(() => expect(env.stops).toEqual(["stopped"]));
    expect(loop).not.toHaveBeenCalled();
  });

  it("runs once ready resolves true", async () => {
    const env = setup({ ready: async () => true, runWaker: scripted(async () => "superseded") });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
  });

  it("returns false from inject on a failed or throwing post, so the batch is requeued", async () => {
    const results: boolean[] = [];
    const env = setup({
      post: vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("x")),
      runWaker: scripted(async (o) => {
        results.push(await o.inject("a", [msg()], {} as never));
        results.push(await o.inject("b", [msg()], {} as never));
        return "superseded";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
    expect(results).toEqual([false, false]);
  });

  it("gives up with 'failed' after INBOX_MAX_FAILURES failures in a row and aborts the loop", async () => {
    let aborted = false;
    const post = vi.fn(async () => false);
    const env = setup({
      post,
      runWaker: scripted(async (o) => {
        for (let i = 0; i < INBOX_MAX_FAILURES; i++) await o.inject("x", [msg()], {} as never);
        aborted = o.signal?.aborted ?? false;
        return "aborted";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["failed"]));
    expect(aborted).toBe(true);
    expect(post).toHaveBeenCalledTimes(INBOX_MAX_FAILURES);
  });

  it("a success resets the failure count", async () => {
    const env = setup({
      post: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false),
      runWaker: scripted(async (o) => {
        for (let i = 0; i < 5; i++) await o.inject("x", [msg()], {} as never);
        return "superseded";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
  });

  it("reports a held batch with its ids, does not requeue it and stops with 'held'", async () => {
    const batch = [msg(), msg()];
    let injected: boolean | undefined;
    const env = setup({
      post: vi.fn(async () => "held" as const),
      runWaker: scripted(async (o) => {
        injected = await o.inject("x", batch, {} as never);
        return "aborted";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["held"]));
    expect(injected).toBe(true);
    expect(env.clients[0]?.report).toHaveBeenCalledWith({
      sessionId: env.sid,
      ids: batch.map((m) => m.id),
      state: "held",
      detail: HELD_DETAIL,
    });
    // Plain words for the person: no setting key, and no full stop to double after "(...)".
    expect(deliveryWords("held", HELD_DETAIL)).toBe(
      "On hold (Claude Code waits for your OK in its window)",
    );
    expect(HELD_DETAIL).not.toMatch(/crossSessionInbound|\.$/);
    // No turn runs, so the session the hand-over marked busy is idle again.
    expect(env.clients[0]?.setStatus).toHaveBeenCalledWith({ sessionId: env.sid, status: "idle" });
  });

  it("reports a refused batch as refused, with its own detail, and sets the session idle", async () => {
    const batch = [msg()];
    const env = setup({
      post: vi.fn(async () => "refused" as const),
      runWaker: scripted(async (o) => {
        await o.inject("x", batch, {} as never);
        return "aborted";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["held"]));
    expect(env.clients[0]?.report).toHaveBeenCalledWith({
      sessionId: env.sid,
      ids: batch.map((m) => m.id),
      state: "refused",
      detail: REFUSED_DETAIL,
    });
    expect(REFUSED_DETAIL).not.toBe(HELD_DETAIL);
    expect(REFUSED_DETAIL).not.toMatch(/crossSessionInbound|\.$/);
    expect(deliveryWords("refused", REFUSED_DETAIL)).toMatch(/^Couldn't deliver \(Claude Code/);
    expect(env.clients[0]?.setStatus).toHaveBeenCalledWith({ sessionId: env.sid, status: "idle" });
  });

  it("asks the loop for text framed for Claude Code's inbox", async () => {
    let seen: boolean | undefined;
    const env = setup({
      runWaker: scripted(async (o) => {
        seen = o.claudeInbox;
        return "superseded";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
    expect(seen).toBe(true);
  });

  it("still stops with 'held' when the report itself fails", async () => {
    const env = setup({
      post: vi.fn(async () => "held" as const),
      connect: async () => {
        const c = fakeClient();
        c.report.mockRejectedValue(new Error("down"));
        return c.client;
      },
      runWaker: scripted(async (o) => {
        await o.inject("x", [msg()], {} as never);
        return "aborted";
      }),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["held"]));
  });

  it("stops with the reason when a newer listener takes over or the host exits", async () => {
    for (const reason of ["superseded", "host_exited"] as const) {
      const env = setup({ runWaker: scripted(async () => reason) });
      await vi.waitFor(() => expect(env.stops).toEqual([reason]));
      await env.waker.stop();
      expect(env.onStop).toHaveBeenCalledTimes(1);
      expect(env.clients[0]?.close).toHaveBeenCalled();
    }
  });

  it("restart() goes round again with a fresh session id", async () => {
    const first = newSessionId();
    const second = newSessionId();
    const ids: SessionId[] = [];
    const session = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second);
    const env = setup({
      session,
      runWaker: async (o) => {
        ids.push(o.sessionId);
        if (ids.length === 1) {
          await new Promise<void>((r) => o.signal?.addEventListener("abort", () => r()));
          return "aborted";
        }
        return "superseded";
      },
    });
    await until(() => ids.length === 1);
    env.waker.restart();
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
    expect(ids).toEqual([first, second]);
    // The same connection is reused.
    expect(env.connect).toHaveBeenCalledTimes(1);
  });

  it("reconnects after offline, timeout or disconnected: closes the client and connects again", async () => {
    const env = setup({
      runWaker: scripted(
        async () => "offline",
        async () => "timeout",
        async () => "disconnected",
        async () => "superseded",
      ),
    });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
    expect(env.connect).toHaveBeenCalledTimes(4);
    for (const c of env.clients) expect(c.close).toHaveBeenCalledTimes(1);
  });

  it("retries when the session or the connection is not available yet", async () => {
    const sid = newSessionId();
    const session = vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValue(sid);
    const c = fakeClient();
    const connect = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(c.client);
    const env = setup({ session, connect, runWaker: scripted(async () => "superseded") });
    await vi.waitFor(() => expect(env.stops).toEqual(["superseded"]));
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("stop() ends a running loop with 'stopped', once, and closes the client", async () => {
    const env = setup({ runWaker: scripted() });
    await until(() => env.clients.length === 1);
    await env.waker.stop();
    await env.waker.stop();
    expect(env.stops).toEqual(["stopped"]);
    expect(env.clients[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("stop() while waiting to retry cuts the wait short", async () => {
    const env = setup({
      retryMs: 60_000,
      runWaker: scripted(async () => "offline"),
    });
    await until(() => env.clients.length === 1 && env.clients[0]?.close.mock.calls.length === 1);
    const t0 = Date.now();
    await env.waker.stop();
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(env.stops).toEqual(["stopped"]);
  });

  it("passes isHostAlive only when given", async () => {
    const seen: (RunWakerOptions["isHostAlive"] | undefined)[] = [];
    const isHostAlive = () => true;
    const a = setup({
      isHostAlive,
      runWaker: scripted(async (o) => {
        seen.push(o.isHostAlive);
        return "superseded";
      }),
    });
    const b = setup({
      runWaker: scripted(async (o) => {
        seen.push(o.isHostAlive);
        return "superseded";
      }),
    });
    await vi.waitFor(() => expect(a.stops.length + b.stops.length).toBe(2));
    expect(seen).toEqual([isHostAlive, undefined]);
  });
});
