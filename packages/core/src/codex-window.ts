// Is a Codex window open for a folder? Codex keeps one background server for every window, and a
// conversation stays loaded in it for a while after its window quit, so the server alone does not
// mean anyone is looking at the folder. A window is a `codex` process (the terminal app) that is
// not the server, an MCP or hook command, or a one-off command such as `codex queue`.
import { resolve } from "node:path";
import {
  type FolderMatch,
  same,
  type WindowCheckOptions,
  windowOpenIn,
} from "./opencode-window.js";

/** Arguments that make a `codex` process something other than a window. */
const NOT_A_WINDOW = new Set([
  "app-server",
  "mcp",
  "mcp-server",
  "exec",
  "e",
  "queue",
  "proxy",
  "login",
  "logout",
  "completion",
  "doctor",
  "features",
  "plugin",
  "apply",
  "cloud",
  "sandbox",
  "debug",
  "review",
  "remote-control",
]);

function words(command: string): string[] {
  const out: string[] = [];
  for (const m of command.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? "");
  return out;
}

const baseName = (p: string): string =>
  (p.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase().replace(/\.(exe|cmd|js|mjs)$/, "");

/** Is this command line a Codex window (not the server, an MCP or hook command, or another program)? */
export function isCodexWindow(command: string): boolean {
  const parts = words(command);
  let i = 0;
  // `node .../codex.js ...`, how the npm launcher starts it.
  if (baseName(parts[0] ?? "") === "node" || baseName(parts[0] ?? "") === "nodejs") {
    i = parts.findIndex((p, n) => n > 0 && !p.startsWith("-"));
    if (i < 0) return false;
  }
  if (baseName(parts[i] ?? "") !== "codex") return false;
  return !parts.slice(i + 1).some((a) => NOT_A_WINDOW.has(a));
}

/**
 * A window's folder is the folder of its conversation, or one inside it or around it (`codex -C`
 * names a folder in the same project). Looser than equal on purpose: a window that is open must
 * never be taken for closed.
 */
const nearby: FolderMatch = (cwd, folder, platform) => {
  if (same(cwd, folder, platform)) return true;
  const norm = (p: string) => {
    const r = resolve(p).replaceAll("\\", "/").replace(/\/+$/, "");
    return platform === "linux" ? r : r.toLowerCase();
  };
  const a = `${norm(cwd)}/`;
  const b = `${norm(folder)}/`;
  return a.startsWith(b) || b.startsWith(a);
};

/**
 * Is a Codex window open in `folder`? True when one is, false when none is, undefined when it
 * cannot be told (callers then change nothing).
 */
export function codexWindowOpen(
  folder: string,
  opts: WindowCheckOptions = {},
): Promise<boolean | undefined> {
  return windowOpenIn(folder, isCodexWindow, opts, nearby);
}
