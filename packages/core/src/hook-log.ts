import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** The log rotates once it passes this size; one old file is kept (`hooks.log.1`). */
export const HOOK_LOG_MAX_BYTES = 1_000_000;

/** `<data dir>/logs/hooks.log`. */
export const hookLogPath = (dataDir: string): string => join(dataDir, "logs", "hooks.log");

/** `<data dir>/logs/lead.log`: one line per change of the lead (see `leadLogLine`). */
export const leadLogPath = (dataDir: string): string => join(dataDir, "logs", "lead.log");

export interface HookLogEntry {
  at?: Date;
  cli: string;
  event: string;
  /** The CLI's own conversation id; logged in full (UUIDv7 ids share their first characters). */
  conversationId?: string | undefined;
  /** The name of the session the hook resolved to. Absent: none did. */
  session?: string | undefined;
  /** `delivered 2`, `idle`, `busy`, `error <code>`, `nothing`; `<outcome> late` when the work finished after the hook's budget, `timeout` when it never did. Never message text. */
  result: string;
  /** Time spent finding the host pid (the process walk). Absent: the fast path skipped it. */
  hostMs?: number | undefined;
  /** Total time the hook ran. Absent: logged as `-`. */
  ms?: number | undefined;
}

/** Keep a logged word to plain characters, so one entry is one line and nothing is injected. */
const plain = (v: string, max: number, extra = ""): string =>
  v.replace(new RegExp(`[^A-Za-z0-9_.@:${extra}-]`, "g"), "_").slice(0, max);

/** A duration in whole ms, or `-` when there is none. */
const num = (v: number | undefined): string =>
  v === undefined || !Number.isFinite(v) ? "-" : String(Math.max(0, Math.round(v)));

/**
 * One line: `<iso time> cli=<cli> event=<event> conv=<the conversation id> session=<name
 * or none> result=<result> host_ms=<n or -> ms=<n or ->`. No message text and no tokens: only ids the CLI hands to hooks and the
 * session's name.
 */
export function hookLogLine(e: HookLogEntry): string {
  const conv = e.conversationId ? plain(e.conversationId, 64) : "-";
  return `${(e.at ?? new Date()).toISOString()} cli=${plain(e.cli, 16)} event=${plain(e.event, 32)} conv=${conv} session=${e.session ? plain(e.session, 64) : "none"} result=${plain(e.result, 40, " ")} host_ms=${num(e.hostMs)} ms=${num(e.ms)}\n`;
}

/** One line: `<iso time> lead=<name or none> previous=<name or none> via=<how>`. */
export function leadLogLine(e: {
  at?: Date;
  lead: string | null;
  previous: string | null;
  via: string;
}): string {
  const name = (v: string | null): string => (v ? plain(v, 64) : "none");
  return `${(e.at ?? new Date()).toISOString()} lead=${name(e.lead)} previous=${name(e.previous)} via=${plain(e.via, 16)}\n`;
}

/**
 * Append one line to the hook log, rotating at `HOOK_LOG_MAX_BYTES`. Synchronous and tiny so a hook
 * is not made slower, and it never throws: a log that cannot be written must not change a hook.
 */
export function appendHookLog(path: string, line: string, maxBytes = HOOK_LOG_MAX_BYTES): void {
  try {
    try {
      if (statSync(path).size > maxBytes) {
        rmSync(`${path}.1`, { force: true });
        renameSync(path, `${path}.1`);
      }
    } catch {
      // No file yet.
    }
    try {
      appendFileSync(path, line, { mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, line, { mode: 0o600 });
    }
  } catch {
    // Ignored.
  }
}
