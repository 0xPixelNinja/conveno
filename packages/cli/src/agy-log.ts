import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * What agy's own log says about one conversation. Antigravity prints nothing to a hook when the
 * person declines a tool call or presses Esc: no Stop, no PostToolUse (checked live, agy 1.5.25), so
 * the turn looks busy for good and a command permission prompt is invisible. The log is the one
 * place that records them, and it names the conversation, so `conveno agy-relay` reads it.
 *
 * Lines it uses (agy 1.5.25; the file and line numbers in front of the text change, the text does
 * not seem to):
 *   `Surfacing tool confirmation: "Bash" at step 4`                       a permission prompt opened
 *   `Responding to tool confirmation: convID=<id>, stepIdx=4, approved=false, ...`   it was answered
 *   `Cancel requested for cascade <id> (...)`                                  the turn was cancelled
 *   `Sending user message to conversation <id> (...)`                          a new turn starts
 * An agy that words them differently gives no events, and nothing here depends on them.
 */
export type AgyLogEvent =
  | { kind: "confirm"; tool: string; step: number }
  | { kind: "answered"; conversationId: string; step: number; approved: boolean }
  | { kind: "cancel"; conversationId: string }
  | { kind: "user"; conversationId: string };

const ID = "[0-9a-fA-F-]{8,64}";
const CONFIRM = /Surfacing tool confirmation: "([^"\n]{1,100})" at step (\d+)/;
const ANSWERED = new RegExp(
  `Responding to tool confirmation: convID=(${ID}), stepIdx=(\\d+), approved=(true|false)`,
);
const CANCEL = new RegExp(`Cancel requested for cascade (${ID})`);
const USER = new RegExp(`Sending user message to conversation (${ID})`);

/** The event a log line records, or undefined. */
export function parseAgyLogLine(line: string): AgyLogEvent | undefined {
  // The lines of interest are short. A long one is something else (a prompt echoed to the log).
  if (line.length > 2_000) return undefined;
  const confirm = CONFIRM.exec(line);
  if (confirm?.[1] !== undefined && confirm[2] !== undefined) {
    return { kind: "confirm", tool: confirm[1], step: Number(confirm[2]) };
  }
  const answered = ANSWERED.exec(line);
  if (answered?.[1] !== undefined && answered[2] !== undefined) {
    return {
      kind: "answered",
      conversationId: answered[1],
      step: Number(answered[2]),
      approved: answered[3] === "true",
    };
  }
  const cancel = CANCEL.exec(line);
  if (cancel?.[1] !== undefined) return { kind: "cancel", conversationId: cancel[1] };
  const user = USER.exec(line);
  if (user?.[1] !== undefined) return { kind: "user", conversationId: user[1] };
  return undefined;
}

/** Log files agy writes, `cli-20261208_025846.log`. The `cli.log` link beside them is left out. */
const LOG_FILE = /^cli-.+\.log$/;
/** How much of a log is read to find the conversation, and to learn what is open now. */
const LOG_SCAN_BYTES = 8 * 1024 * 1024;
/** The most log files looked in (newest first) before giving up for now. */
const LOG_FILES_MAX = 8;
/** The most read in one poll. A log that grew faster than this is skipped to its end. */
const POLL_BYTES_MAX = 4 * 1024 * 1024;
/** How often to look for the conversation's log while it is not found. */
const LOG_FIND_EVERY_MS = 10_000;

async function readRange(path: string, start: number, length: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await file.read(buf, 0, length, start);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
}

/** How much of the start of a log is read for its process and ports. */
const LOG_HEAD_BYTES = 16 * 1024;
/** The most log files looked in (newest first) for one process. */
const LOG_PID_FILES_MAX = 64;
const LS_PID = /Starting language server process with pid (\d+)\b/;
// Seen on Windows (agy 1.5.29): `on random port at <n> for HTTP`. The Linux binary also has
// `on loopback port at %d for local HTTP (SDK/gRPC)`.
const LS_HTTP = /Language server listening on \w+ port at (\d+) for (?:local )?HTTP(?!S)/;

/**
 * The plain HTTP port of the language server inside agy process `pid`, as the newest log of that
 * process names it. agy also listens on a TLS port, which `agentapi` does not speak, and a plain
 * request there makes agy print a TLS error into its window. Undefined when no log says.
 */
export async function lsHttpPort(appDataDir: string, pid: number): Promise<number | undefined> {
  return (await lsHttpRoute(appDataDir, pid))?.port;
}

