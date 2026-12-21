import { randomBytes } from "node:crypto";
import {
  clipUnits,
  FINAL_TEXT_MAX_CHARS,
  NATIVE_ID_MAX,
  RpcErrorCode,
  type Session,
  type TurnOutcome,
} from "@conveno/protocol";
import type { HookContext } from "./adapter.js";
import { formatContinuation, formatHookContext } from "./message-format.js";
import { requeueMessages, type WakeBatch, waitForWake } from "./waker.js";

/** Longest wait between two tries to reach the daemon again (`reconnectMs`). */
const MAX_RECONNECT_MS = 60_000;

/**
 * The pid of the CLI above the hook: the one the context already knows, else the walk up the
 * process tree (`resolveHostPid`, which runs once). Undefined when no session of the CLI is online.
 */
export async function hostPidOf(ctx: HookContext): Promise<number | undefined> {
  if (ctx.hostPid !== undefined) return ctx.hostPid;
  return ctx.resolveHostPid ? await ctx.resolveHostPid() : undefined;
}

/** Is the host CLI still running. True when there is no check or the host is not known. */
export async function hostAlive(ctx: HookContext): Promise<boolean> {
  if (!ctx.isAlive) return true;
  const pid = await hostPidOf(ctx);
  return pid === undefined || ctx.isAlive(pid);
}

/** The daemon cannot take `ppid` (an older one): fall back to the walk. */
const noPpidSupport = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  return code === RpcErrorCode.MethodNotFound || code === RpcErrorCode.InvalidParams;
};

/**
 * The session that owns the hook's host process, when it is a session of the hook's own CLI. Every
 * helper below goes through here before taking messages, so a hook running inside another CLI
 * (which would print a format that CLI discards) never marks anything delivered.
 */
export async function ownSession(ctx: HookContext): Promise<Session | null> {
  // A window that names itself has a session of its own, whatever else shares its host process.
  if (ctx.windowPid !== undefined && ctx.cli !== undefined && ctx.cwd !== undefined) {
    try {
      const { session } = await ctx.client["session.window"]({
        cli: ctx.cli,
        cwd: ctx.cwd,
        windowPid: ctx.windowPid,
        ...(ctx.nativeId === undefined ? {} : { nativeId: ctx.nativeId }),
      });
      return session && session.cli !== ctx.cli ? null : session;
    } catch (e) {
      // A daemon from before `session.window` has one session per folder: go by the host.
      if ((e as { code?: unknown } | null)?.code !== RpcErrorCode.MethodNotFound) throw e;
    }
  }
  // The hook knows its conversation: the daemon binds it to the window's session (a turn start
  // may move the window to it) or says no session owns it. With only the parent pid the daemon
  // answers without a process walk when it can; `needsHost` means walk, then ask again.
  if (ctx.nativeId !== undefined && ctx.cli !== undefined) {
    try {
      const base = {
        cli: ctx.cli,
        nativeId: ctx.nativeId,
        ...(ctx.cwd === undefined ? {} : { cwd: ctx.cwd }),
        turnStart: ctx.turnStart === true,
        ...(ctx.holderOnly === true ? { holderOnly: true } : {}),
        ...(ctx.workspace === undefined ? {} : { workspace: ctx.workspace }),
      };
      let r: { session: Session | null; needsHost?: boolean | undefined } | undefined;
      if (ctx.hostPid === undefined && ctx.ppid !== undefined) {
        try {
          r = await ctx.client["session.bind"]({ ...base, ppid: ctx.ppid });
        } catch (e) {
          if (!noPpidSupport(e)) throw e;
        }
      }
      if (!r || r.needsHost) {
        const hostPid = await hostPidOf(ctx);
        if (hostPid === undefined) return null;
        r = await ctx.client["session.bind"]({ ...base, hostPid });
      }
      const { session } = r;
      return session && session.cli !== ctx.cli ? null : session;
    } catch (e) {
      // A daemon from before `session.bind` still finds sessions by the id.
      if ((e as { code?: unknown } | null)?.code !== RpcErrorCode.MethodNotFound) throw e;
    }
  }
  const pid = await hostPidOf(ctx);
  if (pid === undefined) return null;
  const { session } = await ctx.client["session.byHost"]({
    pid,
    ...(ctx.cwd === undefined ? {} : { cwd: ctx.cwd }),
    ...(ctx.nativeId === undefined ? {} : { nativeId: ctx.nativeId }),
  });
  if (session && ctx.cli !== undefined && session.cli !== ctx.cli) return null;
  return session;
}

