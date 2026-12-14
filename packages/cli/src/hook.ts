import { appendFileSync } from "node:fs";
import { basename } from "node:path";
import {
  type Ancestry,
  appendHookLog,
  type ConvenoClient,
  dropTurnEnd,
  type HookOutput,
  hookLogLine,
  spoolTurnEnd,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * Time allowed for the hook's own process-table query. Only the fallback runs it: the usual way to
 * find the host CLI is to ask the daemon (`session.hostOf`). When the query fails or runs out, the
 * hook falls back to its direct parent as the host.
 */
const HOOK_ANCESTRY_TIMEOUT_MS = 1_200;

const NOTHING: HookOutput = { stdout: "", exitCode: 0 };

/** What `runHook` needs from the context, so the hook entry can build it without the rest. */
export type HookCtx = Pick<
  Ctx,
  | "adapters"
  | "dataDir"
  | "socketPath"
  | "daemonEntry"
  | "readStdin"
  | "connect"
  | "ancestry"
  | "hostLookup"
  | "isAlive"
  | "out"
  | "err"
  | "hookTimeoutMs"
> & {
  /**
   * Starts `conveno <args>` in the background, detached from this hook (the adapter's
   * `HookContext.startBackground`). Unset where a hook cannot leave a process behind.
   */
  startBackground?: (args: string[]) => void | Promise<void>;
  /**
   * Opt-in timing log (env `CONVENO_HOOK_TIMING_LOG`): the file one line per ordinary hook run is
   * appended to. Unset means no clock reads and no file access.
   */
  timingLog?: string;
  /**
   * The file one line per hook is appended to (`<data dir>/logs/hooks.log`): which event ran, for
   * which conversation, which session it resolved to and what came of it. Never message text.
   * Unset: nothing is logged. `conveno hook` sets it unless `CONVENO_HOOK_LOG=0`.
   */
  hookLog?: string;
  /** Milliseconds since this process started, so the line also counts runtime start-up. */
  uptimeMs?: () => number;
  /** How long a listener waits for the daemon to come up. Default `LISTENER_CONNECT_WAIT_MS`. */
  listenerConnectWaitMs?: number;
};

/**
 * How long a listener hook waits for the daemon when none is running yet. The first window after
 * login (or after the daemon stopped) runs its start hook before its MCP server has started the
 * daemon; without this wait nothing would listen until the first turn ends.
 */
const LISTENER_CONNECT_WAIT_MS = 60_000;

/** Connects, retrying with backoff (capped at 2 s) until `waitMs` has passed. */
async function connectWithRetry(ctx: HookCtx, waitMs: number): Promise<ConvenoClient> {
  const until = Date.now() + waitMs;
  let delay = 100;
  for (;;) {
    try {
      return await ctx.connect(connectOpts(ctx, false));
    } catch (e) {
      const left = until - Date.now();
      // Held stopped: nothing will start the daemon, so there is nothing to wait for.
      if (left <= 0 || (e as { kind?: unknown } | null)?.kind === "stopped") throw e;
      await new Promise((r) => setTimeout(r, Math.min(delay, left)));
      delay = Math.min(delay * 2, 2_000);
    }
  }
}

/**
 * The pid of the CLI that runs this hook, or undefined when there is nothing to deliver to.
 * The daemon walks the process chain (it keeps a warm query helper on Windows) and answers at once
 * when no session of this CLI is online, so the hook reads no process table in either case. When
 * the daemon cannot answer (an older daemon, a table it may not read), the hook reads the table
 * itself, as it always did, and `complete: false` keeps the direct-parent fallback.
 */
async function findHostPid(
  ctx: HookCtx,
  client: ConvenoClient,
  cli: CliKind,
  local: () => Promise<Ancestry>,
): Promise<number | undefined> {
  if (ctx.hostLookup) {
    const { ppid, launcherPaths } = ctx.hostLookup;
    const r = await client["session.hostOf"]({ cli, ppid, launcherPaths }).catch(() => undefined);
    if (r && !r.online) return undefined;
    if (r?.complete) return r.hostPid;
  }
  return (await local()).hostPid;
}

/**
 * One line of the timing log: `<iso time> cli=<cli> event=<event> ms=<n> proc_ms=<n> timeout=<yes|no>`.
 * `ms` is the time inside `runHook`; `proc_ms` also counts process start-up (what the CLI's own
 * hook limit sees). `timeout=yes` means the hook ran past its limit and was cut off.
 */
function timingLine(
  cli: string,
  event: string,
  ms: number,
  procMs: number | undefined,
  timedOut: boolean,
): string {
  return `${new Date().toISOString()} cli=${cli} event=${event} ms=${ms}${
    procMs === undefined ? "" : ` proc_ms=${procMs}`
  } timeout=${timedOut ? "yes" : "no"}\n`;
}

/** What a hook did, read off the calls it made, for the hook log. */
interface HookTrace {
  session?: string;
  delivered: number;
  turn?: "busy" | "idle";
  /** The daemon took a turn end that carried the CLI's outcome. */
  ended?: boolean;
  error?: string;
}

/**
 * The client with its answers noted in `trace`: the session a lookup resolved to, the messages
 * handed over, the turn state recorded. The hook sees the same client.
 */
function traced(
  client: ConvenoClient,
  trace: HookTrace,
  /** The turn spool file this hook wrote: a `turn.end` with an outcome names it, so the daemon drops it. */
  spool?: Promise<string | undefined>,
): ConvenoClient {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      // Only the daemon's methods (`session.bind`, ...): `onEvent` and `close` stay as they are.
      if (typeof prop !== "string" || !prop.includes(".") || typeof value !== "function") {
        return value;
      }
      return async (...args: unknown[]) => {
        let r: unknown;
        const first = args[0] as { outcome?: unknown } | undefined;
        if (prop === "turn.end" && spool && first?.outcome !== undefined) {
          const file = await spool;
          if (file !== undefined) args = [{ ...first, spool: basename(file) }, ...args.slice(1)];
        }
        try {
          r = await value.apply(target, args);
        } catch (e) {
          const code = (e as { code?: unknown } | null)?.code;
          trace.error = `error ${typeof code === "number" || typeof code === "string" ? code : "unknown"}`;
          throw e;
        }
        const out = r as { session?: { name?: string } | null; messages?: unknown[] } | undefined;
        const count = Array.isArray(out?.messages) ? out.messages.length : 0;
        if ((prop === "session.bind" || prop === "session.byHost") && out?.session?.name) {
          trace.session = out.session.name;
        } else if (prop === "turn.start") {
          trace.turn = "busy";
        } else if (prop === "turn.end") {
          if ((args[0] as { outcome?: unknown } | undefined)?.outcome !== undefined) {
            trace.ended = true;
          }
          trace.delivered += count;
          trace.turn = count > 0 ? "busy" : "idle";
        } else if (prop === "message.deliver" || prop === "turn.wake") {
          trace.delivered += count;
        }
        return r;
      };
    },
  });
}

