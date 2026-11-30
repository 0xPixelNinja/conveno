import { claudeTranscript } from "@conveno/adapter-claude";
import { codexTranscript } from "@conveno/adapter-codex";
import { copilotTranscript } from "@conveno/adapter-copilot/transcript";
import { grokTranscript } from "@conveno/adapter-grok/transcript";
import { openCodeTranscript } from "@conveno/adapter-opencode";
import { type TranscriptReader, unsupportedTranscript } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";

/**
 * The transcript reader of each CLI the daemon can peek into. A CLI missing here answers
 * "peek not supported for <cli> yet". Cursor and Antigravity are listed with the reason, so the
 * message says why.
 */
export function defaultTranscriptReaders(): Partial<Record<CliKind, TranscriptReader>> {
  return {
    claude: claudeTranscript,
    codex: codexTranscript,
    opencode: openCodeTranscript,
    copilot: copilotTranscript,
    grok: grokTranscript,
    cursor: unsupportedTranscript("cursor", "its chat storage is not documented"),
    antigravity: unsupportedTranscript("antigravity", "its conversation store is not documented"),
  };
}
