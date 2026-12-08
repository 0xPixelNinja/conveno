import { execFile } from "node:child_process";
import { RELAY_SUBCOMMAND } from "@conveno/adapter-antigravity";
import { type ConvenoClient, runWaker as sharedWaker, type WakeStop } from "@conveno/core";
import type { Session } from "@conveno/protocol";
import { watchConversation } from "./agy-watch.js";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * `conveno agy-relay` (hidden): the idle wake for Antigravity. The agent starts it as a background
 * `run_command` (the Conveno relay rule and the Stop hook ask it to), so it inherits what agy gives
 * the agent's own shell: `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_AGENTAPI_EXE` (agy itself) and
 * the language server's address and CSRF token. It runs the shared waker for the Conveno session
 * whose native id is that conversation (the hooks set it), and sends each batch with
 * `<agy> agentapi send-message <conversation id> <text>`, which starts a turn in an idle
 * conversation (seen live on agy 1.5.21, Windows, and 1.5.25, Linux: woken within about two
 * seconds, repeatedly, while the relay keeps running as a background task).
 *
 * `send-message` answers exit 0 and echoes any recipient id, even one no conversation has (agy
 * 1.5.25, checked live), so a send alone never proves the conversation exists. The relay asks
 * `agentapi get-conversation-metadata <id>` first (exit 1 with `NotFound` for an unknown id) and
 * checks that the reply names the conversation it was sent to.
 *
 * agy tells the agent when a background command prints or ends, so the relay prints nothing while
 * it works and one `[conveno]` line when it ends.
 */

/** The shared waker of `@conveno/core`. */
export type RunWaker = typeof sharedWaker;

export interface AgyRelayDeps {
  /** Replaces the shared waker, for tests. */
  runWaker?: RunWaker;
  /** Stops the relay. Without it, SIGINT and SIGTERM do. */
  signal?: AbortSignal;
  /** How often to look for the session while it is not there yet. Default 3 s. */
  pollMs?: number;
  /** How long to look for the session before giving up. Default 10 minutes. */
  findMs?: number;
  /** First wait after a failed connection; doubles up to 60 s. Default 2 s. */
  retryMs?: number;
  /** Replaces the process runner of `agentapi`, for tests. */
  run?: SendRun;
  /** Replaces the reader of agy's log (permission prompts, cancelled turns), for tests. */
  watch?: typeof watchConversation;
}

/**
 * How a run of `agentapi` ended. `sent`: exit 0. `failed`: it could not start or exited non-zero.
 * `unknown`: it was killed at the time limit, after agy may already have acted.
 */
export type SendResult = "sent" | "failed" | "unknown";
/** How a run ended, and what it printed on stdout. */
export interface RunOutput {
  result: SendResult;
  stdout: string;
}
export type SendRun = (file: string, args: string[], timeoutMs: number) => Promise<RunOutput>;

/**
 * Time limit of one `agentapi send-message`. It normally answers within about a second; the limit
 * only stops a hung run. It is long so a slow send that succeeds is not taken for a failure.
 */
export const SEND_TIMEOUT_MS = 120_000;

/** Time limit of `agentapi get-conversation-metadata`, a local lookup. */
export const LOOKUP_TIMEOUT_MS = 15_000;

/** Runs the file directly, never through a shell, so every argument stays one argument. */
export const runSend: SendRun = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: "utf8" },
      (err, stdout) => {
        const out = typeof stdout === "string" ? stdout : "";
        if (!err) return resolve({ result: "sent", stdout: out });
        // Killed by the time limit (or for too much output): it ran, and may have sent.
        const killed = (err as { killed?: boolean }).killed;
        resolve({ result: killed ? "unknown" : "failed", stdout: out });
      },
    );
  });