/** The CLI's own conversation id in a hook's input, whichever way that CLI spells it. */
function conversationIn(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const o = input as Record<string, unknown>;
  for (const key of ["session_id", "sessionId", "sessionID", "conversationId"]) {
    const v = o[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return undefined;
}

/** After a timeout, the hook gets this many more timeouts' worth of time to finish recording. */
const FINISH_GRACE_FACTOR = 2;

/**
 * Every CLI kills a hook 5 s after it starts (`HOOK_TIMEOUT_SECONDS` in each adapter). The budget
 * and the finish grace together stay under this, so the process ends by itself with its outcome
 * logged instead of being killed mid-write. The rest is left for process start-up.
 */
export const HOOK_TOTAL_MAX_MS = 4_800;

/** How long a timed-out hook may keep running to record its turn: capped so budget + grace fits. */
export const finishGraceMs = (timeoutMs: number): number =>
  Math.max(0, Math.min(timeoutMs * FINISH_GRACE_FACTOR, HOOK_TOTAL_MAX_MS - timeoutMs));

/** How long before the hook's timeout its messages count as too late to print. */
const DEADLINE_MARGIN_MS = 300;

/**
 * `conveno hook <cli> <event>`: reads the CLI's hook JSON on stdin and prints what the adapter
 * returns. Never starts a daemon (a listener waits up to a minute for one to start). A hook that fails or stalls must not hold the CLI up, so an
 * ordinary hook gives up after the context's timeout (2 s), never writes to stderr and exits 0.
 *
 * Listener events (the adapter's `listenEvents`) are the exception: they run in the background,
 * wait without the 2 s budget until a message arrives or their CLI goes away, and may exit 2 with
 * the message on stderr (Claude Code's `asyncRewake`). They stop on their own when the host CLI
 * exits, the session goes offline, or a newer listener replaces them.
 */
export async function runHook(ctx: HookCtx, argv: string[]): Promise<number> {
  const [cli, event] = argv;
  const adapter = ctx.adapters.find((a) => a.cli === cli);
  if (!adapter || !event) return 0;
  const listener = adapter.listenEvents?.includes(event) === true;
  // Waits for the person (the adapter's `waitEvents`): no budget either, but a plain hook otherwise.
  const unbounded = listener || adapter.waitEvents?.includes(event) === true;
  // Leave the hook time to print what it took before the runner below gives up on it.
  const budgetMs = adapter.hookBudgetMs?.(event) ?? ctx.hookTimeoutMs;
  const deadline = unbounded ? undefined : Date.now() + budgetMs - DEADLINE_MARGIN_MS;

  const started = Date.now();
  const t0 = ctx.timingLog && !unbounded ? started : undefined;
  const trace: HookTrace = { delivered: 0 };
  let conversation: string | undefined;
  let timedOut = false;
  let workDone = false;
  let hostMs: number | undefined;
  let hostResolved = false;
  let hostMissing = false;
  let client: ConvenoClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  // Without a daemon lookup the hook reads the process table itself: start that first so it
  // overlaps with reading stdin and connecting.
  let early = ctx.hostLookup ? undefined : ctx.ancestry(HOOK_ANCESTRY_TIMEOUT_MS);
  const work = (async (): Promise<HookOutput> => {
    const readInput = async (): Promise<unknown> => {
      try {
        // A byte order mark (a Windows tool writing the input) would make the JSON unreadable.
        const raw = (await ctx.readStdin()).replace(/^\uFEFF/, "");
        return raw.trim() === "" ? {} : JSON.parse(raw);
      } catch {
        return {};
      }
    };
    const pendingInput = readInput();
    // A turn end is kept on disk before the daemon is asked: if the daemon is frozen, restarting or
    // slower than this hook's budget, the daemon takes it from the spool when it answers again.
    const spooled = pendingInput.then((input) => {
      try {
        const note = adapter.turnEnd?.(event, input);
        return note ? spoolTurnEnd(ctx.dataDir, adapter.cli, note) : undefined;
      } catch {
        return undefined;
      }
    });
    const [input, connected] = await Promise.all([
      pendingInput,

      // A listener waits for a daemon that is not up yet; every other hook tries once.
      (listener
        ? connectWithRetry(ctx, ctx.listenerConnectWaitMs ?? LISTENER_CONNECT_WAIT_MS)
        : ctx.connect(connectOpts(ctx, false))
      ).catch(async (e: unknown) => {
        // No daemon yet: only what must not wait for it runs, then the hook ends as before.
        await adapter
          .hookWithoutDaemon?.(event, await pendingInput, {
            ...(ctx.startBackground ? { startBackground: ctx.startBackground } : {}),
          })
          .catch(() => {});
        throw e;
      }),
    ]);
    client = traced(connected, trace, spooled);
    if (ctx.hookLog) conversation = conversationIn(input);
    let hostPid: Promise<number | undefined> | undefined;
    // The walk up to the host CLI, paid only when an adapter (or the daemon's `needsHost`) asks.
    const resolveHostPid = (): Promise<number | undefined> => {
      hostPid ??= (async () => {
        const t = Date.now();
        try {
          const pid = await findHostPid(
            ctx,
            connected,
            adapter.cli,
            () => early ?? ctx.ancestry(HOOK_ANCESTRY_TIMEOUT_MS),
          );
          // Keep only a found pid. "No host" can be an answer from before the session's MCP server
          // registered, so a long-running listener that asked early asks again later.
          if (pid === undefined) {
            hostMissing = true;
            hostPid = undefined;
            early = undefined;
          }
          return pid;
        } finally {
          hostMs = Date.now() - t;
          hostResolved = true;
        }
      })();
      return hostPid;
    };
    const out = await adapter.hook(event, input, {
      client: client as ConvenoClient,
      resolveHostPid,
      ...(ctx.hostLookup ? { ppid: ctx.hostLookup.ppid } : {}),
      cli: adapter.cli,
      isAlive: ctx.isAlive,
      ...(ctx.startBackground ? { startBackground: ctx.startBackground } : {}),
      ...(deadline === undefined ? {} : { deadline }),
    });
    // No session of this CLI is online: let the adapter note the event (a prompt before its
    // session registered).
    if (hostResolved && hostMissing)
      await adapter.hookWithoutSession?.(event, input).catch(() => {});
    // The daemon has the turn end: the spool copy would only post it again.
    if (trace.ended) {
      const file = await spooled;
      if (file !== undefined) dropTurnEnd(file);
    }
    return out;
  })();
  work.then(
    () => {
      workDone = true;
    },
    () => {
      workDone = true;
    },
  );
  const timeout = unbounded
    ? new Promise<HookOutput>(() => undefined)
    : new Promise<HookOutput>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(NOTHING);
        }, budgetMs);
      });

  let code = 0;
  try {
    const out = await Promise.race([work, timeout]);
    if (out === NOTHING && !unbounded) {
      // Timed out (or nothing to say). The hook may still be recording the turn's start or end
      // (a slow process query on Windows); cutting it off leaves the session marked busy and
      // unwakeable. Let it finish for a while longer. Its output is dropped, and messages it takes
      // now are past its deadline, so the delivery helpers put them back to queued.
      await Promise.race([
        work.catch(() => undefined),
        new Promise((r) => setTimeout(r, finishGraceMs(budgetMs))),
      ]);
    }
    if (out.stdout) ctx.out(out.stdout.endsWith("\n") ? out.stdout : `${out.stdout}\n`);
    if (listener && out.stderr) ctx.err(out.stderr.endsWith("\n") ? out.stderr : `${out.stderr}\n`);
    if (listener) code = out.exitCode;
  } catch {
    // no daemon, bad payload, adapter failure: deliver nothing
  } finally {
    if (ctx.hookLog) {
      // What the hook really did, even when it ran past its budget: `idle late` means the turn
      // end landed after the CLI stopped waiting; `timeout` means the work never finished.
      const done =
        trace.error ??
        (trace.delivered > 0 ? `delivered ${trace.delivered}` : (trace.turn ?? "nothing"));
      const result = timedOut ? (workDone ? `${done} late` : "timeout") : done;
      appendHookLog(
        ctx.hookLog,
        hookLogLine({
          cli: adapter.cli,
          event,
          conversationId: conversation,
          session: trace.session,
          result,
          hostMs,
          ms: Date.now() - started,
        }),
      );
    }
    if (t0 !== undefined && ctx.timingLog) {
      const up = ctx.uptimeMs?.();
      try {
        appendFileSync(
          ctx.timingLog,
          timingLine(
            adapter.cli,
            event,
            Date.now() - t0,
            up === undefined ? undefined : Math.round(up),
            timedOut,
          ),
        );
      } catch {
        // A log that cannot be written must never change how a hook behaves.
      }
    }
    if (timer) clearTimeout(timer);
    work.catch(() => undefined);
    await Promise.race([
      client?.close().catch(() => undefined),
      new Promise((r) => setTimeout(r, 100)),
    ]);
  }
  return code;
}
