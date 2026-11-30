import type { TranscriptEntry } from "@conveno/core";
import type { PeekTurn } from "@conveno/protocol";
import { redactWithReport } from "@conveno/redact";

/** Longest text of one turn that is returned. A tool output is cut to this. */
export const PEEK_TURN_MAX_CHARS = 4_000;
/**
 * Longest text of one turn that is redacted. A larger one is cut first, at a word boundary, so the
 * redaction pass stays fast. The cut can only remove the end of a secret, never expose more.
 */
export const PEEK_REDACT_INPUT_MAX = 200_000;

const CLIP = "\n[clipped]";

/** Cut `text` to at most `max` characters, at a word boundary when one is near. */
function clip(text: string, max: number, marker = CLIP): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - marker.length);
  let cut = text.slice(0, room);
  const space = cut.search(/\s\S*$/);
  if (space > room - 80 && space > 0) cut = cut.slice(0, space);
  return cut + marker;
}

/**
 * Drop control characters other than tab and newline, and invisible direction and zero-width
 * characters: a transcript can carry terminal escapes, and the reader may show this text.
 */
export function stripControl(text: string): string {
  let out = "";
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    const drop =
      (c < 0x20 && c !== 0x09 && c !== 0x0a) ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2028 && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069) ||
      c === 0xfeff;
    if (!drop) out += ch;
  }
  return out;
}

export interface PeekOutput {
  turns: PeekTurn[];
  truncated: boolean;
  redactions: number;
}

/**
 * Turn what a reader returned into the wire result: redact every turn (always), clip each turn,
 * then keep the newest turns that fit in `maxChars`. Redaction runs on the whole turn text before
 * it is clipped, so a secret is never cut in the middle and left half visible.
 */
export function preparePeek(
  entries: readonly TranscriptEntry[],
  more: boolean,
  maxChars: number,
): PeekOutput {
  let redactions = 0;
  let truncated = more;
  const perTurn = Math.min(PEEK_TURN_MAX_CHARS, maxChars);
  const prepared: PeekTurn[] = entries.map((e) => {
    const raw = stripControl(e.text);
    const input = clip(raw, PEEK_REDACT_INPUT_MAX, "");
    const { text, findings } = redactWithReport(input);
    for (const n of Object.values(findings)) redactions += n;
    const clipped = clip(text, perTurn);
    if (clipped !== text || input !== raw) truncated = true;
    return { role: e.role, text: clipped, ...(e.at ? { at: e.at } : {}) };
  });

  const kept: PeekTurn[] = [];
  let total = 0;
  for (let i = prepared.length - 1; i >= 0; i--) {
    const t = prepared[i] as PeekTurn;
    if (total + t.text.length > maxChars) {
      truncated = true;
      break;
    }
    total += t.text.length;
    kept.unshift(t);
  }
  return { turns: kept, truncated, redactions };
}
