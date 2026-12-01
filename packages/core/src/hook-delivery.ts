import type { Session } from "@conveno/protocol";
import type { HookContext } from "./adapter.js";
import { formatContinuation, formatHookContext } from "./message-format.js";
import { type WakeBatch, waitForWake } from "./waker.js";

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
}

const DEFAULT_REGISTER_POLL_MS = 1_000;

/**
 * The idle-wake listener of a hook. Waits until the daemon hands this session messages through
 * `turn.wake` (guard not tripped, session idle), then returns the prompt to wake the CLI with.
 * Returns null, without waking anything, when: no session owns the host, a newer listener for the
 * same session started, the session went offline or was forgotten, the host CLI exited, the
 * connection to the daemon broke, or `maxMs` passed. Never throws. See `waitForWake`.
 */
export async function waitForWork(
  ctx: HookContext,
  opts: ListenOptions = {},
): Promise<string | null> {
  const r = await waitForWorkBatch(ctx, opts);
  return r === null ? null : r.batch.text;
}

/** The session that owns the host, looking again until `waitMs` passes. Null on failure. */
async function awaitOwnSession(
  ctx: HookContext,
  waitMs: number,
  pollMs: number,
  signal?: AbortSignal,
): Promise<Session | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const session = await ownSession(ctx);
      if (session) return session;
    } catch {
      return null;
    }
    if (Date.now() + pollMs > until || signal?.aborted) return null;
    if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) return null;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** `waitForWork`, returning the whole batch and its session (for a requeue). */
export async function waitForWorkBatch(
  ctx: HookContext,
  opts: ListenOptions = {},
): Promise<{ sessionId: Session["id"]; batch: WakeBatch } | null> {
  const session = await awaitOwnSession(
    ctx,
    opts.registerWaitMs ?? 0,
    opts.registerPollMs ?? DEFAULT_REGISTER_POLL_MS,
    opts.signal,
  );
  if (!session) return null;
  const { isAlive, hostPid } = ctx;
  const r = await waitForWake({
    client: ctx.client,
    sessionId: session.id,
    ...(opts.listenerId !== undefined ? { listenerId: opts.listenerId } : {}),
    ...(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
    ...(opts.hostCheckMs !== undefined ? { hostCheckMs: opts.hostCheckMs } : {}),
    ...(opts.maxMs !== undefined ? { maxMs: opts.maxMs } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(isAlive ? { isHostAlive: () => isAlive(hostPid) } : {}),
  });
  return r.ok ? { sessionId: session.id, batch: r.batch } : null;
}
