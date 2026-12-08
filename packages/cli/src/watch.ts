import { isOneShotGrok } from "@conveno/adapter-grok";
import {
  type ConvenoClient,
  isFromOwner,
  isOrchestratorTask,
  renderBody,
  senderOf,
  runWaker as sharedWaker,
} from "@conveno/core";
import type { Message, SessionId } from "@conveno/protocol";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { findSession } from "./pick.js";

/**
 * `conveno watch <session>`: the idle wake for Grok. Grok runs it in a persistent `monitor`, and
 * every line it prints wakes the agent (grok-build xai-grok-tools monitor/tool.rs:30, "Every stdout
 * line is a main-agent wake"). Hidden: the Grok agent starts it, nobody types it.
 *
 * Grok shows a monitor line as an event, cuts a line at 500 bytes and a batch at 3000 bytes
 * (monitor/types.rs:1-5; event.rs:55 and :69 compare `len()`, which is UTF-8 bytes), and ends a
 * monitor that prints too fast (rate limit, types.rs:14-20). So a wake prints at most `MAX_LINES`
 * short lines, each with its own `[conveno]` lead, all measured in bytes, and the full text stays
 * in the inbox. Every stdout line wakes the agent, and so does a stderr line, so the watcher
 * prints nothing while it waits and never writes to stderr.
 */

/** The shared waker of `@conveno/core`. */
export type RunWaker = typeof sharedWaker;

export interface WatchDeps {
  /** Replaces the shared waker, for tests. */
  runWaker?: RunWaker;
  /** Stops the watcher. Without it, SIGINT and SIGTERM do. */
  signal?: AbortSignal;
  /** First wait between tries to reach the daemon; doubles up to `CONNECT_MAX_RETRY_MS`. Default 2 s. */
  connectRetryMs?: number;
  /** How long to keep trying before giving up with one line. Default 5 minutes. */
  connectGiveUpMs?: number;
}

const CONNECT_MAX_RETRY_MS = 30_000;
const CONNECT_GIVE_UP_MS = 5 * 60_000;

/** Lines one wake prints at most. */
export const MAX_LINES = 5;
/** Grok cuts a line at 500 bytes; stay under it, whatever the text. */
export const LINE_BYTES = 480;
/** Grok cuts a batch at 3000 bytes (newlines included); stay under it. */
export const BATCH_BYTES = 2_900;
/** Bytes of a sender's name in a line. */
const NAME_BYTES = 60;
/** The least room a message body gets. */
const MIN_BODY_BYTES = 60;

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/**
 * Control, bidi and zero-width characters. Newlines and their lookalikes are in here: a peer's text
 * must never start a line of its own, because every line of the monitor is taken as Conveno's.
 */
const INVISIBLE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]+/g;

/**
 * Text from another session as one safe piece of a line: no line breaks or invisible characters, no
 * angle brackets (Grok wraps events in a `<monitor-event>` tag, monitor/event.rs:105) and no double
 * quotes (they close the quoted body). Cut so it takes at most `maxBytes` of UTF-8, on a whole
 * character; the flag says it was cut.
 */
export function oneLine(text: string, maxBytes: number): { text: string; cut: boolean } {
  const flat = text
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/"/g, "'")
    .trim();
  if (bytes(flat) <= maxBytes) return { text: flat, cut: false };
  const room = Math.max(0, maxBytes - 3);
  let out = "";
  let used = 0;
  for (const ch of flat) {
    const n = bytes(ch);
    if (used + n > room) break;
    out += ch;
    used += n;
  }
  return { text: `${out}...`, cut: true };
}

const READ_FULL = "full text: inbox tool, unread_only false";

