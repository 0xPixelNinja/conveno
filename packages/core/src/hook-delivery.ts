import { randomBytes } from "node:crypto";
import type { Session } from "@conveno/protocol";
import type { HookContext } from "./adapter.js";
import { formatContinuation, formatHookContext } from "./message-format.js";
import { type WakeBatch, waitForWake } from "./waker.js";

/** Longest wait between two tries to reach the daemon again (`reconnectMs`). */
const MAX_RECONNECT_MS = 60_000;

/**
 * The session that owns the hook's host process, when it is a session of the hook's own CLI. Every
 * helper below goes through here before taking messages, so a hook running inside another CLI
 * (which would print a format that CLI discards) never marks anything delivered.
 */
export async function ownSession(ctx: HookContext): Promise<Session | null> {
  const { session } = await ctx.client["session.byHost"]({
    pid: ctx.hostPid,
    ...(ctx.cwd === undefined ? {} : { cwd: ctx.cwd }),
    ...(ctx.nativeId === undefined ? {} : { nativeId: ctx.nativeId }),
  });
  if (session && ctx.cli !== undefined && session.cli !== ctx.cli) return null;
  return session;
}

/**
 * The text a CLI hook adds to the next turn: the messages waiting for the session that owns the
 * hook's host process, framed as data from peers. Null when there is nothing to add, when no
 * session owns the process, or on any failure. It never throws, so a hook can never break the CLI.
 */
export async function pendingHookContext(ctx: HookContext): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    if (!session) return null;
    const { messages } = await ctx.client["message.deliver"]({ sessionId: session.id });
    const text = formatHookContext(messages);
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

/**
 * A prompt the user typed starts a turn: the session is busy, and messages it sends start a new
 * chain (0 hops). Then the waiting messages go into the turn as in `pendingHookContext`.
 * Never throws.
 */
export async function startTurnContext(ctx: HookContext): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    if (!session) return null;
    try {
      await ctx.client["turn.start"]({ sessionId: session.id });
    } catch {
      // An older daemon has no turn.start; the messages still go into the turn.
    }
    const { messages } = await ctx.client["message.deliver"]({ sessionId: session.id });
    const text = formatHookContext(messages);
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

/**
 * A turn ended. With messages waiting (and the limit not reached), returns the
 * prompt the CLI should continue with. Otherwise records that the session is idle and returns null.
 * `allowContinue: false` only records the end. Never throws.
 */
export async function endTurnContinuation(
  ctx: HookContext,
  opts: { allowContinue?: boolean } = {},
): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    if (!session) return null;
    const r = await ctx.client["turn.end"]({
      sessionId: session.id,
      allowContinue: opts.allowContinue ?? true,
    });
    const text = formatContinuation(r.messages, r.orchestrator, r.remaining);
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

export interface ListenOptions {
  /** Ask the daemon again this often even without an event. Default 30 s. */
  pollMs?: number;
  /** Check that the host CLI still runs this often. Default 2 s. */
  hostCheckMs?: number;
  /** Give up after this long. Default: no limit (the CLI's own hook timeout applies). */
  maxMs?: number;
  /** Fixed listener id, for tests. */
  listenerId?: string;
  /** Stop waiting when this fires. */
  signal?: AbortSignal;
  /**
   * When no session owns the host yet, look again for this long: a listener armed as the CLI
   * starts can run before the CLI's MCP server registered the session. Default 0 (look once).
   */
  registerWaitMs?: number;
  /** How often to look while waiting for the session. Default 1 s. */
  registerPollMs?: number;
  /**
   * When set, a lost daemon connection (or a session the daemon calls offline, as right after it
   * restarted) does not end the wait: the listener tries again after this many ms (doubling up to
   * 60 s), finds its session again (`registerWaitMs` applies again, and a restarted daemon may know
   * it under a new id) and keeps listening, like `runWaker`. It still stops when the host CLI
   * exits, when no session turns up, on `signal` or after `maxMs`. Default: unset, a lost
   * connection returns null.
   */
  reconnectMs?: number;
}

