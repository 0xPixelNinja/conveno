// Peek for a worker Conveno drives over ACP. The CLI's own transcript is not what the worker saw
// through ACP, and for some CLIs it is not documented, so peek reads the turn log the
// `conveno acp-host` keeps instead: `<data dir>/acp/<name>.turns.jsonl`, one
// `{ seq, role, text, at }` per line, already redacted by the host. The host reports the file with
// `session.setCliInfo`; the daemon redacts again before it answers, as for every peek.
import { stat } from "node:fs/promises";
import {
  asString,
  isTranscriptPath,
  notFound,
  type TranscriptEntry,
  type TranscriptReader,
  tailJsonl,
} from "../transcript.js";

export const ACP_TURNS_SUFFIX = ".turns.jsonl";

const parse = (o: Record<string, unknown>): TranscriptEntry[] => {
  const role = o.role;
  const text = asString(o.text);
  // `system` lines are the host's own notes (permission answers, stop reasons): not turns.
  if ((role !== "user" && role !== "assistant" && role !== "tool") || !text) return [];
  const at = asString(o.at);
  return [{ role, text, ...(at ? { at } : {}) }];
};

export const acpTranscript: TranscriptReader = {
  async read(q) {
    const path = q.transcriptPath;
    if (!path || !isTranscriptPath(path, ACP_TURNS_SUFFIX)) {
      return notFound("ACP worker", "its host has not reported a turn log");
    }
    try {
      if (!(await stat(path)).isFile()) return notFound("ACP worker", "the turn log is missing");
      const { entries, more } = await tailJsonl(path, q.lastTurns, parse);
      return { ok: true, entries, more };
    } catch {
      return notFound("ACP worker", "the turn log cannot be read");
    }
  },
};