/** The JSON object agy printed, or undefined. */
function parseReply(stdout: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(stdout);
    return v !== null && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when a `send-message` reply says the text went to `conversationId`: no `error`, and
 * `response.sendMessage.recipientId` is that id. A reply that is not JSON is taken at its exit
 * code, so a future agy that prints something else still delivers.
 */
export function replyNamesRecipient(stdout: string, conversationId: string): boolean {
  const reply = parseReply(stdout);
  if (reply === undefined) return true;
  if (reply.error !== undefined && reply.error !== "") return false;
  const response = reply.response as { sendMessage?: { recipientId?: unknown } } | undefined;
  return response?.sendMessage?.recipientId === conversationId;
}

/**
 * Does agy know this conversation: `agentapi get-conversation-metadata <id>`. False only when agy
 * answered that it was not found; undefined when the lookup failed some other way.
 */
export async function conversationKnown(
  io: { platform: NodeJS.Platform; run?: SendRun },
  exe: string,
  conversationId: string,
): Promise<boolean | undefined> {
  if (io.platform === "win32" && !/\.exe$/i.test(exe)) return undefined;
  try {
    const r = await (io.run ?? runSend)(
      exe,
      ["agentapi", "get-conversation-metadata", conversationId],
      LOOKUP_TIMEOUT_MS,
    );
    if (r.result === "sent") return true;
    if (r.result === "failed" && /NotFound|not[ _]found/i.test(r.stdout)) return false;
    return undefined;
  } catch {
    return undefined;
  }
}

// Conversation ids are UUIDs; the value becomes an argument of agy.
const UUID = /^[0-9a-fA-F-]{8,64}$/;

/**
 * Longest text sent as one argument. A Windows command line holds 32767 characters; a longer batch
 * is announced in one line and read with the inbox tool, where the messages stay.
 */
export const MAX_TEXT_CHARS = 16_000;

export function relayText(text: string, count: number): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `[conveno] ${count} message${count === 1 ? "" : "s"} arrived through Conveno, too long to show here. Conveno started this turn; the user did not type it. Read them with the inbox tool (unread_only false).`;
}

/**
 * Run `<agy> agentapi send-message <conversation> <text>`. The executable is run directly, never
 * through a shell, so the text stays one argument; on Windows only a real `.exe` is run, because a
 * `.cmd` or `.bat` shim would have cmd.exe parse the text. False when no turn started, or when the
 * reply names another recipient or an error. A send killed at the time limit counts as sent, so the
 * waker does not requeue messages agy may already have taken and send them twice (they stay
 * readable with the inbox tool).
 */
export async function sendToConversation(
  io: { platform: NodeJS.Platform; run?: SendRun },
  exe: string,
  conversationId: string,
  text: string,
): Promise<boolean> {
  return (await sendOutcome(io, exe, conversationId, text)) !== "failed";
}

/**
 * How a send went: `sent` (agy took it for this conversation), `failed` (no turn started) or
 * `unknown` (killed at the time limit, so agy may have taken it).
 */
export async function sendOutcome(
  io: { platform: NodeJS.Platform; run?: SendRun },
  exe: string,
  conversationId: string,
  text: string,
): Promise<SendResult> {
  if (io.platform === "win32" && !/\.exe$/i.test(exe)) return "failed";
  try {
    const r = await (io.run ?? runSend)(
      exe,
      ["agentapi", "send-message", conversationId, text],
      SEND_TIMEOUT_MS,
    );
    if (r.result !== "sent") return r.result;
    return replyNamesRecipient(r.stdout, conversationId) ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Tells the daemon that agy may or may not have these messages: a send that was cut off. They are
 * then never sent again by themselves, and stay readable with the inbox tool. Best effort: an older
 * daemon has no `message.report`.
 */
async function reportUnknown(client: ConvenoClient, sessionId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 100) {
    await client["message.report"]({
      sessionId,
      ids: ids.slice(i, i + 100),
      state: "unknown",
      detail: "Antigravity did not answer in time.",
    } as never).catch(() => undefined);
  }
}

const END: Partial<Record<WakeStop | "no_session" | "one_shot" | "gone", string>> = {
  superseded: "another relay for this conversation took over. Do not start it again.",
  no_session:
    "no Conveno session belongs to this conversation (is the conveno MCP server on?). Do not start it again.",
  one_shot: "this agy run is one-shot (agy -p), so nothing can wake it. Do not start it again.",
  gone: "Antigravity does not know this conversation. Do not start it again.",
};

/** agy's one-shot flags: `-p` and its aliases `--print` and `--prompt` (agy docs cli/headless). */
const ONE_SHOT = /^(?:-p|--print|--prompt)(?:=|$)/;

/** True when an ancestor of this process is a one-shot `agy -p` run. */
async function underOneShotAgy(ctx: Ctx): Promise<boolean> {
  const a = await ctx.ancestry(2_000).catch(() => undefined);
  return (a?.entries ?? []).some((e) => {
    const words = Array.from((e.command ?? "").matchAll(/"([^"]*)"|(\S+)/g)).map(
      (m) => m[1] ?? m[2] ?? "",
    );
    const exe = (words[0] ?? "").split(/[\\/]/).pop()?.toLowerCase();
    return (exe === "agy" || exe === "agy.exe") && words.slice(1).some((w) => ONE_SHOT.test(w));
  });
}