/** Options of the helpers that hand a hook messages to print. */
export interface DeliverOptions {
  /**
   * Character budget of the returned text, for a CLI that caps what a hook prints (Claude Code:
   * 10,000). Messages past it stay queued for the next delivery; a first message that alone is
   * over it stays queued and comes back as a cut preview. Default: no budget.
   */
  maxChars?: number;
  /**
   * Epoch ms by which the hook must have its output. Messages the daemon hands over later are put
   * back to queued and nothing is returned, so a hook its runner already gave up on never marks
   * messages delivered that it will not print. Default: no deadline.
   */
  deadline?: number;
  /** Called when no session owns the hook (it ran before its session registered). */
  onNoSession?: () => Promise<void>;
}

const budget = (opts: DeliverOptions): { maxChars?: number } =>
  opts.maxChars === undefined ? {} : { maxChars: opts.maxChars };

/** Past `opts.deadline` or the hook runner's own (`HookContext.deadline`), whichever is first. */
export const late = (ctx: HookContext, opts: DeliverOptions): boolean => {
  const d = Math.min(opts.deadline ?? Infinity, ctx.deadline ?? Infinity);
  return Date.now() > d;
};

/** `message.deliver` for `session`, framed for a hook; null when nothing or too late. */
async function deliverFramed(
  ctx: HookContext,
  session: Session,
  opts: DeliverOptions,
): Promise<string | null> {
  if (late(ctx, opts)) return null;
  const { messages } = await ctx.client["message.deliver"]({
    sessionId: session.id,
    ...budget(opts),
  });
  if (late(ctx, opts)) {
    await requeueMessages(ctx.client, session.id, messages);
    return null;
  }
  const text = formatHookContext(messages);
  return text === "" ? null : text;
}

/**
 * The text a CLI hook adds to the next turn: the messages waiting for the session that owns the
 * hook's host process, framed as data from peers. Null when there is nothing to add, when no
 * session owns the process, or on any failure. It never throws, so a hook can never break the CLI.
 */
export async function pendingHookContext(
  ctx: HookContext,
  opts: DeliverOptions = {},
): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    if (!session) return null;
    return await deliverFramed(ctx, session, opts);
  } catch {
    return null;
  }
}

/**
 * A prompt the user typed starts a turn: the session is busy, and messages it sends start a new
 * chain (0 hops). Then the waiting messages go into the turn as in `pendingHookContext`.
 * Never throws.
 */
export async function startTurnContext(
  ctx: HookContext,
  opts: DeliverOptions = {},
): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    if (!session) {
      await opts.onNoSession?.();
      return null;
    }
    try {
      await ctx.client["turn.start"]({ sessionId: session.id });
    } catch {
      // An older daemon has no turn.start; the messages still go into the turn.
    }
    return await deliverFramed(ctx, session, opts);
  } catch {
    return null;
  }
}

/**
 * How a turn ended, from the CLI's own end-of-turn hook (`turn.end`'s `outcome`, `finalText`,
 * `nativeTurnId`). For a helper, the daemon sends its starter a short "finished" note from it.
 */
export interface TurnReport {
  outcome: TurnOutcome;
  /** The agent's last message of the turn. */
  finalText?: string | undefined;
  /** The CLI's own id for the turn. */
  nativeTurnId?: string | undefined;
}

/** `report` as `turn.end` params: text cut to what the daemon takes, empty fields left out. */
export function reportParams(report: TurnReport | undefined): {
  outcome?: TurnOutcome;
  finalText?: string;
  nativeTurnId?: string;
} {
  if (!report) return {};
  const text = report.finalText;
  const id = report.nativeTurnId;
  return {
    outcome: report.outcome,
    ...(typeof text === "string" && text.trim() !== ""
      ? {
          finalText:
            text.length > FINAL_TEXT_MAX_CHARS ? clipUnits(text, FINAL_TEXT_MAX_CHARS) : text,
        }
      : {}),
    ...(typeof id === "string" && id !== "" && id.length <= NATIVE_ID_MAX
      ? { nativeTurnId: id }
      : {}),
  };
}

