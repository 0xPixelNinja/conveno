import { posix, win32 } from "node:path";
import { SpawnError } from "./command.js";

export const DEFAULT_MAX_SPAWNED = 8;
/** A spawned session may spawn, but not without end: a chain longer than this is refused. */
export const MAX_SPAWN_DEPTH = 3;
/** Longest first task. Command lines are limited (about 32 KiB on Windows, less in cmd.exe). */
export const MAX_TASK_CHARS = 16_000;

/** `CONVENO_SPAWN_MAX`, a positive integer, else the default. */
export function maxSpawned(env: Readonly<Record<string, string | undefined>>): number {
  const n = Number(env.CONVENO_SPAWN_MAX);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_SPAWNED;
}

const pathApi = (platform: string) => (platform === "win32" ? win32 : posix);

/** Is `child` the same as `parent` or inside it. Case-insensitive on Windows. */
export function isInside(parent: string, child: string, platform: string): boolean {
  const p = pathApi(platform);
  const fold = (s: string): string => (platform === "win32" ? s.toLowerCase() : s);
  const rel = p.relative(fold(p.resolve(parent)), fold(p.resolve(child)));
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
}

export interface CwdInput {
  /** `--cwd`, or the `cwd` tool argument. */
  cwd?: string | undefined;
  /** The directory the caller runs in. */
  callerCwd: string;
  home: string;
  platform: string;
  isDir(path: string): boolean;
  /**
   * Also hold an explicit directory to the home folder. The MCP tool sets it: its caller is an
   * agent, and an agent does not get to start a CLI anywhere on the machine.
   */
  confineToHome: boolean;
}

/**
 * The directory a new session starts in. Without an explicit directory the caller's own must be
 * inside the user's home, so a stray `conveno spawn` in `/` or `/etc` does nothing.
 */
export function resolveSpawnCwd(i: CwdInput): string {
  const p = pathApi(i.platform);
  const explicit = i.cwd !== undefined && i.cwd !== "";
  const dir = p.resolve(i.callerCwd, explicit ? (i.cwd as string) : ".");
  if (!explicit && !isInside(i.home, dir, i.platform)) {
    throw new SpawnError(
      `The current folder ${dir} is outside your home folder, so nothing is started here.`,
      "Pass --cwd <folder> to say where the new session should work.",
      "outside-home",
    );
  }
  if (explicit && i.confineToHome && !isInside(i.home, dir, i.platform)) {
    throw new SpawnError(
      `${dir} is outside your home folder.`,
      "Spawn from a project inside your home folder, or ask the user to run conveno spawn --cwd themselves.",
      "outside-home",
    );
  }
  if (!i.isDir(dir)) {
    throw new SpawnError(`${dir} is not a folder.`, "Check the path and try again.");
  }
  return dir;
}
