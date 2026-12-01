import { conversationOf } from "@conveno/adapter-antigravity";
import { type ConvenoClient, runWaker as sharedWaker } from "@conveno/core";
import { type Ctx, connectOpts } from "./ctx.js";

/** The shared waker (`@conveno/core`): waits for messages to a session and hands them to `inject`. */
export type RunWaker = typeof sharedWaker;

export interface SidecarDeps {
  /** Replaces the shared waker, for tests. */
  runWaker?: RunWaker;
  /** How often the sidecar looks for new and gone sessions. */
  pollMs?: number;
  /** Stops the sidecar. Without it the sidecar runs until the process is ended. */
  signal?: AbortSignal;
  /** Where the conversation files live. Default: Conveno's data dir. */
  conversationsBase?: string;
}

/**
 * Send text into an Antigravity conversation as the user: the same as typing it, and it starts a
 * turn even when the conversation is idle. `--as-user` is only allowed for sidecars. Antigravity
 * hands a sidecar `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` (the child inherits them)
 * and `ANTIGRAVITY_AGENTAPI_EXE`, the Antigravity executable itself (`agy.exe` on Windows), whose
 * `agentapi` subcommand sends it: `<exe> agentapi send-message ...`. Without that variable it tries
 * `agentapi`, then `agy agentapi`. On Windows only a real `.exe` is run: a `.cmd`/`.bat` shim would
 * have cmd.exe re-parse the text (command injection), so without one nothing is sent.
 */
export async function sendToConversation(
  ctx: Pick<Ctx, "exec" | "env"> & { platform?: NodeJS.Platform },
  conversationId: string,
  text: string,
): Promise<boolean> {
  const tail = ["send-message", "--as-user", conversationId, text];
  const exe = ctx.env.ANTIGRAVITY_AGENTAPI_EXE;
  const win = (ctx.platform ?? process.platform) === "win32";
  if (win && !(exe && /\.exe$/i.test(exe))) return false;
  const attempts: [string, string[]][] = exe
    ? [[exe, ["agentapi", ...tail]]]
    : [
        ["agentapi", tail],
        ["agy", ["agentapi", ...tail]],
      ];
  for (const [cmd, args] of attempts) {
    try {
      return (await ctx.exec(cmd, args)).code === 0;
    } catch (e) {
      // Only "not found" tries the next way; a timeout may have sent it already.
      if ((e as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") return false;
    }
  }
  return false;
}

interface Running {
  conversationId: string;
  abort: AbortController;
  done: Promise<void>;
}

/**
 * `conveno sidecar antigravity` (hidden): started by Antigravity itself from the sidecar manifest
 * Conveno installs. Runs the shared waker for every online Antigravity session whose conversation
 * the hooks have recorded, and sends each batch into that conversation. Exits when `signal` aborts.
 */
export async function runSidecar(
  ctx: Ctx,
  argv: string[],
  deps: SidecarDeps = {},
): Promise<number> {
  if (argv[0] !== "antigravity") {
    ctx.err("conveno sidecar: the only sidecar is antigravity.\n");
    return 2;
  }
  const runWaker = deps.runWaker ?? sharedWaker;
  const pollMs = deps.pollMs ?? 3_000;
  const signal = deps.signal ?? new AbortController().signal;
  const running = new Map<string, Running>();
  let client: ConvenoClient | undefined;

  const stop = async (id: string): Promise<void> => {
    const r = running.get(id);
    if (!r) return;
    running.delete(id);
    r.abort.abort();
    await r.done.catch(() => undefined);
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });

  while (!signal.aborted) {
    try {
      client ??= await ctx.connect(connectOpts(ctx, false));
      const { sessions } = await client["session.list"]({ cli: "antigravity" });
      const live = new Set<string>();
      for (const s of sessions) {
        if (s.status === "offline") continue;
        const conversationId = await conversationOf(s.id, deps.conversationsBase);
        if (!conversationId) continue;
        live.add(s.id);
        const have = running.get(s.id);
        if (have?.conversationId === conversationId) continue;
        await stop(s.id);
        const abort = new AbortController();
        // One connection per waker: they would overwrite each other's event subscription.
        const c = await ctx.connect(connectOpts(ctx, false));
        const done = runWaker({
          client: c,
          sessionId: s.id,
          signal: abort.signal,
          inject: (text) => sendToConversation(ctx, conversationId, text),
        }).then(
          () => undefined,
          () => undefined,
        );
        // A waker that ends by itself (superseded, session gone) is started again on the next poll.
        void done.then(() => {
          if (running.get(s.id)?.abort === abort) running.delete(s.id);
        });
        running.set(s.id, { conversationId, abort, done });
      }
      for (const id of [...running.keys()]) if (!live.has(id)) await stop(id);
    } catch {
      // The daemon is not up yet or went away: drop the connection and look again.
      await client?.close().catch(() => undefined);
      client = undefined;
      for (const id of [...running.keys()]) await stop(id);
    }
    await sleep(pollMs);
  }
  for (const id of [...running.keys()]) await stop(id);
  await client?.close().catch(() => undefined);
  return 0;
}
