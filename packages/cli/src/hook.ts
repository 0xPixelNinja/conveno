import {
  type ConvenoClient,
  type HookOutput,
  isPermissionHook,
  PERMISSION_HOOK_BUDGET_MS,
} from "@conveno/core";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * Time allowed for the one process-table query behind the host pid. It runs beside reading
 * stdin and connecting, so it fits well inside the 2 s hook budget. When it fails or runs out, the
 * hook falls back to its direct parent as the host.
 */
export const HOOK_ANCESTRY_TIMEOUT_MS = 1_200;

const NOTHING: HookOutput = { stdout: "", exitCode: 0 };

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
export async function runHook(ctx: Ctx, argv: string[]): Promise<number> {
  const [cli, event] = argv;
  const adapter = ctx.adapters.find((a) => a.cli === cli);
  if (!adapter || !event) return 0;
  const listener = adapter.listenEvents?.includes(event) === true;

  let client: ConvenoClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  // Start the process-table query first so it overlaps with reading stdin and connecting.
  const ancestry = ctx.ancestry(HOOK_ANCESTRY_TIMEOUT_MS);
  const work = (async (): Promise<HookOutput> => {
    let input: unknown = {};
    try {
      const raw = await ctx.readStdin();
      if (raw.trim() !== "") input = JSON.parse(raw);
    } catch {
      input = {};
    }
    client = await ctx.connect(connectOpts(ctx, false));
    const { hostPid } = await ancestry;
    if (hostPid === undefined) return NOTHING;
    return adapter.hook(event, input, { client, hostPid, cli: adapter.cli, isAlive: ctx.isAlive });
  })();
  // A permission request may wait for the orchestrator; every other hook keeps the short budget.
  const budget = isPermissionHook(cli, event)
    ? (ctx.permissionHookTimeoutMs ?? PERMISSION_HOOK_BUDGET_MS)
    : ctx.hookTimeoutMs;
  const timeout = listener
    ? new Promise<HookOutput>(() => undefined)
    : new Promise<HookOutput>((resolve) => {
        timer = setTimeout(() => resolve(NOTHING), budget);
      });

  let code = 0;
  try {
    const out = await Promise.race([work, timeout]);
    if (out.stdout) ctx.out(out.stdout.endsWith("\n") ? out.stdout : `${out.stdout}\n`);
    if (listener && out.stderr) ctx.err(out.stderr.endsWith("\n") ? out.stderr : `${out.stderr}\n`);
    if (listener) code = out.exitCode;
  } catch {
    // no daemon, bad payload, adapter failure: deliver nothing
  } finally {
    if (timer) clearTimeout(timer);
    work.catch(() => undefined);
    await Promise.race([
      client?.close().catch(() => undefined),
      new Promise((r) => setTimeout(r, 100)),
    ]);
  }
  return code;
}
