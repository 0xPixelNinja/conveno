import { open, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { CliKind } from "@conveno/protocol";

/** One turn of a session's transcript, as the adapters normalize it. */
export interface TranscriptEntry {
  role: "user" | "assistant" | "tool";
  text: string;
  /** ISO-8601 time, when the CLI records one. */
  at?: string;
}

/** What an adapter knows about a session when it looks for the CLI's transcript. */
export interface TranscriptQuery {
  cwd: string;
  /** The CLI's own session id, when a hook reported it. */
  cliSessionId?: string;
  /** The transcript file a hook reported, when it did. */
  transcriptPath?: string;
  /** PID of the CLI process hosting the session. */
  hostPid?: number;
  /** When the Conveno session registered (ISO-8601). Transcripts older than this are other sessions. */
  startedAt: string;
  /** Most entries wanted, newest last. */
  lastTurns: number;
}

/** Where a reader looks. The daemon passes its own environment. */
export interface TranscriptEnv {
  home: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
}

export type TranscriptResult =
  | {
      ok: true;
      /** Oldest first. At most `lastTurns`. */
      entries: TranscriptEntry[];
      /** True when the transcript holds earlier turns than the ones returned. */
      more: boolean;
    }
  | {
      ok: false;
      /** `unsupported`: this CLI has no reader. `not_found`: no transcript matches the session. */
      reason: "unsupported" | "not_found";
      message: string;
    };

/** The optional `transcript` capability of an adapter. Never throws: failures are `ok: false`. */
export interface TranscriptReader {
  read(query: TranscriptQuery, env: TranscriptEnv): Promise<TranscriptResult>;
}

/** A reader for a CLI whose storage is not known yet. */
export function unsupportedTranscript(cli: CliKind | string, why?: string): TranscriptReader {
  return {
    read: async () => ({
      ok: false,
      reason: "unsupported",
      message: `peek not supported for ${cli} yet${why ? `: ${why}` : ""}.`,
    }),
  };
}

export const notFound = (cli: string, detail: string): TranscriptResult => ({
  ok: false,
  reason: "not_found",
  message: `No ${cli} transcript was found for this session (${detail}).`,
});

/** Largest part of a transcript file read from its end for one peek. */
export const TAIL_START_BYTES = 256 * 1024;
export const TAIL_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Read the last lines of a JSONL file, growing the window from its end until `enough` says the
 * parsed lines hold what is wanted, or the file or the byte cap is reached. A line cut by the
 * window start is dropped. Returns the lines and whether the file holds more before them.
 */
export async function readTailLines(
  path: string,
  enough: (lines: readonly string[]) => boolean,
  maxBytes = TAIL_MAX_BYTES,
): Promise<{ lines: string[]; more: boolean }> {
  const handle = await open(path, "r");
  try {
    const size = (await handle.stat()).size;
    let window = TAIL_START_BYTES;
    for (;;) {
      const len = Math.min(size, window);
      const start = size - len;
      const buf = Buffer.alloc(len);
      let got = 0;
      while (got < len) {
        const { bytesRead } = await handle.read(buf, got, len - got, start + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      let text = buf.subarray(0, got).toString("utf8");
      const cut = start > 0;
      if (cut) {
        const nl = text.indexOf("\n");
        text = nl === -1 ? "" : text.slice(nl + 1);
      }
      const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
      if (!cut || window >= maxBytes || enough(lines)) return { lines, more: cut };
      window = Math.min(maxBytes, window * 4);
    }
  } finally {
    await handle.close();
  }
}

/** The first line of a file, up to `maxBytes`. Null when the file is empty or the line is longer. */
export async function readHeadLine(path: string, maxBytes = 1024 * 1024): Promise<string | null> {
  const handle = await open(path, "r");
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a);
    if (nl === -1)
      return bytesRead > 0 && bytesRead < maxBytes ? buf.toString("utf8", 0, bytesRead) : null;
    return buf.toString("utf8", 0, nl);
  } finally {
    await handle.close();
  }
}

/** Do two directory paths name the same place, ignoring trailing separators (and case on Windows)? */
export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+$/, "");
    return platform === "win32" ? s.replace(/\\/g, "/").toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

/**
 * The last `n` entries of a JSONL transcript, oldest first. `parse` turns one parsed line into
 * zero or more entries. Lines that are not JSON are skipped.
 */
export async function tailJsonl(
  path: string,
  n: number,
  parse: (obj: Record<string, unknown>) => TranscriptEntry[],
): Promise<{ entries: TranscriptEntry[]; more: boolean }> {
  const collect = (lines: readonly string[]): TranscriptEntry[] => {
    const out: TranscriptEntry[] = [];
    for (const line of lines) {
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (isRecord(obj)) out.push(...parse(obj));
    }
    return out;
  };
  const { lines, more } = await readTailLines(path, (l) => collect(l).length > n);
  const all = collect(lines);
  return { entries: all.slice(-n), more: more || all.length > n };
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const asString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** `v` as an ISO-8601 string when it is a parsable timestamp (string or epoch milliseconds). */
export function toIso(v: unknown): string | undefined {
  const t = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** One-line description of a tool call, such as `Bash {"command":"ls"}`, clipped. */
export function describeToolCall(name: string, input: unknown, max = 400): string {
  let args = "";
  try {
    args = typeof input === "string" ? input : JSON.stringify(input ?? {});
  } catch {
    args = "";
  }
  const text = `${name} ${args}`.trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/** Is `path` a transcript path a hook may have reported: absolute, with the given extension. */
export const isTranscriptPath = (path: string, ext: string): boolean =>
  isAbsolute(path) && path.endsWith(ext) && !path.includes("\0");

/** Directories directly inside `dir`, newest modification first. Empty when `dir` is missing. */
export async function subdirsNewestFirst(dir: string): Promise<string[]> {
  return (await entriesNewestFirst(dir)).filter((e) => e.dir).map((e) => e.path);
}

/** Entries of a directory with their modification time, newest first. Empty on any error. */
export async function entriesNewestFirst(
  dir: string,
): Promise<{ path: string; name: string; dir: boolean; mtimeMs: number }[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: { path: string; name: string; dir: boolean; mtimeMs: number }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      const s = await stat(path);
      out.push({ path, name, dir: s.isDirectory(), mtimeMs: s.mtimeMs });
    } catch {
      // vanished while listing
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * Choose the transcript for a session among candidates, newest first. A transcript whose last
 * write is before the session started belongs to an earlier run, so it is skipped; of the rest the
 * most recently written wins. `slackMs` forgives clock and write-ordering skew.
 */
export function pickNewestSince<T extends { mtimeMs: number }>(
  candidates: readonly T[],
  startedAt: string,
  slackMs = 5_000,
): T | undefined {
  const since = Date.parse(startedAt);
  const floor = Number.isFinite(since) ? since - slackMs : 0;
  return candidates.filter((c) => c.mtimeMs >= floor).sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
}
