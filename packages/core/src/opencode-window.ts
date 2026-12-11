// Is an OpenCode window open for a folder? OpenCode 2 keeps a background service that loads every
// folder it has served and starts the MCP server of each, so an MCP server alone does not mean
// anyone is looking at that folder. A window is an `opencode` process (the terminal app, or
// `opencode run`) that is not the service itself, working in the folder.
import { execFile } from "node:child_process";
import { readlink } from "node:fs/promises";
import { isAbsolute, resolve, win32 } from "node:path";
import {
  argsOf,
  defaultProcessIo,
  type ProcessEntry,
  type ProcessIo,
  readProcessList,
} from "./process-info.js";

/**
 * OpenCode's subcommands that are not a window. `run` and `mini` are; a first argument that is no
 * subcommand is the folder to open.
 */
const NOT_A_WINDOW = new Set([
  "upgrade",
  "update",
  "uninstall",
  "acp",
  "api",
  "debug",
  "auth",
  "mcp",
  "plugin",
  "models",
  "stats",
  "session",
  "service",
  "reload",
  "machine",
  "pair",
  "serve",
  "web",
  "help",
]);
/** OpenCode's options that take a value, so the word after them is not the subcommand. */
const VALUE_OPTIONS = new Set([
  "--server",
  "--session",
  "-s",
  "--prompt",
  "-p",
  "--completions",
  "--log-level",
  "--model",
  "-m",
  "--agent",
  "--port",
  "--hostname",
]);

const baseName = (p: string): string =>
  (p.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase().replace(/\.(exe|cmd|js|mjs)$/, "");

/**
 * The arguments after the program named `name` (`codex`, `opencode`), or undefined when the
 * command is another program. `node .../<name>.js ...` is how npm launchers start them.
 */
export function toolArgs(argv: readonly string[], name: string): string[] | undefined {
  let i = 0;
  const first = baseName(argv[0] ?? "");
  if (first === "node" || first === "nodejs") {
    i = argv.findIndex((p, n) => n > 0 && !p.startsWith("-"));
    if (i < 0) return undefined;
  }
  if (baseName(argv[i] ?? "") !== name) return undefined;
  return argv.slice(i + 1);
}

/**
 * The first argument that is not an option or an option's value: the subcommand, the prompt or
 * the folder. Only it says what the process is: a prompt or a profile may hold any word. `plain`
 * when it came after `--`, so it cannot be a subcommand.
 */
export function firstPositional(
  args: readonly string[],
  valueOptions: ReadonlySet<string>,
): { word: string; plain: boolean } | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") {
      const next = args[i + 1];
      return next === undefined ? undefined : { word: next, plain: true };
    }
    if (!a.startsWith("-") || a === "-") return { word: a, plain: false };
    if (!a.includes("=") && valueOptions.has(a)) i++;
  }
  return undefined;
}

/** The subcommand a command line runs, if its first plain argument is one of `subcommands`. */
export function subcommandOf(
  args: readonly string[],
  valueOptions: ReadonlySet<string>,
  subcommands: ReadonlySet<string>,
): string | undefined {
  const first = firstPositional(args, valueOptions);
  return first && !first.plain && subcommands.has(first.word) ? first.word : undefined;
}

/** The value of the first of `names` (`-C dir`, `--cd dir`, `--cd=dir`, `-Cdir`), if given. */
export function optionValue(args: readonly string[], names: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") return undefined;
    for (const n of names) {
      if (a === n) return args[i + 1];
      if (n.startsWith("--") && a.startsWith(`${n}=`)) return a.slice(n.length + 1);
      if (!n.startsWith("--") && a.length > 2 && a.startsWith(n)) return a.slice(n.length);
    }
  }
  return undefined;
}

/**
 * Is this command line an OpenCode window (not the service, an MCP or ACP command, or another
 * program)? Takes the arguments one by one when the OS keeps them apart.
 */
export function isOpenCodeWindow(command: string | readonly string[]): boolean {
  const args = toolArgs(typeof command === "string" ? argsOf({ command }) : command, "opencode");
  if (!args) return false;
  return subcommandOf(args, VALUE_OPTIONS, NOT_A_WINDOW) === undefined;
}