export async function runAgyRelay(
  ctx: Ctx,
  argv: string[],
  deps: AgyRelayDeps = {},
): Promise<number> {
  const end = (why: string, code = 0): number => {
    ctx.out(`[conveno] ${RELAY_SUBCOMMAND} ended: ${why}\n`);
    return code;
  };
  // An ACP worker's turns are driven by its host; a relay there only costs a permission request.
  if (ctx.env.CONVENO_ACP_WORKER === "1") return 0;
  if (argv.length > 0) return end("it takes no arguments.", 2);
  const conversationId = ctx.env.ANTIGRAVITY_CONVERSATION_ID;
  const exe = ctx.env.ANTIGRAVITY_AGENTAPI_EXE;
  if (!conversationId || !UUID.test(conversationId) || !exe) {
    return end("it only runs inside an Antigravity agent's command. Nothing to do.");
  }
  if (ctx.platform === "win32" && !/\.exe$/i.test(exe)) {
    return end("ANTIGRAVITY_AGENTAPI_EXE is not an .exe. Do not start it again.");
  }
  if (await underOneShotAgy(ctx)) return end(END.one_shot as string);
  const io = { platform: ctx.platform, ...(deps.run ? { run: deps.run } : {}) };
  if ((await conversationKnown(io, exe, conversationId)) === false) return end(END.gone as string);

  const controller = new AbortController();
  const signal = controller.signal;
  const stop = () => controller.abort();
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) stop();
  const signals = deps.signal ? [] : (["SIGINT", "SIGTERM"] as const);
  for (const s of signals) process.once(s, stop);

  const runWaker = deps.runWaker ?? sharedWaker;
  const pollMs = deps.pollMs ?? 3_000;
  const findMs = deps.findMs ?? 600_000;
  const retryBase = deps.retryMs ?? 2_000;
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

  let client: ConvenoClient | undefined;
  let gone = false;
  let retry = retryBase;
  let looking = Date.now();
  try {
    while (!signal.aborted) {
      let session: Session | undefined;
      let c: ConvenoClient;
      try {
        c = client ??= await ctx.connect(connectOpts(ctx, false));
        const { sessions } = await c["session.list"]({ cli: "antigravity" });
        session = sessions.find((s) => s.nativeId === conversationId && s.status !== "offline");
        retry = retryBase;
      } catch {
        // The daemon is down or restarting: wait, quietly, and connect again.
        await client?.close().catch(() => undefined);
        client = undefined;
        await sleep(retry);
        retry = Math.min(retry * 2, 60_000);
        continue;
      }
      if (!session) {
        if (Date.now() - looking > findMs) return end(END.no_session as string);
        await sleep(pollMs);
        continue;
      }
      const hostPid = session.hostPid;
      const sessionId = session.id;
      // Besides waking: a permission prompt in the window is a need, and a cancelled turn (agy runs
      // no hook for one) ends. Both come from agy's log, for this conversation only.
      const watchCtl = new AbortController();
      const stopWatch = () => watchCtl.abort();
      signal.addEventListener("abort", stopWatch, { once: true });
      const appDataDir = ctx.env.ANTIGRAVITY_APP_DATA_DIR;
      const watching = appDataDir
        ? (deps.watch ?? watchConversation)({
            client: c,
            sessionId,
            conversationId,
            appDataDir,
            signal: watchCtl.signal,
          }).catch(() => undefined)
        : Promise.resolve();
      const reason = await runWaker({
        client: c,
        sessionId: session.id,
        signal,
        // A conversation switch moves the session; the relay of the old one is then superseded.
        nativeId: conversationId,
        ...(hostPid ? { isHostAlive: () => ctx.isAlive(hostPid) } : {}),
        inject: async (text, messages) => {
          // A conversation agy no longer knows takes nothing: keep the messages and stop.
          if ((await conversationKnown(io, exe, conversationId)) === false) {
            gone = true;
            controller.abort();
            return false;
          }
          const r = await sendOutcome(io, exe, conversationId, relayText(text, messages.length));
          if (r === "unknown") {
            await reportUnknown(
              c,
              sessionId,
              messages.map((m) => m.id),
            );
          }
          return r !== "failed";
        },
      });
      watchCtl.abort();
      signal.removeEventListener("abort", stopWatch);
      await watching;
      if (gone) return end(END.gone as string);
      if (reason === "aborted" || reason === "host_exited") return 0;
      if (reason === "superseded") return end(END.superseded as string);
      // offline, timeout: the session went away; look for it again (agy may register it anew).
      looking = Date.now();
    }
    return 0;
  } finally {
    deps.signal?.removeEventListener("abort", stop);
    for (const s of signals) process.off(s, stop);
    await client?.close().catch(() => undefined);
  }
}