/** `lsHttpPort`, with the log that names it: a newer log means a restarted language server. */
export async function lsHttpRoute(
  appDataDir: string,
  pid: number,
): Promise<{ port: number; file: string } | undefined> {
  const file = await newestLogOf(join(appDataDir, "log"), pid, LOG_PID_FILES_MAX);
  if (file === undefined) return undefined;
  const head = await readRange(file, 0, LOG_HEAD_BYTES).catch(() => "");
  const port = Number(LS_HTTP.exec(head)?.[1]);
  return Number.isInteger(port) && port > 0 && port < 65536 ? { port, file } : undefined;
}

/**
 * The newest log whose head names language server process `pid` (at most `max` looked at, and
 * only names after `newerThan`).
 */
async function newestLogOf(
  dir: string,
  pid: number,
  max: number,
  newerThan?: string,
): Promise<string | undefined> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => LOG_FILE.test(n)).sort();
  } catch {
    return undefined;
  }
  for (const name of names.reverse().slice(0, max)) {
    if (newerThan !== undefined && name <= newerThan) break;
    const head = await readRange(join(dir, name), 0, LOG_HEAD_BYTES).catch(() => "");
    if (LS_PID.exec(head)?.[1] === String(pid)) return join(dir, name);
  }
  return undefined;
}

/**
 * A permission prompt that is open at the end of `text`: the last `confirm` that no answer (same
 * step) or cancel of this conversation followed.
 */
export function openConfirmation(
  text: string,
  conversationId: string,
): { tool: string; step: number } | undefined {
  let open: { tool: string; step: number } | undefined;
  for (const line of text.split("\n")) {
    const e = parseAgyLogLine(line);
    if (!e) continue;
    if (e.kind === "confirm") open = { tool: e.tool, step: e.step };
    else if (e.kind === "answered" && open?.step === e.step) open = undefined;
    else if (e.kind === "cancel" && e.conversationId === conversationId) open = undefined;
  }
  return open;
}

/**
 * Follows the log of the agy process that runs one conversation. `poll` gives the events written
 * since the last call, in order. The first call that finds the log gives only the prompt that is
 * open at that moment (as a `confirm`): older cancels are history, not news. Never throws.
 */