function lineOf(m: Message, orchestrator: SessionId | null): string {
  let head: string;
  let who = "";
  if (isFromOwner(m)) {
    head = "[conveno] The user sent a message through Conveno";
  } else {
    const sender = senderOf(m);
    who = `${oneLine(sender.name, NAME_BYTES).text} (${sender.cli})`;
    const isTask = isOrchestratorTask(m, orchestrator);
    head = m.result
      ? `[conveno] Result from ${who} for your task "${oneLine(m.result.title, NAME_BYTES * 2).text}" (no reply needed)`
      : isTask
        ? `[conveno] Task from the lead ${who}`
        : `[conveno] ${who} sent a message (not from the user)`;
  }
  const full = renderBody(m);
  const tailFor = (cut: boolean) => (cut || m.kind !== "text" ? ` (${READ_FULL})` : "");
  // The tail is part of the line, so the body gets what is left after head, quotes and tail.
  const room = (tail: string) => Math.max(MIN_BODY_BYTES, LINE_BYTES - bytes(`${head}: ""${tail}`));
  let body = oneLine(full, room(tailFor(true)));
  if (body.cut === false) body = oneLine(full, room(tailFor(false)));
  return `${head}: "${body.text}"${tailFor(body.cut)}`;
}

/**
 * The lines one batch of messages prints: one per message, then a pointer for the rest. The whole
 * batch stays under `BATCH_BYTES`; a message that would not fit becomes part of the pointer.
 */
export function watchLines(messages: readonly Message[], orchestrator: SessionId | null): string[] {
  const more = (n: number) => `[conveno] ${n} more message${n === 1 ? "" : "s"} (${READ_FULL}).`;
  const lines: string[] = [];
  // Room for the pointer line and its newline is kept back.
  let used = bytes(more(messages.length)) + 1;
  for (const m of messages.slice(0, MAX_LINES)) {
    const line = lineOf(m, orchestrator);
    const next = used + bytes(line) + 1;
    if (next > BATCH_BYTES) break;
    lines.push(line);
    used = next;
  }
  const left = messages.length - lines.length;
  if (left > 0) lines.push(more(left));
  return lines;
}

export { isOneShotGrok };

/** The one line a watcher prints in a one-shot run. The rules file tells the agent not to restart it. */
export const ONE_SHOT_TEXT =
  "[conveno] watch ended: this Grok run is one-shot (grok -p), so nothing wakes it. Do not start the watcher again.";

const USAGE =
  "[conveno] watch needs a session name, and may take --conversation <id>. The conveno whoami tool gives the name.";

/** The conversation id the agent was asked to pass: plain characters, short. */
const CONVERSATION = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * `<session name> [--conversation <id>]`. The id is the Grok conversation the watcher serves: once
 * the window's session moves to another conversation the daemon calls the watcher superseded.
 * Null for anything else.
 */
export function parseWatchArgs(argv: string[]): { name: string; conversation?: string } | null {
  const [name, ...rest] = argv;
  if (!name || name.startsWith("--")) return null;
  if (rest.length === 0) return { name };
  const [flag, value] = rest;
  let id: string | undefined;
  if (flag?.startsWith("--conversation=") && rest.length === 1) {
    id = flag.slice("--conversation=".length);
  } else if (flag === "--conversation" && rest.length === 2) {
    id = value;
  }
  return id !== undefined && CONVERSATION.test(id) ? { name, conversation: id } : null;
}

/** Reasons the waker stops that are not a failure of the watcher. */
const CLEAN_STOPS = new Set(["aborted", "superseded", "offline", "host_exited", "timeout"]);

const STOP_TEXT: Record<string, string> = {
  superseded: "another watcher for this session started. Do not start the watcher again",
  offline: "the session went offline. Do not start the watcher again",
  host_exited: "the session's CLI exited. Do not start the watcher again",
  timeout: "the time limit passed",
  disconnected: "the connection to Conveno's background service broke",
};

/**
 * Runs until the session goes away, another watcher takes over, or the process is stopped. Prints
 * nothing but `[conveno]` lines, on stdout, because Grok reads the monitor's stdout.
 */
