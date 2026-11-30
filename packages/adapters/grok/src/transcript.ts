import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  asString,
  describeToolCall,
  entriesNewestFirst,
  isRecord,
  notFound,
  type TranscriptEntry,
  type TranscriptEnv,
  type TranscriptQuery,
  type TranscriptReader,
  type TranscriptResult,
  tailJsonl,
} from "@conveno/core";

/**
 * Grok Build (xAI) keeps a session at
 * `$GROK_HOME/sessions/<encoded cwd>/<session id>/chat_history.jsonl`, `$GROK_HOME` defaulting to
 * `~/.grok`. The cwd directory name is the URL-encoded working directory; one over 255 bytes is
 * `<slug>-<blake3 hex16>` and holds a `.cwd` file with the real path.
 * reference/src/grok-build/crates/codegen/xai-dirs/src/lib.rs (grok home),
 * xai-grok-config/src/paths.rs (`encode_cwd_dirname`, `sessions_cwd_dir_in`),
 * xai-grok-shell/src/session/persistence.rs (`session_dir_in`).
 *
 * Each line of chat_history.jsonl is a `ConversationItem` tagged by `type`: `user`, `assistant`,
 * `tool_result`, `system`, `reasoning`, `backend_tool_call`
 * (xai-grok-sampling-types/src/conversation.rs). Items carry no timestamp.
 */

const grokHome = (env: TranscriptEnv): string =>
  env.env.GROK_HOME?.trim() || join(env.home, ".grok");

/** `urlencoding::encode`: everything but the unreserved characters `A-Za-z0-9-_.~` is percent-encoded. */
export function encodeCwdDirname(cwd: string): string {
  return encodeURIComponent(cwd).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const readText = (p: string): Promise<string | undefined> =>
  readFile(p, "utf8").then(
    (t) => t,
    () => undefined,
  );

const textParts = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (isRecord(p) && p.type === "text" ? (asString(p.text) ?? "") : ""))
    .filter(Boolean)
    .join("\n");
};

/** The user's own words: the CLI wraps the typed text in `<user_query>`. */
const unwrapQuery = (text: string): string => {
  const m = /<user_query>([\s\S]*?)(?:<\/user_query>|$)/.exec(text);
  return (m?.[1] ?? text).trim();
};

/** Normalize one chat_history.jsonl line. Exported for tests. */
export function parseGrokItem(obj: Record<string, unknown>): TranscriptEntry[] {
  switch (obj.type) {
    case "user": {
      // Auto-continue, reminders and recovery notes are typed `user` but carry a synthetic reason.
      const reason = obj.synthetic_reason;
      if (reason !== undefined && reason !== null && reason !== "human") return [];
      const text = unwrapQuery(textParts(obj.content));
      return text === "" ? [] : [{ role: "user", text }];
    }
    case "assistant": {
      const out: TranscriptEntry[] = [];
      const text = asString(obj.content) ?? "";
      if (text !== "") out.push({ role: "assistant", text });
      if (Array.isArray(obj.tool_calls)) {
        for (const c of obj.tool_calls) {
          if (isRecord(c)) {
            out.push({
              role: "tool",
              text: describeToolCall(asString(c.name) ?? "tool", c.arguments),
            });
          }
        }
      }
      return out;
    }
    case "tool_result": {
      const text = asString(obj.content) ?? "";
      return text === "" ? [] : [{ role: "tool", text }];
    }
    default:
      return [];
  }
}

/** The directory of sessions for a working directory, or undefined. */
async function cwdDir(root: string, cwd: string): Promise<string | undefined> {
  const direct = join(root, encodeCwdDirname(cwd));
  if (
    await stat(direct).then(
      (s) => s.isDirectory(),
      () => false,
    )
  )
    return direct;
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return undefined;
  }
  for (const name of names) {
    const dir = join(root, name);
    const recorded = (await readText(join(dir, ".cwd")))?.trim();
    if (recorded === cwd) return dir;
  }
  return undefined;
}

/** Find the chat_history.jsonl for a session, or the reason there is none. */
export async function locateGrokHistory(
  q: TranscriptQuery,
  env: TranscriptEnv,
): Promise<{ path: string } | { error: string }> {
  const root = join(grokHome(env), "sessions");
  const dir = await cwdDir(root, q.cwd);
  if (dir === undefined) return { error: "no Grok sessions for this working directory" };
  if (q.cliSessionId && /^[A-Za-z0-9_-]{1,200}$/.test(q.cliSessionId)) {
    const path = join(dir, q.cliSessionId, "chat_history.jsonl");
    if (
      await stat(path).then(
        () => true,
        () => false,
      )
    )
      return { path };
  }
  const since = Date.parse(q.startedAt);
  const floor = Number.isFinite(since) ? since - 5_000 : 0;
  // The directory's own mtime does not move when the file inside is appended, so look at the files.
  let best: { path: string; mtimeMs: number } | undefined;
  for (const e of await entriesNewestFirst(dir)) {
    if (!e.dir) continue;
    const path = join(e.path, "chat_history.jsonl");
    const s = await stat(path).catch(() => undefined);
    if (s && s.mtimeMs >= floor && (!best || s.mtimeMs > best.mtimeMs)) {
      best = { path, mtimeMs: s.mtimeMs };
    }
  }
  if (best) return { path: best.path };
  return { error: "no Grok session in this working directory since it started" };
}

export const grokTranscript: TranscriptReader = {
  async read(q, env): Promise<TranscriptResult> {
    try {
      const found = await locateGrokHistory(q, env);
      if ("error" in found) return notFound("Grok", found.error);
      const { entries, more } = await tailJsonl(found.path, q.lastTurns, parseGrokItem);
      return { ok: true, entries, more };
    } catch (e) {
      return notFound("Grok", e instanceof Error ? e.message : "read failed");
    }
  },
};
