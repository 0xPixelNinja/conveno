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

/** Windows and macOS file systems ignore letter case by default. */
const foldsCase = (platform: string): boolean => platform === "win32" || platform === "darwin";

/** Is `child` the same as `parent` or inside it. Case-insensitive on Windows and macOS. */
export function isInside(parent: string, child: string, platform: string): boolean {
  const p = pathApi(platform);
  const fold = (s: string): string => (foldsCase(platform) ? s.toLowerCase() : s);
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
   * Folders where a session connected to Conveno is or was recently open (the caller's own
   * included). A helper may start in one of them or inside one.
   */
  openFolders?: readonly string[];
  /** Resolve links and junctions. Default: leave the path as it is. */
  realpath?(path: string): string;
  /**
   * Also hold an explicit directory to the allowed folders. The MCP tool sets it: its caller is an
   * agent, and an agent does not get to start a CLI anywhere on the computer. A person typing
   * `--cwd` is not held.
   */
  confineToHome: boolean;
}

/** Drop the `\\?\` prefix Windows adds to some resolved paths. */
function plain(path: string, platform: string): string {
  return platform === "win32" && /^\\\\\?\\[A-Za-z]:/.test(path) ? path.slice(4) : path;
}

/** Is `dir` the home folder, an open session's folder, or inside one. Links are followed. */
export function isAllowedFolder(dir: string, i: CwdInput): boolean {
  const real = (x: string): string => {
    try {
      return plain(i.realpath ? i.realpath(x) : x, i.platform);
    } catch {
      return x;
    }
  };
  const roots = [i.home, ...(i.openFolders ?? [])].filter((r) => r !== "");
  const realDir = real(dir);
  return roots.some(
    (r) =>
      isInside(r, dir, i.platform) ||
      isInside(real(r), realDir, i.platform) ||
      isInside(real(r), dir, i.platform) ||
      isInside(r, realDir, i.platform),
  );
}

/**
 * The directory a new session starts in: inside the user's home folder, or in or inside a folder
 * where a session connected to Conveno is open. A person's explicit `--cwd` can be anywhere.
 */
export function resolveSpawnCwd(i: CwdInput): string {
  const p = pathApi(i.platform);
  const explicit = i.cwd !== undefined && i.cwd !== "";
  const dir = p.resolve(i.callerCwd, explicit ? (i.cwd as string) : ".");
  if ((!explicit || i.confineToHome) && !isAllowedFolder(dir, i)) {
    throw new SpawnError(
      `${dir} is outside your home folder, and no session connected to Conveno is open there, so nothing is started in it.`,
      "A helper can start in your home folder, or in a folder where a tool connected to Conveno is open (or inside one). Ask the person to open a tool in that folder first, or pick a folder that fits.",
      "outside-home",
    );
  }
  if (!i.isDir(dir)) {
    throw new SpawnError(`${dir} is not a folder.`, "Check the path and try again.");
  }
  return dir;
}