/** The folder an OpenCode window was told to open (`opencode <dir>`), if any. */
function openCodeFolderArg(argv: readonly string[]): string | undefined {
  const args = toolArgs(argv, "opencode");
  const first = args && firstPositional(args, VALUE_OPTIONS);
  if (first === undefined || (!first.plain && (first.word === "run" || first.word === "mini")))
    return undefined;
  return first.word;
}

/**
 * The working folder of a process, or undefined when it cannot be told (a process that left, one
 * the OS will not let us read, or a Windows answer that is not in yet). `command` is the process's
 * command line, so a reused pid is not mistaken for the window it replaced.
 */
export type CwdOf = (pid: number, command?: string) => Promise<string | undefined>;

/**
 * Windows keeps a process's working folder only in that process's own memory (its PEB), so a
 * small C# class reads it with NtQueryInformationProcess and ReadProcessMemory: the same user's
 * processes allow that. `__PID__` is replaced by a positive integer. 64-bit only; a 32-bit
 * PowerShell, or a 32-bit window, prints nothing. Offsets: PROCESS_BASIC_INFORMATION.PebBaseAddress
 * at 8, PEB.ProcessParameters at 0x20, RTL_USER_PROCESS_PARAMETERS.CurrentDirectory.DosPath at 0x38.
 */
