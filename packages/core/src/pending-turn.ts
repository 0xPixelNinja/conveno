import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Claude Code's notes (the hooks write them, the MCP server takes them). */
export const CLAUDE_PENDING_TURN_FOLDER = "claude-pending-turn";

/** A note older than this is from a turn long over. */
export const PENDING_TURN_MAX_AGE_MS = 10 * 60_000;

/**
 * "A turn started before this window's session registered." A CLI can run its first prompt's hook
 * before its MCP server has registered (Claude Code started with a prompt, as `conveno spawn` does),
 * so the hook finds no session and the turn would show as idle. The hook leaves one empty file per
 * conversation in `<data dir>/<folder>`; the MCP server takes it when it registers and starts the
 * turn, and the turn's end removes it. Best effort: a failure only loses the busy state of that turn.
 */
export function pendingTurn(dir: string, folder: string) {
  const file = (conversationId: string): string =>
    join(dir, folder, conversationId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128));
  return {
    async mark(conversationId: string): Promise<void> {
      try {
        const f = file(conversationId);
        await mkdir(join(f, ".."), { recursive: true });
        await writeFile(f, "");
        // Notes nobody took (another CLI running these hooks, a window that never registered).
        const now = Date.now();
        for (const name of await readdir(join(f, ".."))) {
          const g = join(f, "..", name);
          if (now - (await stat(g)).mtimeMs > PENDING_TURN_MAX_AGE_MS) await rm(g, { force: true });
        }
      } catch {
        // ignore
      }
    },
    /** True when a fresh note was there; the note is removed either way. */
    async take(conversationId: string, now = Date.now()): Promise<boolean> {
      try {
        const f = file(conversationId);
        const fresh = now - (await stat(f)).mtimeMs <= PENDING_TURN_MAX_AGE_MS;
        await rm(f, { force: true });
        return fresh;
      } catch {
        return false;
      }
    },
    async clear(conversationId: string): Promise<void> {
      await rm(file(conversationId), { force: true }).catch(() => {});
    },
  };
}
