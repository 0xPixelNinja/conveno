import { appendFileSync } from "node:fs";
import type { Ancestry, ConvenoClient, HookOutput } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * Time allowed for the hook's own process-table query. Only the fallback runs it: the usual way to
 * find the host CLI is to ask the daemon (`session.hostOf`). When the query fails or runs out, the
 * hook falls back to its direct parent as the host.
 */
export const HOOK_ANCESTRY_TIMEOUT_MS = 1_200;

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
   * Opt-in timing log (env `CONVENO_HOOK_TIMING_LOG`): the file one line per ordinary hook run is
   * appended to. Unset means no clock reads and no file access.
   */
  timingLog?: string;
  /** Milliseconds since this process started, so the line also counts runtime start-up. */
  uptimeMs?: () => number;
};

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
 * `conveno hook <cli> <event>`: reads the CLI's hook JSON on stdin and prints what the adapter
 * returns. Never starts a daemon. A hook that fails or stalls must not hold the CLI up, so an
 * ordinary hook gives up after the context's timeout (2 s), never writes to stderr and exits 0.
 *
 * Listener events (the adapter's `listenEvents`) are the exception: they run in the background,
 * wait without the 2 s budget until a message arrives or their CLI goes away, and may exit 2 with
 * the message on stderr (Claude Code's `asyncRewake`). They stop on their own when the host CLI
 * exits, the session goes offline, or a newer listener replaces them.
 */
/**
 * One line of the timing log: `<iso time> cli=<cli> event=<event> ms=<n> proc_ms=<n> timeout=<yes|no>`.
 * `ms` is the time inside `runHook`; `proc_ms` also counts process start-up (what the CLI's own
 * hook limit sees). `timeout=yes` means the hook ran past its limit and was cut off.
 */
export function timingLine(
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

/** After a timeout, the hook gets this many more timeouts' worth of time to finish recording. */
const FINISH_GRACE_FACTOR = 2;

/** How long before the hook's timeout its messages count as too late to print. */
const DEADLINE_MARGIN_MS = 300;

export async function runHook(ctx: HookCtx, argv: string[]): Promise<number> {
  const [cli, event] = argv;
  const adapter = ctx.adapters.find((a) => a.cli === cli);
  if (!adapter || !event) return 0;
  const listener = adapter.listenEvents?.includes(event) === true;
  // Leave the hook time to print what it took before the runner below gives up on it.
  const deadline = listener ? undefined : Date.now() + ctx.hookTimeoutMs - DEADLINE_MARGIN_MS;

  const t0 = ctx.timingLog && !listener ? Date.now() : undefined;
  let timedOut = false;
  let client: ConvenoClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  // Without a daemon lookup the hook reads the process table itself: start that first so it
  // overlaps with reading stdin and connecting.
  const early = ctx.hostLookup ? undefined : ctx.ancestry(HOOK_ANCESTRY_TIMEOUT_MS);
  const work = (async (): Promise<HookOutput> => {
    const readInput = async (): Promise<unknown> => {
      try {
        const raw = await ctx.readStdin();
        return raw.trim() === "" ? {} : JSON.parse(raw);
      } catch {
        return {};
      }
    };
    const [input, connected] = await Promise.all([
      readInput(),
      ctx.connect(connectOpts(ctx, false)),
    ]);
    client = connected;
    const hostPid = await findHostPid(
      ctx,
      connected,
      adapter.cli,
      () => early ?? ctx.ancestry(HOOK_ANCESTRY_TIMEOUT_MS),
    );
    if (hostPid === undefined) return NOTHING;
    return adapter.hook(event, input, {
      client,
      hostPid,
      cli: adapter.cli,
      isAlive: ctx.isAlive,
      ...(deadline === undefined ? {} : { deadline }),
    });
  })();
  const timeout = listener
    ? new Promise<HookOutput>(() => undefined)
    : new Promise<HookOutput>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(NOTHING);
        }, ctx.hookTimeoutMs);
      });

  let code = 0;
  try {
    const out = await Promise.race([work, timeout]);
    if (out === NOTHING && !listener) {
      // Timed out (or nothing to say). The hook may still be recording the turn's start or end
      // (a slow process query on Windows); cutting it off leaves the session marked busy and
      // unwakeable. Let it finish for a while longer. Its output is dropped, and messages it takes
      // now are past its deadline, so the delivery helpers put them back to queued.
      await Promise.race([
        work.catch(() => undefined),
        new Promise((r) => setTimeout(r, ctx.hookTimeoutMs * FINISH_GRACE_FACTOR)),
      ]);
    }
    if (out.stdout) ctx.out(out.stdout.endsWith("\n") ? out.stdout : `${out.stdout}\n`);
    if (listener && out.stderr) ctx.err(out.stderr.endsWith("\n") ? out.stderr : `${out.stderr}\n`);
    if (listener) code = out.exitCode;
  } catch {
    // no daemon, bad payload, adapter failure: deliver nothing
  } finally {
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