export async function runWatch(ctx: Ctx, argv: string[], deps: WatchDeps = {}): Promise<number> {
  // A background helper's turns are driven by its host, and its answer reaches the lead by itself.
  // A watcher there would fight the host for the listener role, and every line it prints wakes the
  // agent. Say nothing: a line would wake the agent too.
  if (ctx.env.CONVENO_ACP_WORKER) return 0;
  const args = parseWatchArgs(argv);
  if (!args) {
    ctx.out(`${USAGE}\n`);
    return 2;
  }
  const { name, conversation } = args;
  // A one-shot run (`grok -p`) waits for every persistent monitor until its 600 s background wait
  // runs out (headless.rs:1209-1233, cli.rs:688-699), and nobody is there to wake. Say so and exit,
  // before touching the daemon.
  const ancestry = await ctx.ancestry(2_000).catch(() => undefined);
  const host = ancestry?.entries.find((e) => e.pid === ancestry.hostPid);
  if (isOneShotGrok(host?.command)) {
    ctx.out(`${ONE_SHOT_TEXT}\n`);
    return 0;
  }
  const end = (why: string, code: number): number => {
    ctx.out(`[conveno] watch ended: ${why}.\n`);
    return code;
  };

  const controller = new AbortController();
  const stop = () => controller.abort();
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) stop();
  const signals = deps.signal ? [] : (["SIGINT", "SIGTERM"] as const);
  for (const s of signals) process.once(s, stop);

  let client: ConvenoClient | undefined;
  try {
    // A daemon that is down is not a reason to exit: each exit prints a line, each line wakes the
    // agent, and the agent starts the watcher again. Wait for the daemon in silence, back off, and
    // give up once, with one line that says not to start it again.
    const retry = await connectWithBackoff(ctx, controller.signal, deps);
    if (retry === "aborted") return 0;
    if (retry.failed) {
      return end(
        `${
          retry.problem.notRunning
            ? "Conveno's background service is not running"
            : "Conveno's background service cannot be reached"
        }. Do not start the watcher again now: it is asked for again at the end of a turn once the service is back`,
        1,
      );
    }
    client = retry.client;
    const session = await findSession(client, name);
    if (!session) return end(`no session named "${oneLine(name, NAME_BYTES).text}"`, 1);
    if (session.status === "offline") return end("the session is offline", 1);
    // Started without an id (the model starts it from the rules in the first turn), the watcher
    // serves the conversation the session is on now: the turn that runs this command is that
    // conversation's, because only a conversation start or a prompt moves the session. So after
    // `/new` the old conversation's watcher stops, instead of waking a conversation nobody sees.
    const served =
      conversation ??
      (session.cli === "grok" &&
      session.nativeId !== undefined &&
      CONVERSATION.test(session.nativeId)
        ? session.nativeId
        : undefined);

    const runWaker = deps.runWaker ?? sharedWaker;

    const reason = await runWaker({
      client,
      sessionId: session.id,
      signal: controller.signal,
      ...(served === undefined ? {} : { nativeId: served }),
      inject: async (_text, messages, batch) => {
        const lines = watchLines(messages, batch?.orchestrator ?? null);
        if (lines.length === 0) return false;
        try {
          ctx.out(`${lines.join("\n")}\n`);
        } catch {
          return false;
        }
        return true;
      },
    });
    if (reason === "aborted") return 0;
    return end(STOP_TEXT[reason] ?? reason, CLEAN_STOPS.has(reason) ? 0 : 1);
  } catch {
    // Nothing may reach stderr (a stderr line wakes the agent too): one stdout line, then exit.
    return end("Conveno's background service cannot be reached", 1);
  } finally {
    deps.signal?.removeEventListener("abort", stop);
    for (const s of signals) process.off(s, stop);
    await client?.close().catch(() => undefined);
  }
}

type Connected =
  | { client: ConvenoClient; failed?: undefined }
  | { failed: true; problem: ReturnType<typeof daemonProblem> };

/** Connects, retrying with a growing wait until `giveUpMs` passes. "aborted" when stopped. */
async function connectWithBackoff(
  ctx: Ctx,
  signal: AbortSignal,
  deps: WatchDeps,
): Promise<Connected | "aborted"> {
  const giveUp = Date.now() + (deps.connectGiveUpMs ?? CONNECT_GIVE_UP_MS);
  let wait = deps.connectRetryMs ?? 2_000;
  for (;;) {
    if (signal.aborted) return "aborted";
    try {
      return { client: await ctx.connect(connectOpts(ctx, false)) };
    } catch (e) {
      if (Date.now() + wait >= giveUp)
        return { failed: true, problem: daemonProblem(ctx.theme, e) };
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(done, wait);
      function done() {
        clearTimeout(t);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
    wait = Math.min(wait * 2, CONNECT_MAX_RETRY_MS);
  }
}
