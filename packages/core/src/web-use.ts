import { createHash } from "node:crypto";
import { mkdir, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const WEB_USE_FOLDER = "opencode-web-use";

/** A folder nobody has used in OpenCode for this long counts as closed until its next prompt. */
export const WEB_USE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * "A person uses this folder through this OpenCode server without a terminal window": its web page,
 * or another client of its API. No process shows that, so the prompt hook leaves an empty file per
 * server process and folder in `<data dir>/opencode-web-use`, and the folder's MCP server counts it
 * as an open window. The server's pid is in the name, so a note ends with its server. Best effort.
 */
export function webUse(dir: string) {
  const folder = join(dir, WEB_USE_FOLDER);
  // The hook and the MCP server may name the folder differently (a link, or letter case).
  const file = async (hostPid: number, cwd: string): Promise<string> => {
    const real = await realpath(cwd).catch(() => resolve(cwd));
    const key = process.platform === "linux" ? real : real.toLowerCase();
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 32);
    return join(folder, `${hostPid}-${hash}`);
  };
  return {
    /** The person sent a prompt. */
    async mark(hostPid: number, cwd: string): Promise<void> {
      try {
        await mkdir(folder, { recursive: true });
        await writeFile(await file(hostPid, cwd), "");
        const now = Date.now();
        for (const name of await readdir(folder)) {
          const f = join(folder, name);
          if (now - (await stat(f)).mtimeMs > WEB_USE_MAX_AGE_MS) await rm(f, { force: true });
        }
      } catch {
        // ignore
      }
    },
    /** A turn ran: a note that is there stays fresh. Never makes one. */
    async touch(hostPid: number, cwd: string): Promise<void> {
      const now = new Date();
      if (await this.active(hostPid, cwd)) {
        await utimes(await file(hostPid, cwd), now, now).catch(() => {});
      }
    },
    async active(hostPid: number, cwd: string, now = Date.now()): Promise<boolean> {
      try {
        return now - (await stat(await file(hostPid, cwd))).mtimeMs <= WEB_USE_MAX_AGE_MS;
      } catch {
        return false;
      }
    },
  };
}
