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
import { defaultProcessIo, readProcessList } from "./process-info.js";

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

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The conversation a window was started to resume (`codex resume <id>`), lower case, if it names one. */
export function codexResumeId(command: string): string | undefined {
  if (!isCodexWindow(command)) return undefined;
  const parts = words(command);
  const at = parts.indexOf("resume");
  if (at < 0) return undefined;
  const id = parts.slice(at + 1).find((a) => THREAD_ID.test(a));
  return id?.toLowerCase();
}

/**
 * The conversations that open Codex windows were started to resume. Undefined when the process
 * table cannot be read. A window that was not started with `codex resume <id>` names none: it is
 * a new conversation, or one Codex tells Conveno about itself.
 */
export async function codexResumedThreads(
  opts: Pick<WindowCheckOptions, "io" | "timeoutMs"> = {},
): Promise<string[] | undefined> {
  const io = opts.io ?? defaultProcessIo;
  const list = await readProcessList(io, opts.timeoutMs ?? 5_000);
  if (list === null) return undefined;
  const out: string[] = [];
  for (const e of list) {
    const id = e.command === undefined ? undefined : codexResumeId(e.command);
    if (id !== undefined) out.push(id);
  }
  return out;
}
