import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { defaultIsAlive } from "./liveness.js";

/** What everyone is told while `conveno update`, or the app's update, replaces the files. */
export const UPDATING = "Conveno is updating. Try again in a minute.";

/** Longer than the install's own 10 minute limit. */
export const UPDATING_MAX_MS = 15 * 60 * 1000;

/** Leave the `updating` marker (see `updating` in paths.ts), or renew this process's own. */
export function writeUpdating(file: string, now = Date.now(), pid = process.pid): void {
  // Written whole under another name first: a reader never sees half of it.
  const temp = `${file}.${pid}`;
  writeFileSync(temp, `${JSON.stringify({ pid, startedAt: now })}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * Is an update running? A marker whose process has died, or that is older than 15 minutes, is
 * removed, so an update that was cut off never keeps Conveno from starting.
 */
export function isUpdating(file: string, now = Date.now(), isAlive = defaultIsAlive): boolean {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  try {
    const { pid, startedAt } = JSON.parse(text) as { pid?: unknown; startedAt?: unknown };
    if (
      typeof pid === "number" &&
      Number.isInteger(pid) &&
      pid > 0 &&
      typeof startedAt === "number" &&
      Math.abs(now - startedAt) <= UPDATING_MAX_MS &&
      isAlive(pid)
    ) {
      return true;
    }
  } catch {
    // Not a marker this version can read.
  }
  rmSync(file, { force: true });
  return false;
}