export const WINDOWS_CWD_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ConvenoCwd {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool wow);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr at, byte[] buf, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr[] info, int size, out int len);
  static byte[] Read(IntPtr h, long at, int n) {
    byte[] b = new byte[n]; IntPtr got;
    if (!ReadProcessMemory(h, new IntPtr(at), b, new IntPtr(n), out got) || got.ToInt64() != n) return null;
    return b;
  }
  public static string Of(int pid) {
    if (IntPtr.Size != 8) return null;
    IntPtr h = OpenProcess(0x1000 | 0x0010, false, pid);
    if (h == IntPtr.Zero) return null;
    try {
      bool wow;
      if (!IsWow64Process(h, out wow) || wow) return null;
      IntPtr[] pbi = new IntPtr[6]; int len;
      if (NtQueryInformationProcess(h, 0, pbi, IntPtr.Size * 6, out len) != 0) return null;
      byte[] pp = Read(h, pbi[1].ToInt64() + 0x20, 8); if (pp == null) return null;
      byte[] us = Read(h, BitConverter.ToInt64(pp, 0) + 0x38, 16); if (us == null) return null;
      int n = BitConverter.ToUInt16(us, 0);
      if (n == 0) return null;
      byte[] text = Read(h, BitConverter.ToInt64(us, 8), n); if (text == null) return null;
      return Encoding.Unicode.GetString(text);
    } finally { CloseHandle(h); }
  }
}
'@
$c = [ConvenoCwd]::Of(__PID__)
if ($c) { "cwd=$c" }
`;

/** How long a check waits for a Windows answer before counting the window for every folder. */
const WINDOWS_CWD_WAIT_MS = 3_000;
/** PowerShell can take 20 s or more to start on some computers; the answer is kept once it comes. */
const WINDOWS_CWD_TIMEOUT_MS = 60_000;
/** A failed read is tried again after this long. */
const WINDOWS_CWD_RETRY_MS = 5 * 60_000;
const WINDOWS_CWD_CACHE = 64;

export interface WindowsCwdOptions {
  run: ProcessIo["run"];
  now?: () => number;
  waitMs?: number;
}

/**
 * The Windows `CwdOf`. A window's folder does not change, so each window is read once, by one
 * PowerShell, and remembered. A check does not wait long for it: until the answer is in, the
 * window counts for every folder, as when it cannot be read at all.
 */
export function createWindowsCwdOf(opts: WindowsCwdOptions): CwdOf {
  const now = opts.now ?? Date.now;
  const known = new Map<
    string,
    { at: number; cwd?: string; pending?: Promise<string | undefined> }
  >();
  return async (pid, command) => {
    if (!Number.isInteger(pid) || pid <= 0) return undefined;
    const key = `${pid} ${command ?? ""}`;
    let entry = known.get(key);
    if (
      entry &&
      !entry.pending &&
      entry.cwd === undefined &&
      now() - entry.at > WINDOWS_CWD_RETRY_MS
    ) {
      known.delete(key);
      entry = undefined;
    }
    if (!entry) {
      const script = WINDOWS_CWD_SCRIPT.replace("__PID__", String(pid));
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      const fresh: { at: number; cwd?: string; pending?: Promise<string | undefined> } = {
        at: now(),
      };
      fresh.pending = opts
        .run(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
          WINDOWS_CWD_TIMEOUT_MS,
        )
        .catch(() => null)
        .then((out) => {
          const cwd = out == null ? undefined : /^cwd=(.+?)\s*$/m.exec(out)?.[1];
          fresh.at = now();
          if (cwd !== undefined) fresh.cwd = cwd;
          delete fresh.pending;
          return cwd;
        });
      known.set(key, fresh);
      while (known.size > WINDOWS_CWD_CACHE) {
        const oldest = known.keys().next().value;
        if (oldest === undefined) break;
        known.delete(oldest);
      }
      entry = fresh;
    }
    if (!entry.pending) return entry.cwd;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((done) => {
      timer = setTimeout(() => done(undefined), opts.waitMs ?? WINDOWS_CWD_WAIT_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([entry.pending, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

let windowsCwdOf: CwdOf | undefined;

export const defaultCwdOf: CwdOf = async (pid, command) => {
  if (process.platform === "linux") return readlink(`/proc/${pid}/cwd`).catch(() => undefined);
  if (process.platform === "win32") {
    windowsCwdOf ??= createWindowsCwdOf({ run: defaultProcessIo.run });
    return windowsCwdOf(pid, command);
  }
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

export const same: FolderMatch = (a: string, b: string, platform: NodeJS.Platform): boolean => {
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
  /** The process list to look in, when a caller shares one between checks (`sharedProcessList`). */
  list?: () => Promise<ProcessEntry[] | null>;
}

/** How a process's folder counts for the folder asked about. */
export type FolderMatch = (cwd: string, folder: string, platform: NodeJS.Platform) => boolean;

/** What a window check looks for: which processes are windows, and the folder a window names. */
export interface WindowKind {
  isWindow(argv: readonly string[]): boolean;
  /** A folder named on the command line (`codex -C dir`), relative to the process's own folder. */
  folderArg?(argv: readonly string[]): string | undefined;
}

/**
 * Is a window open for `folder`? True when one is, false when none is. Undefined when it cannot be
 * told (the process table is unreadable); callers then keep things as they are. A window whose
 * folder cannot be read (yet) counts for every folder.
 */
export async function windowOpenIn(
  folder: string,
  kind: WindowKind,
  opts: WindowCheckOptions = {},
  match: FolderMatch = same,
): Promise<boolean | undefined> {
  const io = opts.io ?? defaultProcessIo;
  const list = await (opts.list ? opts.list() : readProcessList(io, opts.timeoutMs ?? 5_000));
  if (list === null) return undefined;
  const windows = list
    .filter((e) => e.command !== undefined || e.argv !== undefined)
    .map((e) => ({ e, argv: argsOf(e) }))
    .filter((w) => kind.isWindow(w.argv));
  if (windows.length === 0) return false;
  const cwdOf = opts.cwdOf ?? defaultCwdOf;
  // A window counts for its own folder and for a folder its command line names: looser on
  // purpose, as a word taken for a folder may be something else.
  const folders = await Promise.all(
    windows.map(async ({ e, argv }): Promise<Array<string | undefined>> => {
      const named = kind.folderArg?.(argv);
      if (named !== undefined && (isAbsolute(named) || win32.isAbsolute(named))) {
        // Only the named folder: no need to read the process's own.
        if (match(named, folder, io.platform)) return [named];
      }
      const cwd = await cwdOf(e.pid, e.command).catch(() => undefined);
      if (cwd === undefined || named === undefined) return [cwd];
      const at = io.platform === "win32" ? win32.resolve(cwd, named) : resolve(cwd, named);
      return [cwd, at];
    }),
  );
  // A folder that cannot be read counts for this one: better a stray online session than a
  // window whose session goes offline.
  return folders.flat().some((f) => f === undefined || match(f, folder, io.platform));
}

/** Is an OpenCode window open in `folder`? See `windowOpenIn`. */
export function openCodeWindowOpen(
  folder: string,
  opts: WindowCheckOptions = {},
): Promise<boolean | undefined> {
  return windowOpenIn(folder, { isWindow: isOpenCodeWindow, folderArg: openCodeFolderArg }, opts);
}