/**
 * The person interrupted the turn (Codex's `Interrupt` hook, which runs instead of `Stop`). Records
 * the end without continuing, so the session is idle, and tells the daemon the CLI holds back what
 * a wake handed it until the person continues. Never throws; an older daemon just ends the turn.
 */
export async function interruptedTurn(ctx: HookContext, report?: TurnReport): Promise<void> {
  try {
    const session = await ownSession(ctx);
    if (!session) return;
    await ctx.client["turn.end"]({
      sessionId: session.id,
      allowContinue: false,
      interrupted: true,
      ...reportParams(report ?? { outcome: "interrupted" }),
    });
  } catch {
    // The person is at the keyboard; the next prompt delivers what waits.
  }
}

/**
 * A turn ended. With messages waiting (and the limit not reached), returns the
 * prompt the CLI should continue with. Otherwise records that the session is idle and returns null.
 * `allowContinue: false` only records the end. Past `deadline`, handed messages go back to queued
 * and the end is recorded again without continuing, so the session is idle. Never throws.
 */
export async function endTurnContinuation(
  ctx: HookContext,
  opts: DeliverOptions & {
    allowContinue?: boolean;
    /** Set by the hook that reports the CLI's own end of turn (see `TurnReport`). */
    report?: TurnReport;
    /** The CLI says it is idle and no turn runs (`turn.end`'s `idle`). */
    idle?: boolean;
  } = {},
): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    if (!session) return null;
    const allowContinue = (opts.allowContinue ?? true) && !late(ctx, opts);
    const r = await ctx.client["turn.end"]({
      sessionId: session.id,
      allowContinue,
      ...budget(opts),
      ...reportParams(opts.report),
      ...(opts.idle === true ? { idle: true } : {}),
    });
    if (r.messages.length > 0 && late(ctx, opts)) {
      await requeueMessages(ctx.client, session.id, r.messages);
      await ctx.client["turn.end"]({ sessionId: session.id, allowContinue: false });
      return null;
    }
    const text = formatContinuation(r.messages, r.remaining);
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
  /** Character budget of the batch's text (`WaitForWakeOptions.maxChars`). Default: none. */
  maxChars?: number;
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
  let own = ctx;
  for (;;) {
    try {
      const session = await ownSession(own);
      if (session) return session;
    } catch {
      return "disconnected";
    }
    if (Date.now() + pollMs > until || signal?.aborted) return null;
    if (!(await hostAlive(ctx))) return null;
    // Only the first look may move the window to the conversation; waiting must never take it back.
    if (own.turnStart) own = { ...own, turnStart: false };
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
    if (!(await hostAlive(ctx))) return false;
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
  const { isAlive } = ctx;
  // The host is only needed to see it exit; a listener has no budget to spend on finding it.
  const hostPid = isAlive ? await hostPidOf(ctx) : undefined;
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
  let round = ctx;
  for (;;) {
    const session = await awaitOwnSession(
      round,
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
    if (round.turnStart) round = { ...round, turnStart: false };
    const r = await waitForWake({
      client: ctx.client,
      sessionId: session.id,
      listenerId,
      ...(ctx.nativeId !== undefined ? { nativeId: ctx.nativeId } : {}),
      ...(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
      ...(opts.hostCheckMs !== undefined ? { hostCheckMs: opts.hostCheckMs } : {}),
      ...(deadline !== Infinity ? { maxMs: Math.max(0, deadline - Date.now()) } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts.maxChars !== undefined ? { maxChars: opts.maxChars } : {}),
      ...(isAlive && hostPid !== undefined ? { isHostAlive: () => isAlive(hostPid) } : {}),
    });
    if (r.ok) return { sessionId: session.id, batch: r.batch };
    // A restarted daemon can answer before the session's MCP server registered it again.
    if ((r.reason === "disconnected" || r.reason === "offline") && (await retry())) continue;
    return null;
  }
}
