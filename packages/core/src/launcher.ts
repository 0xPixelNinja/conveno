import { readFile } from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { AdapterEnv, ConfigChange } from "./adapter.js";
import { CLIS, type LauncherCli } from "./clis/index.js";

/**
 * A tiny script in Conveno's own data dir (`~/.conveno/bin` on macOS) that starts this install (`node bin.js "$@"`). Agents run
 * it instead of `node <bin.js>`: it is short, and Grok treats a command whose first word is an
 * interpreter (`node`) as unsafe and asks before running it, which a plain script path does not.
 */
export interface Launcher {
  /** Where the launcher lives. Always set, so uninstall can find one an older setup wrote. */
  path: string;
  /** What the file holds. */
  text: string;
  /** The first `conveno` on PATH is this install, so a plain `conveno` works. */
  onPath: boolean;
  /**
   * The path would need quoting (a space, `(`, a non-ASCII letter, ...: Grok never auto-allows a
   * quoted command), or the Windows file would not be pure ASCII, so the launcher is not used and
   * the agent runs what it ran before.
   */
  spaced?: boolean;
  /** Windows: `conveno.cmd` sits next to the PATH shim, which PowerShell's execution policy never blocks. */
  cmdShim: boolean;
}

const MARKER = "Written by Conveno.";

/**
 * Would `word` have to be quoted in a hook or allow-rule command? Grok never auto-allows a quoted
 * command, so a path that needs quotes cannot use the launcher. Shared with the Grok adapter's
 * quoting, so the two never disagree. Safe unquoted: letters, digits and `_@%+=:,./\-`, plus `~`
 * anywhere but first (8.3 short names such as `JOHNSM~1`): bash expands only a leading `~`, and
 * PowerShell and cmd read a mid-word `~` literally.
 */
export const needsQuoting = (word: string): boolean => !/^(?!~)[A-Za-z0-9_@%+=:,./~-]+$/.test(word);

const launcherFile = (platform: string): string =>
  platform === "win32" ? "conveno.cmd" : "conveno";

/**
 * Where the launcher goes: `<data dir>/bin`, except on macOS, whose data dir
 * (`~/Library/Application Support/conveno`) has a space, so it is `~/.conveno/bin`.
 */
export const launcherPath = (platform: string, dataDir: string, home?: string): string =>
  platform === "darwin" && home
    ? posix.join(home, ".conveno", "bin", launcherFile(platform))
    : (platform === "win32" ? win32 : posix).join(dataDir, "bin", launcherFile(platform));

/** The launcher's content: ASCII, CRLF on Windows, a POSIX shell script elsewhere. */
export function launcherText(platform: string, node: string, bin: string): string {
  if (platform === "win32") {
    const q = (p: string) => `"${p.replace(/%/g, "%%")}"`;
    return `@rem ${MARKER} \`conveno uninstall\` removes this file.\r\n@${q(node)} ${q(bin)} %*\r\n`;
  }
  const q = (p: string) => `"${p.replace(/(["\\$`])/g, "\\$1")}"`;
  return `#!/bin/sh\n# ${MARKER} \`conveno uninstall\` removes this file.\nexec ${q(node)} ${q(bin)} "$@"\n`;
}

const slashed = (p: string, platform: string): string =>
  platform === "win32" ? p.replace(/\\/g, "/") : p;

/** Without a usable launcher: the configured command, or node and the script for a Windows shim. */
const fallback = (env: AdapterEnv): string[] => {
  const { command, bin } = env.conveno;
  return command.length > 1 || !bin || env.platform !== "win32" ? command : ["node", bin];
};

/**
 * The command an agent runs for a Conveno helper of `cli`, as words (not yet quoted). Grok keeps a
 * plain `conveno` when the PATH one is this install. A CLI with `launcher.winCmdShim`
 * (Antigravity) prefers the PATH `conveno.cmd` on Windows. In every other case it is the launcher,
 * or the configured command when no launcher is known.
 */
export function agentCommand(env: AdapterEnv, cli: LauncherCli): string[] {
  const l = env.conveno.launcher;
  if (!l) return env.conveno.command;
  const cmdShim = CLIS[cli].launcher.winCmdShim && env.platform === "win32";
  if (cmdShim && l.onPath && l.cmdShim) return ["conveno.cmd"];
  if (l.onPath && !cmdShim) return ["conveno"];
  if (l.spaced) return fallback(env);
  return [slashed(l.path, env.platform)];
}

/** Does `agentCommand` point at the launcher file. */
export const usesLauncher = (env: AdapterEnv, cli: LauncherCli): boolean => {
  const l = env.conveno.launcher;
  return (
    l !== undefined && !l.spaced && agentCommand(env, cli)[0] === slashed(l.path, env.platform)
  );
};

/** Folders to drop with the launcher once empty: `bin`, and `~/.conveno` above it on macOS. */
const pruneLevels = (path: string): number =>
  posix.basename(posix.dirname(posix.dirname(path.replace(/\\/g, "/")))) === ".conveno" ? 2 : 1;

const read = (path: string): Promise<string | null> =>
  readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });

/** Write or refresh the launcher when `cli` runs it. Undefined: nothing to do. */
export async function planLauncher(
  env: AdapterEnv,
  cli: LauncherCli,
): Promise<ConfigChange | undefined> {
  const l = env.conveno.launcher;
  if (!l || !usesLauncher(env, cli)) return undefined;
  const before = await read(l.path);
  if (before === l.text) return undefined;
  return {
    component: "hooks",
    kind: before === null ? "add" : "update",
    parts: [{ name: "Launcher", kind: before === null ? "add" : "update" }],
    path: l.path,
    before,
    after: l.text,
    pruneEmptyDir: pruneLevels(l.path),
    // A POSIX launcher has to be executable, or the agent gets "Permission denied".
    ...(env.platform === "win32" ? {} : { mode: 0o755 }),
    description:
      "Add a short launcher script in Conveno's data folder (~/.conveno/bin on macOS), so the agent runs a short command that starts this install.",
  };
}

/** Remove the launcher when it is Conveno's own file. */
export async function uninstallLauncher(env: AdapterEnv): Promise<ConfigChange | undefined> {
  const l = env.conveno.launcher;
  if (!l) return undefined;
  const before = await read(l.path);
  if (before === null || !before.includes(MARKER)) return undefined;
  return {
    component: "hooks",
    kind: "remove",
    path: l.path,
    before,
    after: "",
    description: "Remove Conveno's launcher script.",
    deleteFile: true,
    pruneEmptyDir: pruneLevels(l.path),
  };
}