export function agyLogFollower(opts: {
  /** Antigravity's data folder (`ANTIGRAVITY_APP_DATA_DIR`); the logs are in its `log` folder. */
  appDataDir: string;
  conversationId: string;
  /**
   * The log the window's route names now (agy serve's `cli-server.json` `logFile`). When it
   * changes the follower switches to it: agy restarted its language server and writes a new log.
   */
  logFile?: () => string | undefined;
  /** The agy process: a newer log whose head names it is its restarted language server's. */
  pid?: number;
  now?: () => number;
}) {
  const dir = join(opts.appDataDir, "log");
  const now = opts.now ?? Date.now;
  let file: string | undefined;
  let offset = 0;
  let rest = "";
  let lastFind = Number.NEGATIVE_INFINITY;
  /** When a newer log was last looked for while one is followed. */
  let lastNewer = now();

  /** The lines the followed file gained since the last read, once. Empty when unreadable. */
  async function drain(): Promise<AgyLogEvent[]> {
    if (file === undefined) return [];
    try {
      const { size } = await stat(file);
      if (size <= offset) return [];
      const skip = size - offset > POLL_BYTES_MAX;
      const from = skip ? size - POLL_BYTES_MAX : offset;
      const read = await readRange(file, from, size - from);
      // A read that starts mid-file starts mid-line: drop that line.
      const text = skip ? read.slice(read.indexOf("\n") + 1) : rest + read;
      const end = text.lastIndexOf("\n") + 1;
      const events: AgyLogEvent[] = [];
      for (const line of text.slice(0, end).split("\n")) {
        const e = parseAgyLogLine(line);
        if (e) events.push(e);
      }
      return events;
    } catch {
      return [];
    }
  }

  /**
   * Follow `path` from its end, giving only the prompt open there, after what the old file still
   * had unread. Undefined if unreadable.
   */
  async function switchTo(path: string): Promise<AgyLogEvent[] | undefined> {
    try {
      const { size } = await stat(path);
      const start = Math.max(0, size - LOG_SCAN_BYTES);
      const text = await readRange(path, start, size - start);
      const old = await drain();
      return [...old, ...take({ path, size, text })];
    } catch {
      return undefined;
    }
  }

  function take(found: { path: string; size: number; text: string }): AgyLogEvent[] {
    file = found.path;
    lastNewer = now();
    // Anything after the last newline is a line still being written: read it next time.
    const end = found.text.lastIndexOf("\n") + 1;
    offset = found.size - Buffer.byteLength(found.text.slice(end), "utf8");
    rest = "";
    const open = openConfirmation(found.text.slice(0, end), opts.conversationId);
    return open ? [{ kind: "confirm", tool: open.tool, step: open.step }] : [];
  }

  /** A log newer than the one followed that belongs to this window, if one appeared. */
  async function newer(current: string): Promise<string | undefined> {
    const base = current.split(/[\\/]/).pop() ?? "";
    if (opts.pid !== undefined) {
      const own = await newestLogOf(dir, opts.pid, LOG_FILES_MAX, base);
      if (own !== undefined) return own;
    }
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => LOG_FILE.test(n) && n > base).sort();
    } catch {
      return undefined;
    }
    for (const name of names.reverse().slice(0, LOG_FILES_MAX)) {
      const path = join(dir, name);
      try {
        const { size } = await stat(path);
        const start = Math.max(0, size - LOG_SCAN_BYTES);
        if ((await readRange(path, start, size - start)).includes(opts.conversationId)) return path;
      } catch {
        // Gone or unreadable: try the next one.
      }
    }
    return undefined;
  }

  /** The newest log that mentions the conversation, with the text read from it. */
  async function find(): Promise<{ path: string; size: number; text: string } | undefined> {
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => LOG_FILE.test(n)).sort();
    } catch {
      return undefined;
    }
    for (const name of names.reverse().slice(0, LOG_FILES_MAX)) {
      const path = join(dir, name);
      try {
        const { size } = await stat(path);
        const start = Math.max(0, size - LOG_SCAN_BYTES);
        const text = await readRange(path, start, size - start);
        if (text.includes(opts.conversationId)) return { path, size, text };
      } catch {
        // A file that went away or cannot be read: try the next one.
      }
    }
    return undefined;
  }

  return {
    /** The log file being followed, once found. */
    get path(): string | undefined {
      return file;
    },
    async poll(): Promise<AgyLogEvent[]> {
      try {
        const pinned = opts.logFile?.();
        if (pinned !== undefined && pinned !== file) {
          const events = await switchTo(pinned);
          if (events !== undefined) return events;
        }
        if (file === undefined) {
          if (now() - lastFind < LOG_FIND_EVERY_MS) return [];
          lastFind = now();
          const found = await find();
          if (!found) return [];
          return take(found);
        }
        if (pinned === undefined && now() - lastNewer >= LOG_FIND_EVERY_MS) {
          lastNewer = now();
          const next = await newer(file);
          if (next !== undefined) {
            const events = await switchTo(next);
            if (events !== undefined) return events;
          }
        }
        const { size } = await stat(file);
        if (size < offset) {
          // The file was replaced or cut: start again from its beginning.
          offset = 0;
          rest = "";
        }
        if (size === offset) return [];
        const skip = size - offset > POLL_BYTES_MAX;
        const from = skip ? size - POLL_BYTES_MAX : offset;
        const read = await readRange(file, from, size - from);
        const text = skip ? read.slice(read.indexOf("\n") + 1) : rest + read;
        const end = text.lastIndexOf("\n") + 1;
        rest = text.slice(end);
        offset = size - Buffer.byteLength(rest, "utf8");
        const events: AgyLogEvent[] = [];
        for (const line of text.slice(0, end).split("\n")) {
          const e = parseAgyLogLine(line);
          if (e) events.push(e);
        }
        return events;
      } catch {
        // The log vanished (agy ended, or the folder was cleaned): look for it again.
        file = undefined;
        offset = 0;
        rest = "";
        lastFind = Number.NEGATIVE_INFINITY;
        return [];
      }
    },
  };
}

/** How much of the transcript's end is read to find the call that waits for permission. */
const TRANSCRIPT_TAIL_BYTES = 64 * 1024;

/**
 * The tool call the agent made last in this conversation: the first call of the last planner step
 * of its transcript (`brain/<id>/.system_generated/logs/transcript_full.jsonl`). A step is written
 * when it ends, so a call that waits for permission is still the last one there. Undefined when
 * the transcript is missing or says nothing.
 */
export async function lastToolCall(
  appDataDir: string,
  conversationId: string,
): Promise<{ name: string; args: Record<string, unknown> } | undefined> {
  try {
    const path = join(
      appDataDir,
      "brain",
      conversationId,
      ".system_generated",
      "logs",
      "transcript_full.jsonl",
    );
    const { size } = await stat(path);
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const lines = (await readRange(path, start, size - start)).split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim();
      if (!line) continue;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row === null || typeof row !== "object") continue;
      const step = row as { type?: unknown; tool_calls?: unknown };
      if (step.type !== "PLANNER_RESPONSE" || !Array.isArray(step.tool_calls)) continue;
      const call = step.tool_calls[0] as { name?: unknown; args?: unknown } | undefined;
      if (typeof call?.name !== "string") continue;
      const args = call.args;
      return {
        name: call.name,
        args: args !== null && typeof args === "object" ? (args as Record<string, unknown>) : {},
      };
    }
  } catch {
    // No transcript, or one that cannot be read: the need falls back to a plain line.
  }
  return undefined;
}
