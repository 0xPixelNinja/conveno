import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir } from "./paths.js";

/** Markers older than this belong to sessions that are long gone. */
export const ASKED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Best effort: deletes the markers in `dir` not touched for `ASKED_MAX_AGE_MS`. */
export async function pruneAsked(dir: string, now = Date.now()): Promise<void> {
  try {
    for (const name of await readdir(dir)) {
      try {
        const f = join(dir, name);
        if (now - (await stat(f)).mtimeMs > ASKED_MAX_AGE_MS) await rm(f, { force: true });
      } catch {
        // Skip a marker that cannot be read or removed.
      }
    }
  } catch {
    // No directory yet.
  }
}

/**
 * The key of an ask that is made once per session and conversation: a window's session moves
 * between conversations, and a helper started for one does not serve the next. Without a
 * conversation id, the session alone.
 */
export const askedKey = (sessionId: string, conversationId?: string): string =>
  conversationId === undefined || conversationId === ""
    ? sessionId
    : `${sessionId}_${conversationId}`;

/**
 * "Asked once per session" for a Stop hook request: one empty file per Conveno session in
 * `<data dir>/<folder>`. Best effort both ways: a failure only means the request can repeat.
 */
export function askedMarker(
  folder: string,
  /** Conveno's data dir; default: this process's. */
  base?: string,
): {
  wasAsked(sessionId: string): Promise<boolean>;
  markAsked(sessionId: string): Promise<void>;
  /** True when the marker was there; it is gone afterwards. Use it for a one-time flag. */
  take(sessionId: string): Promise<boolean>;
} {
  const file = (sessionId: string): string =>
    join(
      base ?? dataDir(process.platform, process.env, homedir()),
      folder,
      sessionId.replace(/[^A-Za-z0-9_-]/g, "_"),
    );
  return {
    async wasAsked(sessionId) {
      try {
        await readFile(file(sessionId));
        return true;
      } catch {
        return false;
      }
    },
    async markAsked(sessionId) {
      try {
        const f = file(sessionId);
        await mkdir(join(f, ".."), { recursive: true });
        await writeFile(f, "");
        await pruneAsked(join(f, ".."));
      } catch {
        // ignore
      }
    },
    async take(sessionId) {
      try {
        await rm(file(sessionId));
        return true;
      } catch {
        return false;
      }
    },
  };
}
