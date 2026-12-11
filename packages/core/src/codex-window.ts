// Is a Codex window open for a folder? Codex keeps one background server for every window, and a
// conversation stays loaded in it for a while after its window quit, so the server alone does not
// mean anyone is looking at the folder. A window is a `codex` process (the terminal app) that is
// not the server, an MCP or hook command, or a one-off command such as `codex queue`.
import { resolve } from "node:path";
import {
  type FolderMatch,
  optionValue,
  same,
  subcommandOf,
  toolArgs,
  type WindowCheckOptions,
  windowOpenIn,
} from "./opencode-window.js";
import { argsOf, defaultProcessIo, readProcessList } from "./process-info.js";

/**
 * Codex's subcommands that are not a window. A window is `codex` with no subcommand, with a
 * prompt, or `codex resume` / `codex fork`. Only the first argument that is not an option counts:
 * `codex "review and apply the fix"` or `codex --profile debug` is a window.
 */
const NOT_A_WINDOW = new Set([
  "agents",
  "tcp-tunnel",
  "exec",
  "e",
  "review",
  "login",
  "git-credential",
  "logout",
  "mcp",
  "mcp-server",
  "plugin",
  "app-server",
  "remote-control",
  "app",
  "completion",
  "update",
  "doctor",
  "sandbox",
  "debug",
  "execpolicy",
  "apply",
  "a",
  "queue",
  "archive",
  "delete",
  "migrate-rollouts",
  "migrate-nfs-db",
  "unarchive",
  "cloud",
  "proxy",
  "responses-api-proxy",
  "exec-server",
  "features",
  "help",
]);

/** Codex's options that take a value, so the word after them is not the subcommand or prompt. */
const VALUE_OPTIONS = new Set([
  "-c",
  "--config",
  "--enable",
  "--disable",
  "--remote",
  "--remote-auth-token-env",
  "--env",
  "-i",
  "--image",
  "-m",
  "--model",
  "--local-provider",
  "-p",
  "--profile",
  "-s",
  "--sandbox",
  "-C",
  "--cd",
  "--add-dir",
  "-a",
  "--ask-for-approval",
]);

const asArgs = (command: string | readonly string[]): readonly string[] =>
  typeof command === "string" ? argsOf({ command }) : command;

/**
 * Is this command line a Codex window (not the server, an MCP or hook command, or another
 * program)? Takes the arguments one by one when the OS keeps them apart.
 */
export function isCodexWindow(command: string | readonly string[]): boolean {
  const args = toolArgs(asArgs(command), "codex");
  if (!args) return false;
  return subcommandOf(args, VALUE_OPTIONS, NOT_A_WINDOW) === undefined;
}

/** The folder a Codex window was told to work in (`-C dir`, `--cd dir`), if any. */
function codexFolderArg(argv: readonly string[]): string | undefined {
  const args = toolArgs(argv, "codex");
  return args && optionValue(args, ["--cd", "-C"]);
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
  return windowOpenIn(folder, { isWindow: isCodexWindow, folderArg: codexFolderArg }, opts, nearby);
}

const RESUME = new Set(["resume"]);
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The conversation a window was started to resume (`codex resume <id>`), lower case, if it names one. */
export function codexResumeId(command: string | readonly string[]): string | undefined {
  if (!isCodexWindow(command)) return undefined;
  const args = toolArgs(asArgs(command), "codex") ?? [];
  if (subcommandOf(args, VALUE_OPTIONS, RESUME) === undefined) return undefined;
  const at = args.indexOf("resume");
  const id = args.slice(at + 1).find((a) => THREAD_ID.test(a));
  return id?.toLowerCase();
}

/**
 * The conversations that open Codex windows were started to resume. Undefined when the process
 * table cannot be read. A window that was not started with `codex resume <id>` names none: it is
 * a new conversation, or one Codex tells Conveno about itself.
 */
export async function codexResumedThreads(
  opts: Pick<WindowCheckOptions, "io" | "timeoutMs" | "list"> = {},
): Promise<string[] | undefined> {
  const io = opts.io ?? defaultProcessIo;
  const list = await (opts.list ? opts.list() : readProcessList(io, opts.timeoutMs ?? 5_000));
  if (list === null) return undefined;
  const out: string[] = [];
  for (const e of list) {
    if (e.command === undefined && e.argv === undefined) continue;
    const id = codexResumeId(argsOf(e));
    if (id !== undefined) out.push(id);
  }
  return out;
}
