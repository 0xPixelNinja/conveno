import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  asString,
  describeToolCall,
  entriesNewestFirst,
  isRecord,
  isTranscriptPath,
  notFound,
  pickNewestSince,
  readTailLines,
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
 * Claude Code keeps each session as a JSONL file at `<config dir>/projects/<project>/<session-id>.jsonl`,
 * where `<project>` is the working directory with every character that is not a letter or digit
 * replaced by `-` (a longer name is cut and hashed; on Windows it can be a hash).
 * https://code.claude.com/docs/en/sessions (reference/docs/claude-code, "Where transcripts are stored")
 *
 * Hooks receive `session_id` and `transcript_path` (https://code.claude.com/docs/en/hooks, common
 * input fields), which is the exact file. The line format is internal to Claude Code and changes
 * between versions, so only the fields below are read and anything else is skipped.
 */

/** Claude Code's project directory name for a working directory. */
export const projectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-");

const configDir = (env: TranscriptEnv): string =>
  env.env.CLAUDE_CONFIG_DIR?.trim() || join(env.home, ".claude");

const fileExists = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isFile(),
    () => false,
  );

/** Text of a user or tool_result content block list, without system reminders. */
function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) {
    if (!isRecord(b)) continue;
    if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
  }
  return parts.join("\n");
}

const isReminder = (text: string): boolean => text.trimStart().startsWith("<system-reminder>");

/** Normalize one JSONL record. Exported for tests. */
export function parseClaudeLine(obj: Record<string, unknown>): TranscriptEntry[] {
  const type = obj.type;
  if (type !== "user" && type !== "assistant") return [];
  // Subagent turns and the CLI's own injected messages are not the conversation.
  if (obj.isSidechain === true || obj.isMeta === true) return [];
  const message = obj.message;
  if (!isRecord(message)) return [];
  const at = toIso(obj.timestamp);
  const stamp = at ? { at } : {};
  const content = message.content;

  if (typeof content === "string") {
    return content === "" || isReminder(content) ? [] : [{ role: type, text: content, ...stamp }];
  }
  if (!Array.isArray(content)) return [];

  const out: TranscriptEntry[] = [];
  const text: string[] = [];
  for (const b of content) {
    if (!isRecord(b)) continue;
    if (b.type === "text" && typeof b.text === "string") {
      if (b.text !== "" && !isReminder(b.text)) text.push(b.text);
    } else if (b.type === "tool_use" && type === "assistant") {
      if (text.length > 0) out.push({ role: "assistant", text: text.join("\n"), ...stamp });
      text.length = 0;
      out.push({
        role: "tool",
        text: describeToolCall(asString(b.name) ?? "tool", b.input),
        ...stamp,
      });
    } else if (b.type === "tool_result" && type === "user") {
      const result = blockText(b.content);
      out.push({ role: "tool", text: result === "" ? "(no output)" : result, ...stamp });
    }
    // thinking and redacted_thinking blocks are the model's reasoning: not shown.
  }
  if (text.length > 0) out.push({ role: type, text: text.join("\n"), ...stamp });
  return out;
}

/** The `cwd` recorded in a transcript's records (each carries one), for directories whose name is a hash. */
async function recordedCwd(path: string): Promise<string | undefined> {
  try {
    const { lines } = await readTailLines(path, () => true, 64 * 1024);
    for (const line of lines.slice(0, 40)) {
      const obj: unknown = JSON.parse(line);
      if (isRecord(obj) && typeof obj.cwd === "string") return obj.cwd;
    }
  } catch {
    // unreadable or not JSON
  }
  return undefined;
}

async function jsonlIn(dir: string): Promise<{ path: string; mtimeMs: number }[]> {
  return (await entriesNewestFirst(dir)).filter((e) => !e.dir && e.name.endsWith(".jsonl"));
}

/** Find the transcript file for a session, or the reason there is none. */
export async function locateClaudeTranscript(
  q: TranscriptQuery,
  env: TranscriptEnv,
): Promise<{ path: string } | { error: string }> {
  if (q.transcriptPath && isTranscriptPath(q.transcriptPath, ".jsonl")) {
    if (await fileExists(q.transcriptPath)) return { path: q.transcriptPath };
  }
  const projects = join(configDir(env), "projects");

  if (q.cliSessionId && /^[A-Za-z0-9_-]{1,200}$/.test(q.cliSessionId)) {
    const direct = join(projects, projectSlug(q.cwd), `${q.cliSessionId}.jsonl`);
    if (await fileExists(direct)) return { path: direct };
    for (const dir of await subdirsNewestFirst(projects)) {
      const p = join(dir, `${q.cliSessionId}.jsonl`);
      if (await fileExists(p)) return { path: p };
    }
  }

  const here = pickNewestSince(await jsonlIn(join(projects, projectSlug(q.cwd))), q.startedAt);
  if (here) return { path: here.path };

  // The directory name is not the plain slug (a long path, or Windows): look at what each
  // project directory's newest transcript says its cwd is.
  for (const dir of await subdirsNewestFirst(projects)) {
    const newest = pickNewestSince(await jsonlIn(dir), q.startedAt);
    if (newest && (await recordedCwd(newest.path)) === q.cwd) return { path: newest.path };
  }
  return { error: "no transcript for this working directory since the session started" };
}

export const claudeTranscript: TranscriptReader = {
  async read(q, env): Promise<TranscriptResult> {
    try {
      const found = await locateClaudeTranscript(q, env);
      if ("error" in found) return notFound("Claude Code", found.error);
      const { entries, more } = await tailJsonl(found.path, q.lastTurns, parseClaudeLine);
      return { ok: true, entries, more };
    } catch (e) {
      return notFound("Claude Code", e instanceof Error ? e.message : "read failed");
    }
  },
};
