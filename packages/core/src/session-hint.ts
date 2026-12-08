import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { SessionId } from "@conveno/protocol";
import { writePrivateFile } from "./private-file.js";

/** Folder in the data dir that holds one hint per CLI window. */
export const SESSION_HINT_FOLDER = "session-hints";

/** A hint older than this is from a window long closed. */
export const SESSION_HINT_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * "This window acted as session X." An MCP server writes it after registering, keyed by its CLI,
 * the CLI's process and the folder, so the next MCP server of the same window (an MCP reconnect, a
 * restarted server) passes X as `resume.sessionId` and the daemon gives it the same session back:
 * same id, name, mail and lead role. Best effort: without it the daemon still matches by host.
 */
export function sessionHint(dir: string, cli: string, hostPid: number, cwd: string) {
  const key = createHash("sha256").update(cwd).digest("hex").slice(0, 16);
  const file = join(dir, SESSION_HINT_FOLDER, `${cli}-${hostPid}-${key}.json`);
  return {
    async read(now = Date.now()): Promise<SessionId | undefined> {
      try {
        if (now - (await stat(file)).mtimeMs > SESSION_HINT_MAX_AGE_MS) return undefined;
        const v = JSON.parse(await readFile(file, "utf8")) as { sessionId?: unknown };
        const id = SessionId.safeParse(v.sessionId);
        return id.success ? id.data : undefined;
      } catch {
        return undefined;
      }
    },
    async write(sessionId: SessionId, now = Date.now()): Promise<void> {
      try {
        await writePrivateFile(file, `${JSON.stringify({ sessionId })}\n`);
        // Hints of windows long closed.
        const folder = join(dir, SESSION_HINT_FOLDER);
        for (const name of await readdir(folder)) {
          const f = join(folder, name);
          if (now - (await stat(f)).mtimeMs > SESSION_HINT_MAX_AGE_MS) await rm(f, { force: true });
        }
      } catch {
        // ignore
      }
    },
  };
}
