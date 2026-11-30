import { randomBytes } from "node:crypto";
import type { Session } from "@conveno/protocol";
import type { HookContext } from "./adapter.js";
import { formatContinuation, formatHookContext } from "./message-format.js";

/**
 * The session that owns the hook's host process, when it is a session of the hook's own CLI. Every
 * helper below goes through here before taking messages, so a hook running inside another CLI
 * (which would print a format that CLI discards) never marks anything delivered.
 */
export async function ownSession(ctx: HookContext): Promise<Session | null> {
  const { session } = await ctx.client["session.byHost"]({
    pid: ctx.hostPid,
    ...(ctx.cwd === undefined ? {} : { cwd: ctx.cwd }),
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
 * A turn ended. In auto mode with messages waiting (and the limit not reached), returns the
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
}

const DEFAULT_POLL_MS = 30_000;
const DEFAULT_HOST_CHECK_MS = 2_000;

/**
 * The idle-wake listener. Waits until the daemon hands this session messages through `turn.wake`
 * (auto mode on, guard not tripped, session idle), then returns the prompt to wake the CLI with.
 * Returns null, without waking anything, when: no session owns the host, a newer listener for the
 * same session started, the session went offline or was forgotten, the host CLI exited, the
 * connection to the daemon broke, or `maxMs` passed. Never throws.
 *
 * It reacts to `message.received` and `session.updated` events for its session and also asks
 * every `pollMs`, so a missed event only delays a wake.
 */
export async function waitForWork(
  ctx: HookContext,
  opts: ListenOptions = {},
): Promise<string | null> {
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const hostCheckMs = opts.hostCheckMs ?? DEFAULT_HOST_CHECK_MS;
  const deadline = opts.maxMs === undefined ? Infinity : Date.now() + opts.maxMs;
  const listenerId = opts.listenerId ?? randomBytes(12).toString("base64url");

  let session: Session | null;
  try {
    session = await ownSession(ctx);
  } catch {
    return null;
  }
  if (!session) return null;
  const id = session.id;

  // An event that arrives while `turn.wake` is in flight must not be lost: it sets `dirty`.
  let dirty = false;
  let poke: (() => void) | undefined;
  const nudge = () => {
    dirty = true;
    poke?.();
  };
  const off = ctx.client.onEvent((e) => {
    if (e.event === "message.received") nudge();
    else if (e.event === "session.updated" && e.data.session.id === id) nudge();
  });

  /** Resolves "go" on an event or the poll timer, "stop" when the host exits or time is up. */
  const pause = (): Promise<"go" | "stop"> =>
    new Promise((resolve) => {
      const timers: NodeJS.Timeout[] = [];
      const done = (v: "go" | "stop") => {
        // clearTimeout also clears an interval in Node.
        for (const t of timers) clearTimeout(t);
        poke = undefined;
        resolve(v);
      };
      poke = () => done("go");
      timers.push(
        setTimeout(() => done("go"), Math.min(pollMs, Math.max(0, deadline - Date.now()))),
      );
      timers.push(
        setInterval(() => {
          if (Date.now() >= deadline) done("stop");
          else if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) done("stop");
        }, hostCheckMs),
      );
    });

  try {
    await ctx.client["events.subscribe"]({
      sessionId: id,
      topics: ["message.received", "session.updated"],
    });
    for (;;) {
      if (Date.now() >= deadline) return null;
      if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) return null;
      dirty = false;
      const r = await ctx.client["turn.wake"]({ sessionId: id, listenerId });
      if (r.superseded) return null;
      if (r.messages.length > 0) return formatContinuation(r.messages, r.orchestrator, r.remaining);
      if (dirty) continue;
      if ((await pause()) === "stop") return null;
    }
  } catch {
    return null;
  } finally {
    off();
  }
}
