import type { HookContext } from "./adapter.js";
import { ownSession } from "./hook-delivery.js";
import { asString, isRecord, isTranscriptPath } from "./transcript.js";

/** Longest CLI session id the daemon accepts. */
const MAX_CLI_SESSION_ID = 200;

/**
 * Tell the daemon the CLI's own session id and transcript file, as a hook receives them (Claude
 * Code and Codex both pass `session_id` and `transcript_path` on SessionStart and
 * UserPromptSubmit). The daemon keeps them with the session so `peek` finds the right transcript.
 * Sends nothing when the input carries neither field, or when the session that owns the hook's host
 * process is of another CLI (a Claude hook running inside Grok must not tag the Grok session).
 * Never throws.
 */
export async function recordCliInfo(ctx: HookContext, input: unknown): Promise<void> {
  try {
    if (!isRecord(input)) return;
    const id = asString(input.session_id)?.slice(0, MAX_CLI_SESSION_ID);
    const path = asString(input.transcript_path);
    const cliSessionId = id && id !== "" ? id : undefined;
    const transcriptPath = path && isTranscriptPath(path, ".jsonl") ? path : undefined;
    if (cliSessionId === undefined && transcriptPath === undefined) return;
    if (!(await ownSession(ctx))) return;
    await ctx.client["session.setCliInfo"]({
      pid: ctx.hostPid,
      ...(cliSessionId !== undefined ? { cliSessionId } : {}),
      ...(transcriptPath !== undefined ? { transcriptPath } : {}),
    });
  } catch {
    // A hook must never fail because of bookkeeping.
  }
}
