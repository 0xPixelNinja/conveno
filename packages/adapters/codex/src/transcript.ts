import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  asString,
  describeToolCall,
  entriesNewestFirst,
  isRecord,
  isTranscriptPath,
  notFound,
  readHeadLine,
  samePath,
  subdirsNewestFirst,
  type TranscriptEntry,
  type TranscriptEnv,
  type TranscriptQuery,
  type TranscriptReader,
  type TranscriptResult,
  tailJsonl,
  toIso,
} from "@conveno/core";

/**
 * Codex writes one rollout file per session at
 * `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread id>.jsonl` (default `~/.codex`).
 * reference/src/codex: codex-rs/rollout/src/recorder.rs (directory layout),
 * codex-rs/rollout/src/rollout_file_name.rs (file name).
 *
 * Each line is `{ timestamp, type, payload }` (codex-rs/history/src/rollout_payload.rs). The first
 * line is `session_meta` with the thread `id` and the `cwd`. Messages, tool calls and tool outputs
 * are `response_item` lines (codex-rs/protocol/src/models.rs, `ResponseItem`). Hooks receive
 * `session_id` and `transcript_path` (codex-rs/hooks/src/schema.rs). Old rollouts can be compressed
 * to `.jsonl.zst`; those are not read (a running session's file is plain).
 */

const codexHome = (env: TranscriptEnv): string =>
  env.env.CODEX_HOME?.trim() || join(env.home, ".codex");

const fileExists = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isFile(),
    () => false,
  );

/** Text parts the CLI injects ahead of the user's own words (environment, instructions, reminders). */
const INJECTED =
  /^\s*(?:<environment_context>|<user_instructions>|<permissions|<turn_aborted>|<user_action>|# AGENTS\.md instructions|<INSTRUCTIONS>)/;

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const c of content) {
    if (!isRecord(c)) continue;
    const t = c.type;
    if ((t === "input_text" || t === "output_text" || t === "text") && typeof c.text === "string") {
      parts.push(c.text);
    }
  }
  return parts.join("\n");
}

/** Output of a tool call: a string, or an object holding the text. */
function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return contentText(output);
  if (isRecord(output)) {
    return asString(output.content) ?? asString(output.text) ?? contentText(output.content_items);
  }
  return "";
}

/** Normalize one rollout line. Exported for tests. */
export function parseCodexLine(obj: Record<string, unknown>): TranscriptEntry[] {
  if (obj.type !== "response_item") return [];
  const p = obj.payload;
  if (!isRecord(p)) return [];
  const at = toIso(obj.timestamp);
  const stamp = at ? { at } : {};

  switch (p.type) {
    case "message": {
      if (p.role !== "user" && p.role !== "assistant") return [];
      const text = contentText(p.content);
      if (text === "" || (p.role === "user" && INJECTED.test(text))) return [];
      return [{ role: p.role, text, ...stamp }];
    }
    case "function_call":
    case "custom_tool_call": {
      const name = asString(p.name) ?? "tool";
      return [{ role: "tool", text: describeToolCall(name, p.arguments ?? p.input), ...stamp }];
    }
    case "local_shell_call": {
      const action = isRecord(p.action) ? p.action : {};
      const command = Array.isArray(action.command) ? action.command.join(" ") : action.command;
      return [{ role: "tool", text: describeToolCall("shell", command), ...stamp }];
    }
    case "function_call_output":
    case "custom_tool_call_output": {
      const text = outputText(p.output);
      return [{ role: "tool", text: text === "" ? "(no output)" : text, ...stamp }];
    }
    default:
      // reasoning, web_search_call and the rest are not the conversation.
      return [];
  }
}

const ROLLOUT = /^rollout-.*\.jsonl$/;

/** Day directories under `sessions/`, newest first, for the days from `startedAt` on. */
async function dayDirs(root: string, startedAt: string): Promise<string[]> {
  const since = Date.parse(startedAt);
  // Day directories are named after local time at creation; one extra day on each side covers zones.
  const floor = Number.isFinite(since) ? new Date(since - 36 * 3_600_000) : new Date(0);
  const out: string[] = [];
  const years = (await subdirsNewestFirst(root)).sort().reverse();
  for (const y of years) {
    for (const m of (await subdirsNewestFirst(y)).sort().reverse()) {
      for (const d of (await subdirsNewestFirst(m)).sort().reverse()) {
        const key = `${y.split(/[\\/]/).pop()}-${m.split(/[\\/]/).pop()}-${d.split(/[\\/]/).pop()}`;
        const day = Date.parse(`${key}T23:59:59Z`);
        if (Number.isFinite(day) && day < floor.getTime()) return out;
        out.push(d);
      }
    }
  }
  return out;
}

/** Find the rollout file for a session, or the reason there is none. */
export async function locateCodexRollout(
  q: TranscriptQuery,
  env: TranscriptEnv,
): Promise<{ path: string } | { error: string }> {
  if (q.transcriptPath && isTranscriptPath(q.transcriptPath, ".jsonl")) {
    if (await fileExists(q.transcriptPath)) return { path: q.transcriptPath };
  }
  const root = join(codexHome(env), "sessions");
  const since = Date.parse(q.startedAt);
  const floor = Number.isFinite(since) ? since - 5_000 : 0;

  let best: { path: string; mtimeMs: number } | undefined;
  // A resumed session keeps the file of the day it began, so a known id searches every day.
  for (const dir of await dayDirs(root, q.cliSessionId ? "" : q.startedAt)) {
    for (const f of await entriesNewestFirst(dir)) {
      if (f.dir || !ROLLOUT.test(f.name)) continue;
      if (q.cliSessionId) {
        if (f.name.includes(q.cliSessionId)) return { path: f.path };
        continue;
      }
      if (f.mtimeMs < floor) continue;
      if (best && best.mtimeMs >= f.mtimeMs) continue;
      let cwd: string | undefined;
      try {
        const head = await readHeadLine(f.path);
        const meta: unknown = head ? JSON.parse(head) : null;
        const payload = isRecord(meta) && meta.type === "session_meta" ? meta.payload : undefined;
        cwd = isRecord(payload) ? asString(payload.cwd) : undefined;
      } catch {
        continue;
      }
      if (cwd !== undefined && samePath(cwd, q.cwd, env.platform)) {
        best = { path: f.path, mtimeMs: f.mtimeMs };
      }
    }
  }
  if (best) return { path: best.path };
  return {
    error: q.cliSessionId
      ? "no rollout file has that session id"
      : "no rollout for this working directory since the session started",
  };
}

export const codexTranscript: TranscriptReader = {
  async read(q, env): Promise<TranscriptResult> {
    try {
      const found = await locateCodexRollout(q, env);
      if ("error" in found) return notFound("Codex", found.error);
      const { entries, more } = await tailJsonl(found.path, q.lastTurns, parseCodexLine);
      return { ok: true, entries, more };
    } catch (e) {
      return notFound("Codex", e instanceof Error ? e.message : "read failed");
    }
  },
};
