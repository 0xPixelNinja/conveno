import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  asString,
  describeToolCall,
  entriesNewestFirst,
  isRecord,
  notFound,
  readHeadLine,
  samePath,
  type TranscriptEntry,
  type TranscriptEnv,
  type TranscriptQuery,
  type TranscriptReader,
  type TranscriptResult,
  tailJsonl,
  toIso,
} from "@conveno/core";

/**
 * GitHub Copilot CLI keeps each session in `~/.copilot/session-state/<session-id>/` (COPILOT_HOME
 * replaces `~/.copilot`): `events.jsonl`, an append-only stream of `{ type, data, id, timestamp }`
 * records, and `workspace.yaml` with `id`, `cwd`, `created_at` and `updated_at`.
 *
 * GitHub does not document this layout. It is taken from community write-ups of Copilot CLI 1.0.11
 * and later (the events.jsonl reference gist
 * https://gist.github.com/RockNoggin/8cc87f640ce5e3d284298a6db21f7523 and
 * https://github.com/microsoft/What-I-Did-Copilot/blob/main/docs/architecture.md) and the open
 * request for documentation, github/copilot-cli#3551. The reference bundle in
 * reference/bundles/copilot-cli is a closed binary whose strings do not show the layout, so this
 * reader is not checked against a real install. It skips what it does not recognise.
 */

const copilotHome = (env: TranscriptEnv): string =>
  env.env.COPILOT_HOME?.trim() || join(env.home, ".copilot");

const unquote = (s: string): string => s.trim().replace(/^(["'])(.*)\1$/, "$2");

/** The `cwd:` value of a workspace.yaml, which is flat `key: value` lines. */
export function yamlCwd(yaml: string): string | undefined {
  const m = /^cwd:[ \t]*(.+)$/m.exec(yaml);
  return m?.[1] ? unquote(m[1]) : undefined;
}

async function sessionCwd(dir: string): Promise<string | undefined> {
  try {
    const cwd = yamlCwd(await readFile(join(dir, "workspace.yaml"), "utf8"));
    if (cwd) return cwd;
  } catch {
    // no workspace.yaml: fall back to the session.start event
  }
  try {
    const head = await readHeadLine(join(dir, "events.jsonl"), 256 * 1024);
    const ev: unknown = head ? JSON.parse(head) : null;
    const data = isRecord(ev) && ev.type === "session.start" ? ev.data : undefined;
    const context = isRecord(data) && isRecord(data.context) ? data.context : undefined;
    return asString(context?.cwd);
  } catch {
    return undefined;
  }
}

const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join("\n");
  if (isRecord(v)) return asString(v.text) ?? asString(v.content) ?? "";
  return "";
};

/** Normalize one events.jsonl record. Exported for tests. */
export function parseCopilotEvent(obj: Record<string, unknown>): TranscriptEntry[] {
  const data = isRecord(obj.data) ? obj.data : {};
  // Records written by sub-agents carry an agentId; the conversation is the main agent's.
  if (data.agentId !== undefined) return [];
  const at = toIso(obj.timestamp);
  const stamp = at ? { at } : {};
  switch (obj.type) {
    case "user.message": {
      const text = asString(data.content) ?? "";
      return text === "" ? [] : [{ role: "user", text, ...stamp }];
    }
    case "assistant.message": {
      const out: TranscriptEntry[] = [];
      const text = asString(data.content) ?? "";
      if (text !== "") out.push({ role: "assistant", text, ...stamp });
      if (Array.isArray(data.toolRequests)) {
        for (const r of data.toolRequests) {
          if (!isRecord(r)) continue;
          out.push({
            role: "tool",
            text: describeToolCall(asString(r.name) ?? "tool", r.arguments ?? r.intentionSummary),
            ...stamp,
          });
        }
      }
      return out;
    }
    case "tool.execution_complete": {
      const result = isRecord(data.result) ? data.result : {};
      const text = textOf(result.content) || textOf(result.detailedContent);
      return text === "" ? [] : [{ role: "tool", text, ...stamp }];
    }
    default:
      return [];
  }
}

/** Find the session directory, or the reason there is none. */
export async function locateCopilotSession(
  q: TranscriptQuery,
  env: TranscriptEnv,
): Promise<{ dir: string } | { error: string }> {
  const root = join(copilotHome(env), "session-state");
  if (q.cliSessionId && /^[A-Za-z0-9_-]{1,200}$/.test(q.cliSessionId)) {
    const dir = join(root, q.cliSessionId);
    if (
      await stat(join(dir, "events.jsonl")).then(
        () => true,
        () => false,
      )
    )
      return { dir };
  }
  const since = Date.parse(q.startedAt);
  const floor = Number.isFinite(since) ? since - 5_000 : 0;
  for (const e of await entriesNewestFirst(root)) {
    if (!e.dir || e.mtimeMs < floor) continue;
    if (
      !(await stat(join(e.path, "events.jsonl")).then(
        () => true,
        () => false,
      ))
    )
      continue;
    const cwd = await sessionCwd(e.path);
    if (cwd !== undefined && samePath(cwd, q.cwd, env.platform)) return { dir: e.path };
  }
  return { error: "no session in session-state for this working directory since it started" };
}

export const copilotTranscript: TranscriptReader = {
  async read(q, env): Promise<TranscriptResult> {
    try {
      const found = await locateCopilotSession(q, env);
      if ("error" in found) return notFound("Copilot", found.error);
      const { entries, more } = await tailJsonl(
        join(found.dir, "events.jsonl"),
        q.lastTurns,
        parseCopilotEvent,
      );
      return { ok: true, entries, more };
    } catch (e) {
      return notFound("Copilot", e instanceof Error ? e.message : "read failed");
    }
  },
};