const DEFAULT_REGISTER_POLL_MS = 1_000;

/**
 * The idle-wake listener of a hook. Waits until the daemon hands this session messages through
 * `turn.wake` (guard not tripped, session idle), then returns the prompt to wake the CLI with.
 * Returns null, without waking anything, when: no session owns the host, a newer listener for the
 * same session started, the session went offline or was forgotten, the host CLI exited, the
 * connection to the daemon broke (unless `reconnectMs` is set), or `maxMs` passed. Never throws.
 * See `waitForWake`.
 */
export async function waitForWork(
  ctx: HookContext,
  opts: ListenOptions = {},
): Promise<string | null> {
  const r = await waitForWorkBatch(ctx, opts);
  return r === null ? null : r.batch.text;
}

/**
 * The session that owns the host, looking again until `waitMs` passes. Null when none turns up,
 * "disconnected" when the daemon could not be asked.
 */
async function awaitOwnSession(
  ctx: HookContext,
  waitMs: number,
  pollMs: number,
  signal?: AbortSignal,
): Promise<Session | null | "disconnected"> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const session = await ownSession(ctx);
      if (session) return session;
    } catch {
      return "disconnected";
    }
    if (Date.now() + pollMs > until || signal?.aborted) return null;
    if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) return null;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Sleep `ms`, checking every `stepMs` that the host still runs and the wait may go on. False when
 * the listener must stop instead.
 */
async function pauseWhileAlive(
  ctx: HookContext,
  ms: number,
  stepMs: number,
  deadline: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const until = Math.min(Date.now() + ms, deadline);
  for (;;) {
    if (signal?.aborted || Date.now() >= deadline) return false;
    if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) return false;
    const left = until - Date.now();
    if (left <= 0) return true;
    await new Promise((r) => setTimeout(r, Math.min(left, stepMs)));
  }
}

/** `waitForWork`, returning the whole batch and its session (for a requeue). */
export async function waitForWorkBatch(
  ctx: HookContext,
  opts: ListenOptions = {},
): Promise<{ sessionId: Session["id"]; batch: WakeBatch } | null> {
  const deadline = opts.maxMs === undefined ? Infinity : Date.now() + opts.maxMs;
  const { isAlive, hostPid } = ctx;
  // One id for every round, so going round again never replaces a newer listener of the session.
  const listenerId = opts.listenerId ?? randomBytes(12).toString("base64url");
  let delay = opts.reconnectMs;
  /** After a lost connection: wait, then go round again. False when the listener must stop. */
  const retry = async (): Promise<boolean> => {
    if (delay === undefined) return false;
    const ok = await pauseWhileAlive(ctx, delay, opts.hostCheckMs ?? 2_000, deadline, opts.signal);
    delay = Math.min(delay * 2, Math.max(opts.reconnectMs ?? 0, MAX_RECONNECT_MS));
    return ok;
  };
  for (;;) {
    const session = await awaitOwnSession(
      ctx,
      opts.registerWaitMs ?? 0,
      opts.registerPollMs ?? DEFAULT_REGISTER_POLL_MS,
      opts.signal,
    );
    if (session === "disconnected") {
      if (await retry()) continue;
      return null;
    }
    if (!session) return null;
    delay = opts.reconnectMs;
    const r = await waitForWake({
      client: ctx.client,
      sessionId: session.id,
      listenerId,
      ...(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
      ...(opts.hostCheckMs !== undefined ? { hostCheckMs: opts.hostCheckMs } : {}),
      ...(deadline !== Infinity ? { maxMs: Math.max(0, deadline - Date.now()) } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(isAlive ? { isHostAlive: () => isAlive(hostPid) } : {}),
    });
    if (r.ok) return { sessionId: session.id, batch: r.batch };
    // A restarted daemon can answer before the session's MCP server registered it again.
    if ((r.reason === "disconnected" || r.reason === "offline") && (await retry())) continue;
    return null;
  }
}
