import {
  type ConvenoClient,
  isFromOwner,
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
 * Grok shows a monitor line as an event, cuts a line at 500 characters and a batch at 3000
 * (monitor/types.rs:1-5), and ends a monitor that prints too fast (rate limit, types.rs:14-20). So a
 * wake prints at most `MAX_LINES` short lines, each with its own `[conveno]` lead, and the full
 * text stays in the inbox.
 */

/** The shared waker of `@conveno/core`. */
export type RunWaker = typeof sharedWaker;

export interface WatchDeps {
  /** Replaces the shared waker, for tests. */
  runWaker?: RunWaker;
  /** Stops the watcher. Without it, SIGINT and SIGTERM do. */
  signal?: AbortSignal;
}

/** Lines one wake prints at most. Grok's batch limit is 3000 characters, a line 500. */
export const MAX_LINES = 5;
/** Characters of the message body one line carries. The header and the tail fit in the rest of 500. */
export const BODY_CHARS = 260;
const NAME_CHARS = 40;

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
 * quotes (they close the quoted body). Cut at `max` characters; the flag says it was cut.
 */
export function oneLine(text: string, max: number): { text: string; cut: boolean } {
  const flat = text
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/"/g, "'")
    .trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return { text: flat, cut: false };
  return { text: `${chars.slice(0, max - 3).join("")}...`, cut: true };
}

const READ_FULL = "full text: inbox tool, unread_only false";

function lineOf(m: Message, orchestrator: SessionId | null): string {
  const body = oneLine(renderBody(m), BODY_CHARS);
  const tail = body.cut || m.kind !== "text" ? ` (${READ_FULL})` : "";
  if (isFromOwner(m)) {
    return `[conveno] The user sent a message through Conveno: "${body.text}"${tail}`;
  }
  const sender = senderOf(m);
  const who = `${oneLine(sender.name, NAME_CHARS).text} (${sender.cli})`;
  const isTask = orchestrator !== null && m.from === orchestrator && m.kind !== "system";
  return isTask
    ? `[conveno] Task from the lead ${who}: "${body.text}"${tail}`
    : `[conveno] ${who} sent a message (not from the user): "${body.text}"${tail}`;
}

/** The lines one batch of messages prints: one per message, then a pointer for the rest. */
export function watchLines(messages: readonly Message[], orchestrator: SessionId | null): string[] {
  const lines = messages.slice(0, MAX_LINES).map((m) => lineOf(m, orchestrator));
  const more = messages.length - lines.length;
  if (more > 0) {
    lines.push(`[conveno] ${more} more message${more === 1 ? "" : "s"} (${READ_FULL}).`);
  }
  return lines;
}

/**
 * Grok's one-shot flags: `-p` (long `--single`, alias `--print`), `--prompt-json` and `--prompt-file`
 * (grok-build xai-grok-pager app/cli.rs:462-496). They start the headless runner.
 */
const ONE_SHOT = /^(?:-p|--single|--print|--prompt-json|--prompt-file)(?:=|$)/;

/** True when `command` (a Grok command line) is a one-shot run. */
export function isOneShotGrok(command: string | undefined): boolean {
  if (!command) return false;
  return Array.from(command.matchAll(/"([^"]*)"|(\S+)/g)).some((m) =>
    ONE_SHOT.test(m[1] ?? m[2] ?? ""),
  );
}

/** The one line a watcher prints in a one-shot run. The rules file tells the agent not to restart it. */
export const ONE_SHOT_TEXT =
  "[conveno] watch ended: this Grok run is one-shot (grok -p), so nothing wakes it. Do not start the watcher again.";

const USAGE = "[conveno] watch needs a session name. The conveno whoami tool gives it.";

/** Reasons the waker stops that are not a failure of the watcher. */
const CLEAN_STOPS = new Set(["aborted", "superseded", "offline", "host_exited", "timeout"]);

const STOP_TEXT: Record<string, string> = {
  superseded: "another watcher for this session started",
  offline: "the session went offline",
  host_exited: "the session's CLI exited",
  timeout: "the time limit passed",
  disconnected: "the connection to Conveno's background service broke",
};

/**
 * Runs until the session goes away, another watcher takes over, or the process is stopped. Prints
 * nothing but `[conveno]` lines, on stdout, because Grok reads the monitor's stdout.
 */
export async function runWatch(ctx: Ctx, argv: string[], deps: WatchDeps = {}): Promise<number> {
  const [name, ...extra] = argv;
  if (!name || extra.length > 0) {
    ctx.out(`${USAGE}\n`);
    return 2;
  }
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

  let client: ConvenoClient;
  try {
    client = await ctx.connect(connectOpts(ctx, false));
  } catch (e) {
    const problem = daemonProblem(ctx.theme, e);
    return end(
      problem.notRunning
        ? "Conveno's background service is not running"
        : "Conveno's background service cannot be reached",
      1,
    );
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) stop();
  const signals = deps.signal ? [] : (["SIGINT", "SIGTERM"] as const);
  for (const s of signals) process.once(s, stop);

  try {
    const session = await findSession(client, name);
    if (!session) return end(`no session named "${oneLine(name, NAME_CHARS).text}"`, 1);
    if (session.status === "offline") return end("the session is offline", 1);

    const runWaker = deps.runWaker ?? sharedWaker;

    const reason = await runWaker({
      client,
      sessionId: session.id,
      signal: controller.signal,
      inject: async (_text, messages, batch) => {
        const lines = watchLines(messages, batch?.orchestrator ?? null);
        if (lines.length === 0) return true;
        ctx.out(`${lines.join("\n")}\n`);
        return true;
      },
    });
    if (reason === "aborted") return 0;
    return end(STOP_TEXT[reason] ?? reason, CLEAN_STOPS.has(reason) ? 0 : 1);
  } finally {
    deps.signal?.removeEventListener("abort", stop);
    for (const s of signals) process.off(s, stop);
    await client.close().catch(() => undefined);
  }
}
