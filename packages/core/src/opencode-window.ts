// Is an OpenCode window open for a folder? OpenCode 2 keeps a background service that loads every
// folder it has served and starts the MCP server of each, so an MCP server alone does not mean
// anyone is looking at that folder. A window is an `opencode` process (the terminal app, or
// `opencode run`) that is not the service itself, working in the folder.
import { execFile } from "node:child_process";
import { readlink } from "node:fs/promises";
import { resolve } from "node:path";
import {
  defaultProcessIo,
  type ProcessEntry,
  type ProcessIo,
  readProcessList,
} from "./process-info.js";

/** Arguments that make an `opencode` process something other than a window. */
const NOT_A_WINDOW = new Set(["serve", "service", "mcp", "acp", "api"]);

function words(command: string): string[] {
  const out: string[] = [];
  for (const m of command.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? "");
  return out;
}

const baseName = (p: string): string =>
  (p.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase().replace(/\.(exe|cmd|js|mjs)$/, "");

/** Is this command line an OpenCode window (not the service, an MCP or ACP command, or another program)? */
export function isOpenCodeWindow(command: string): boolean {
  const parts = words(command);
  let i = 0;
  // `node .../opencode ...`, how npm shims may start it.
  if (baseName(parts[0] ?? "") === "node" || baseName(parts[0] ?? "") === "nodejs") {
    i = parts.findIndex((p, n) => n > 0 && !p.startsWith("-"));
    if (i < 0) return false;
  }
  if (baseName(parts[i] ?? "") !== "opencode") return false;
  return !parts.slice(i + 1).some((a) => NOT_A_WINDOW.has(a));
}

/** The working folder of a process, or undefined when the OS does not say (Windows, a process that left). */
export type CwdOf = (pid: number) => Promise<string | undefined>;

export const defaultCwdOf: CwdOf = async (pid) => {
  if (process.platform === "linux") return readlink(`/proc/${pid}/cwd`).catch(() => undefined);
  if (process.platform !== "darwin") return undefined;
  return new Promise((done) => {
    execFile(
      "lsof",
      ["-a", "-d", "cwd", "-Fn", "-p", String(pid)],
      { timeout: 3_000, encoding: "utf8" },
      (err, out) => done(err ? undefined : /^n(.+)$/m.exec(out)?.[1]),
    );
  });
};

const same = (a: string, b: string, platform: NodeJS.Platform): boolean => {
  const norm = (p: string) => {
    const r = resolve(p).replace(/[\\/]+$/, "");
    return platform === "linux" ? r : r.toLowerCase();
  };
  return norm(a) === norm(b);
};

export interface WindowCheckOptions {
  io?: ProcessIo;
  cwdOf?: CwdOf;
  timeoutMs?: number;
}

/**
 * Is an OpenCode window open in `folder`? True when one is, false when none is. Undefined when it
 * cannot be told (the process table is unreadable); callers then keep things as they are. Where
 * the OS does not give a process's folder (Windows), any window counts for every folder.
 */
export async function openCodeWindowOpen(
  folder: string,
  opts: WindowCheckOptions = {},
): Promise<boolean | undefined> {
  const io = opts.io ?? defaultProcessIo;
  const list = await readProcessList(io, opts.timeoutMs ?? 5_000);
  if (list === null) return undefined;
  const windows: ProcessEntry[] = list.filter(
    (e) => e.command !== undefined && isOpenCodeWindow(e.command),
  );
  if (windows.length === 0) return false;
  const cwdOf = opts.cwdOf ?? defaultCwdOf;
  for (const w of windows) {
    const cwd = await cwdOf(w.pid);
    // A folder that cannot be read counts for this one: better a stray online session than a
    // window whose session goes offline.
    if (cwd === undefined || same(cwd, folder, io.platform)) return true;
  }
  return false;
}
