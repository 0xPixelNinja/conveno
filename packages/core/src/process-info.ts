// Process ancestry and command lines, read from the OS. Used by the MCP server (to register the
// chain of processes above it), by `conveno hook` (to look that chain up) and by `conveno daemon
// stop` (to check that a pid is the daemon). Each OS gets one cheap query, never one per level:
//   Linux    /proc/<pid>/stat, one small file per level
//   macOS    one `ps -A -o pid=,ppid=` for the whole table
//   Windows  one query of Win32_Process for the whole table: a JScript run by cscript, or when that
//            is unavailable one PowerShell call (see `readTable` for why cscript goes first)
// The OS access is injected (`ProcessIo`) so tests feed in process tables.
import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planSpawn } from "./win-spawn.js";

/** Longest ancestor chain. Matches `HOST_PIDS_MAX` in the protocol. */
export const MAX_ANCESTORS = 8;

export interface ProcessIo {
  platform: NodeJS.Platform;
  /** Read a text file. Rejects when it cannot be read. */
  readFile(path: string): Promise<string>;
  /**
   * Linux only: the names in a folder. With it the process list is read from /proc, where each
   * argument of a command line is kept apart (`ps` joins them with spaces).
   */
  readDir?(path: string): Promise<string[]>;
  /** Run a program without a shell. Resolves with its stdout, or null when it failed or timed out. */
  run(file: string, args: string[], timeoutMs: number): Promise<string | null>;
  /**
   * Windows only: run `source` as a JScript with the Windows Script Host (`cscript`). Resolves with
   * its stdout, or null when the host is missing, disabled by policy, failed or timed out.
   */
  jscript?(source: string, timeoutMs: number): Promise<string | null>;
  /**
   * Windows only: the `<pid> <ppid> <command line>` rows of `startPid` and its ancestors, nearest
   * first, at most `max` of them, from a query helper that is already running. Resolves with null
   * when the helper is missing, failed or timed out. Only a long-lived process (the daemon) has
   * one: starting a Script Host per call costs more than reading the whole table.
   */
  walk?(startPid: number, max: number, timeoutMs: number): Promise<string | null>;
}

function exec(file: string, args: string[], timeoutMs: number): Promise<string | null> {
  // On Windows the program is resolved on PATH and PATHEXT; nothing goes through a shell.
  const plan = planSpawn(file, args);
  return new Promise((resolve) => {
    execFile(
      plan.file,
      plan.args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout) => resolve(err ? null : stdout),
    );
  });
}

export const defaultProcessIo: ProcessIo = {
  platform: process.platform,
  readFile: (path) => readFile(path, "utf8"),
  readDir: (path) => readdir(path),
  run: exec,
  jscript: async (source, timeoutMs) => {
    try {
      return await exec(
        "cscript.exe",
        ["//nologo", "//E:JScript", await wmiScriptFile(source)],
        timeoutMs,
      );
    } catch {
      return null;
    }
  },
};

/**
 * cscript needs a file. One file per script, named by a hash of its content, written once and
 * kept: callers (hooks that are killed mid-run) never leave a new file behind each time.
 */
export async function wmiScriptFile(source: string, dir: string = tmpdir()): Promise<string> {
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const file = join(dir, `conveno-wmi-${hash}.js`);
  if (
    await readFile(file, "utf8").then(
      (t) => t === source,
      () => false,
    )
  )
    return file;
  // Write beside it and rename, so a concurrent reader never sees half a script.
  const part = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(part, source, { flag: "wx" });
    await rename(part, file);
  } catch (e) {
    await rm(part, { force: true }).catch(() => undefined);
    // Another process won the rename and has the script open: its copy is the same content.
    if (
      !(await readFile(file, "utf8").then(
        (t) => t === source,
        () => false,
      ))
    )
      throw e;
  }
  return file;
}

/**
 * Delete query scripts that older versions left in the temp folder (`conveno-wmi-<pid>-<hash>.js`,
 * one per call) and half-written ones. The current content-named scripts stay. Never throws.
 */
export async function cleanStaleWmiScripts(dir: string = tmpdir()): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  const stale = names.filter(
    (n) =>
      /^conveno-wmi-\d+-[0-9a-f]{8}\.js$/.test(n) ||
      /^conveno-wmi-[0-9a-f]{16}\.js\..+\.tmp$/.test(n),
  );
  let removed = 0;
  for (const n of stale) {
    if (
      await rm(join(dir, n), { force: true }).then(
        () => true,
        () => false,
      )
    )
      removed++;
  }
  return removed;
}

/** Windows: the whole process table as `<pid> <ppid> <command line>` lines, in one query. */
export const WINDOWS_TABLE_SCRIPT =
  'Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CommandLine | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }';

// The WMI moniker, as JScript source: "winmgmts:\\.\root\cimv2" with each backslash escaped.
const WMI = String.raw`GetObject("winmgmts:\\\\.\\root\\cimv2")`;
// One line per row, with line breaks inside a command line folded to spaces.
const ECHO_ROW = String.raw`String(p.CommandLine || "").replace(/[\r\n]+/g, " ")`;

/** The same table query as `WINDOWS_TABLE_SCRIPT`, as JScript for the Windows Script Host. */
export const WINDOWS_TABLE_JSCRIPT = [
  `var rows = new Enumerator(${WMI}.ExecQuery("SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process"));`,
  "for (; !rows.atEnd(); rows.moveNext()) {",
  "  var p = rows.item();",
  `  WScript.Echo(p.ProcessId + " " + p.ParentProcessId + " " + ${ECHO_ROW});`,
  "}",
  "",
].join("\n");

/** One process's command line, as JScript. `pid` must be a positive integer. */
const commandLineJscript = (pid: number): string =>
  [
    `var rows = new Enumerator(${WMI}.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE ProcessId = ${pid}"));`,
    `for (; !rows.atEnd(); rows.moveNext()) { var p = rows.item(); WScript.Echo(${ECHO_ROW}); }`,
    "",
  ].join("\n");

/**
 * A JScript that stays running: it reads `<pid> <max>` lines from stdin and, for each, writes the
 * rows of that process and its ancestors (`<pid> <ppid> <command line>`), then a `--` line. The
 * WMI connection is made once, so a request costs a few milliseconds instead of a process start.
 * It ends when stdin closes.
 */
export const WINDOWS_WALK_JSCRIPT = [
  `var svc = ${WMI};`,
  "while (!WScript.StdIn.AtEndOfStream) {",
  '  var req = WScript.StdIn.ReadLine().split(" ");',
  "  var pid = parseInt(req[0], 10), max = parseInt(req[1], 10), seen = {};",
  "  for (var i = 0; i < max && pid > 1 && !seen[pid]; i++) {",
  "    seen[pid] = true;",
  '    var rows = new Enumerator(svc.ExecQuery("SELECT ParentProcessId, CommandLine FROM Win32_Process WHERE ProcessId = " + pid));',
  "    if (rows.atEnd()) break;",
  "    var p = rows.item();",
  `    WScript.StdOut.WriteLine(pid + " " + p.ParentProcessId + " " + ${ECHO_ROW});`,
  "    pid = p.ParentProcessId;",
  "  }",
  '  WScript.StdOut.WriteLine("--");',
  "}",
  "",
].join("\n");

const powershell = (script: string): [string, string[]] => [
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", script],
];

interface Row {
  ppid: number;
  command?: string;
}

/**
 * Parse `<pid> <ppid> [command line]` lines (`ps -A -o pid=,ppid=,args=` or the PowerShell query)
 * into pid -> { ppid, command }.
 */
export function parseProcessTable(output: string): Map<number, Row> {
  const table = new Map<number, Row>();
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+(.*?))?\s*$/.exec(line);
    if (!m) continue;
    const row: Row = { ppid: Number(m[2]) };
    if (m[3]) row.command = m[3];
    table.set(Number(m[1]), row);
  }
  return table;
}

/** `/proc/<pid>/stat` is `pid (comm) state ppid ...`; comm may hold spaces and parentheses. */
export function parseProcStat(stat: string): number | undefined {
  const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  return Number.isInteger(ppid) && ppid >= 0 ? ppid : undefined;
}

export interface ProcessEntry {
  pid: number;
  /** Command line, when the OS gave one. */
  command?: string;
  /** Its arguments one by one, when the OS keeps them apart (Linux). */
  argv?: string[];
}

/**
 * The arguments of a command line. Exact when the OS gave them apart (`argv`). Otherwise split on
 * spaces, keeping a quoted part together: right for Windows, where each argument with a space is
 * quoted, and a best guess on macOS, where `ps` joins them with plain spaces.
 */
export function argsOf(entry: { command?: string; argv?: string[] }): string[] {
  if (entry.argv) return entry.argv;
  const out: string[] = [];
  for (const m of (entry.command ?? "").matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? "");
  return out;
}

export interface Ancestry {
  /** Ancestors, nearest first: the direct parent, then its parent, and so on. */
  entries: ProcessEntry[];
  /** `entries` as bare pids: the raw chain registered as `hostPids`. */
  pids: number[];
  /**
   * The CLI process: the first ancestor that is not part of launching Conveno itself (see
   * `isConvenoLauncher`). Undefined when every ancestor is a launcher.
   */
  hostPid: number | undefined;
  /**
   * False when the process table could not be read (WMI denies it to a non-admin NETWORK logon,
   * `ps` is missing, the query timed out). `entries` then holds only the direct parent, without a
   * command line, so it is taken as the host: exact, but right only when no launcher sits between.
   */
  complete: boolean;
}

// The Antigravity desktop app: Antigravity(.exe) itself, or its language server started with
// `--subclient_type hub` (the agy CLI's language server has no such flag).
const ANTIGRAVITY_APP_EXE = /(?:^|[\\/"])antigravity(?:\.exe)?"?(?:\s|$)/i;
const ANTIGRAVITY_APP_HUB = /--subclient_type[=\s]+hub\b/;

/** Does the process chain run through the Antigravity desktop app? Needs command lines; false without them. */
export function isAntigravityApp(entries: readonly ProcessEntry[]): boolean {
  return entries.some(
    (e) =>
      e.command !== undefined &&
      (ANTIGRAVITY_APP_HUB.test(e.command) || ANTIGRAVITY_APP_EXE.test(e.command)),
  );
}

/**
 * Is this process `agy remote-control serve`: agy's own program with the arguments `remote-control`
 * then `serve`? That one process holds many chats, each in its own folder (adapter README,
 * "Remote control (serve)"). Plain `agy` windows and the desktop app are not.
 */
export function isAgyServe(entry: { command?: string; argv?: string[] } | undefined): boolean {
  if (!entry) return false;
  const [exe, ...rest] = argsOf(entry);
  const name = (exe ?? "").split(/[\\/]/).pop()?.toLowerCase();
  if (name !== "agy" && name !== "agy.exe") return false;
  const i = rest.indexOf("remote-control");
  return i >= 0 && rest[i + 1] === "serve";
}

/**
 * Is this process the Antigravity desktop app's language server (the one that runs every chat's
 * hooks and starts Conveno's one MCP server)? Verified on Windows, app 2.40.0: the program is
 * `language_server.exe` (other systems may name it `language_server_<os>_<arch>`) and its arguments
 * hold `--override_ide_name antigravity` and `--subclient_type hub`. All three are required, so the
 * agy CLI's own language server (no `hub`) is not taken for it.
 */
export function isAgyAppHost(entry: { command?: string; argv?: string[] } | undefined): boolean {
  if (!entry) return false;
  const args = argsOf(entry);
  const name = (args[0] ?? "").split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (!/^language_server(?:[_.-][\w.-]*)?$/.test(name)) return false;
  const flag = (key: string, value: string): boolean =>
    args.some((a, i) => {
      if (a === `--${key}`) return args[i + 1]?.toLowerCase() === value;
      return a.toLowerCase() === `--${key}=${value}`;
    });
  return flag("override_ide_name", "antigravity") && flag("subclient_type", "hub");
}

/**
 * What kind of host holding many chats runs this process: `serve` (`agy remote-control serve`),
 * `app` (the desktop app's language server), or undefined for anything else.
 */
export function isAgyMultiChatHost(
  entry: { command?: string; argv?: string[] } | undefined,
): "serve" | "app" | undefined {
  if (isAgyServe(entry)) return "serve";
  return isAgyAppHost(entry) ? "app" : undefined;
}

export interface AncestryOptions {
  /** Process whose parents are wanted. Default: this process. */
  pid?: number;
  /** Its direct parent, when already known. Default: `process.ppid` for this process. */
  ppid?: number;
  /** Default `MAX_ANCESTORS`. */
  max?: number;
  /** Time allowed for the one process-table query. Default 5 s. */
  timeoutMs?: number;
  /** Paths of Conveno's own bin script (normally `process.argv[1]`), for launcher detection. */
  launcherPaths?: string[];
  io?: ProcessIo;
}

const norm = (text: string): string => text.replaceAll("\\", "/").toLowerCase();

/** Split a command line into tokens, keeping quoted parts together and dropping the quotes. */
function tokens(command: string): string[] {
  const out: string[] = [];
  for (const m of command.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? "");
  return out;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const VERB = String.raw`["'^]*\s+["'^]*(?:hook|mcp)(?![\w-])`;
/** `conveno`, `conveno.cmd` or `conveno.ps1`, then quotes or cmd.exe carets, then `hook` or `mcp`. */
const CLI_VERB = new RegExp(String.raw`(?:^|[\s"'/])conveno(?:\.cmd|\.ps1)?${VERB}`);
/** The `conveno.cmd` or `conveno.ps1` shim file itself, wherever it appears. */
const SHIM_FILE = /(?:^|[\s"'/^])conveno\.(?:cmd|ps1)(?![\w.-])/;
/** An installed `@conveno/cli` entry script, in any package-manager layout. */
const INSTALLED_BIN = String.raw`@conveno/cli/(?:[^\s"']*/)?bin\.js`;

/** Programs that run a command line: shells, node, and Conveno's own entry points (shims and bin). */
const LAUNCHER_EXES =
  /^-?(?:(?:ba|z|da|a|fi|k|c|tc)?sh|cmd|powershell|pwsh|env|node|nodejs|conveno(?:\.cmd|\.ps1)?)$/;

/**
 * Is this command line part of launching Conveno itself, as opposed to the CLI that hosts it?
 * Precise on purpose; a shell is skipped only when it is running a Conveno command:
 *  - a command line that runs `conveno hook ...` or `conveno mcp ...` (also `conveno.cmd`,
 *    `conveno.ps1`, or our own bin script by path): `sh -c "conveno hook claude X"`,
 *    `cmd /d /s /c ""...\conveno.cmd" hook ..."`
 *  - the cmd.exe or powershell that runs the `conveno.cmd` or `conveno.ps1` shim
 *  - node running our bin script (the installed `@conveno/cli` one, or one of `launcherPaths`)
 * Anything else, a bare shell included, is not a launcher.
 */
export function isConvenoLauncher(command: string, launcherPaths: string[] = []): boolean {
  const line = norm(command);
  const [exe, ...rest] = tokens(line);
  // Only a program that can launch a command line counts. Without this, a CLI that has the words
  // in its own arguments (`claude -p "Use the conveno MCP tools ..."`) would be taken for a
  // launcher and skipped, and the session would be registered under the process above the CLI.
  const name = exe
    ?.split("/")
    .pop()
    ?.replace(/\.exe$/, "");
  if (name === undefined || !LAUNCHER_EXES.test(name)) return false;
  if (CLI_VERB.test(line) || SHIM_FILE.test(line)) return true;
  const bins = launcherPaths.map(norm).filter((p) => p !== "");
  for (const bin of [...bins.map(escapeRe), INSTALLED_BIN]) {
    if (new RegExp(`${bin}${VERB}`).test(line)) return true;
  }
  if (!/(?:^|\/)node(?:\.exe)?$/.test(exe ?? "")) return false;
  const script = rest.find((t) => !t.startsWith("-"));
  return (
    script !== undefined && (bins.includes(script) || new RegExp(`${INSTALLED_BIN}$`).test(script))
  );
}

/**
 * Grok Build 2 runs every hook and MCP server under its own agent host: `grok` starts a supervisor
 * shell (its command line holds the word `grok-agent-host-supervisor`), which starts a node running
 * `<GROK_HOME>/runtime/<hash>/host-dist/bin/xai-grok-agent-host.cjs`. Neither is the CLI, so both
 * are skipped and the host is the `grok` process above them. A shell is skipped only for that
 * word, a node only for that script.
 */
export function isGrokAgentHost(command: string): boolean {
  const line = norm(command);
  const [exe, ...rest] = tokens(line);
  const name = exe
    ?.split("/")
    .pop()
    ?.replace(/\.exe$/, "");
  if (name === undefined) return false;
  if (/^(?:ba|z|da|a|fi|k|c|tc)?sh$/.test(name))
    return /(?:^|\s)grok-agent-host-supervisor(?:\s|$)/.test(line);
  if (name !== "node" && name !== "nodejs") return false;
  return rest.some((t) => /(?:^|\/)host-dist\/bin\/xai-grok-agent-host\.cjs$/.test(t));
}

/** The first entry that is neither a Conveno launcher nor a Grok agent host. An entry without a command line counts as host. */
export function pickHostPid(
  entries: ProcessEntry[],
  launcherPaths: string[] = [],
): number | undefined {
  return entries.find(
    (e) =>
      e.command === undefined ||
      !(isConvenoLauncher(e.command, launcherPaths) || isGrokAgentHost(e.command)),
  )?.pid;
}

function build(entries: ProcessEntry[], complete: boolean, launcherPaths: string[]): Ancestry {
  return {
    entries,
    pids: entries.map((e) => e.pid),
    hostPid: pickHostPid(entries, launcherPaths),
    complete,
  };
}

/** Extend `[first]` upwards through the table, stopping at the root, at a cycle and at `max`. */
function walk(first: number, table: ReadonlyMap<number, Row>, max: number): ProcessEntry[] {
  const entry = (pid: number): ProcessEntry => {
    const command = table.get(pid)?.command;
    return command === undefined ? { pid } : { pid, command };
  };
  const chain = [entry(first)];
  const seen = new Set([first]);
  let cur = first;
  while (chain.length < max) {
    const next = table.get(cur)?.ppid;
    // pid 0 and 1 are the kernel and init (or System Idle on Windows): never a useful ancestor.
    if (next === undefined || next <= 1 || seen.has(next)) break;
    chain.push(entry(next));
    seen.add(next);
    cur = next;
  }
  return chain;
}

/**
 * The ancestor chain of a process, with command lines, and the host pid taken from it. Never
 * throws. The direct parent is always the first entry when known, so a failed query degrades to
 * "the direct parent is the host".
 */
export async function readAncestry(opts: AncestryOptions = {}): Promise<Ancestry> {
  const io = opts.io ?? defaultProcessIo;
  const pid = opts.pid ?? process.pid;
  const ppid = opts.ppid ?? (opts.pid === undefined ? process.ppid : undefined);
  const max = opts.max ?? MAX_ANCESTORS;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const launchers = opts.launcherPaths ?? [];
  const bare = (): Ancestry =>
    build(ppid !== undefined && ppid > 0 ? [{ pid: ppid }] : [], false, launchers);
  try {
    const table =
      io.platform === "linux"
        ? await linuxTable(io, pid, ppid, max)
        : io.platform === "win32" && io.walk && ppid !== undefined && ppid > 0
          ? await walkTable(io, ppid, max, timeoutMs)
          : await readTable(io, timeoutMs);
    const parent = ppid ?? table?.get(pid)?.ppid;
    if (parent === undefined || parent <= 0 || !table || table.size === 0) return bare();
    return build(walk(parent, table, max), true, launchers);
  } catch {
    return bare();
  }
}

/** Linux has no table to read: build the part the walk needs from /proc, level by level. */
async function linuxTable(
  io: ProcessIo,
  pid: number,
  known: number | undefined,
  max: number,
): Promise<Map<number, Row> | null> {
  const table = new Map<number, Row>();
  const read = async (p: number): Promise<number | undefined> => {
    let ppid: number | undefined;
    try {
      ppid = parseProcStat(await io.readFile(`/proc/${p}/stat`));
    } catch {
      return undefined;
    }
    if (ppid === undefined) return undefined;
    const row: Row = { ppid };
    try {
      const command = (await io.readFile(`/proc/${p}/cmdline`)).split("\0").join(" ").trim();
      if (command !== "") row.command = command;
    } catch {
      // No command line: the process still counts, as a host.
    }
    table.set(p, row);
    return ppid;
  };
  const parent = known ?? (await read(pid));
  if (parent === undefined || parent <= 0) return null;
  let cur: number | undefined = parent;
  for (let i = 0; i < max && cur !== undefined && cur > 1 && !table.has(cur); i++) {
    cur = await read(cur);
  }
  // When /proc does not answer even for the parent, nothing was learned: incomplete.
  return table.size === 0 ? null : table;
}

/** The rows of `first` and its ancestors from a running query helper, or null when it did not answer. */
async function walkTable(
  io: ProcessIo,
  first: number,
  max: number,
  timeoutMs: number,
): Promise<Map<number, Row> | null> {
  const out = await io.walk?.(first, max, timeoutMs);
  const table = out == null ? null : parseProcessTable(out);
  return table && table.size > 0 ? table : null;
}

/** Time allowed to the Windows Script Host before falling back to PowerShell; it answers in well under a second. */
const WSH_TIMEOUT_MS = 10_000;

/**
 * Windows asks the Script Host first. Windows PowerShell 5.1 has to load .NET and the CIM client
 * before it can run `Get-CimInstance`, and on some machines that alone takes 18 to 37 s: on a
 * GitHub windows-latest runner every such query took the same 18 s, a one-process filter and
 * `Import-Module CimCmdlets` included, while the same WMI query through cscript took 0.1 to
 * 0.5 s. Every MCP server start and every hook runs this query, so a slow one delays a session's
 * registration and each prompt. PowerShell stays as the fallback for machines where the Script
 * Host is disabled.
 */
async function readTable(io: ProcessIo, timeoutMs: number): Promise<Map<number, Row> | null> {
  if (io.platform !== "win32") {
    const out = await io.run("ps", ["-A", "-o", "pid=,ppid=,args="], timeoutMs);
    return out === null ? null : parseProcessTable(out);
  }
  const viaWsh = await io.jscript?.(WINDOWS_TABLE_JSCRIPT, Math.min(timeoutMs, WSH_TIMEOUT_MS));
  const table = viaWsh == null ? null : parseProcessTable(viaWsh);
  if (table && table.size > 0) return table;
  const out = await io.run(...powershell(WINDOWS_TABLE_SCRIPT), timeoutMs);
  return out === null ? null : parseProcessTable(out);
}

/**
 * Every process with its command line, from the same one query the ancestry walk uses (the
 * Windows Script Host or CIM on Windows, `ps` elsewhere). Null when the table cannot be read.
 */
export async function readProcessList(
  io: ProcessIo = defaultProcessIo,
  timeoutMs = 5_000,
): Promise<ProcessEntry[] | null> {
  try {
    if (io.platform === "linux" && io.readDir) {
      const list = await procList(io, io.readDir);
      if (list !== null) return list;
    }
    const table = await readTable(io, timeoutMs);
    if (!table || table.size === 0) return null;
    return [...table].map(([pid, row]) =>
      row.command === undefined ? { pid } : { pid, command: row.command },
    );
  } catch {
    return null;
  }
}

/** Linux: every process from /proc, with its arguments kept apart. Null when /proc cannot be read. */
async function procList(
  io: ProcessIo,
  readDir: (path: string) => Promise<string[]>,
): Promise<ProcessEntry[] | null> {
  const names = await readDir("/proc").catch(() => null);
  if (names === null) return null;
  const pids = names.filter((n) => /^\d+$/.test(n)).map(Number);
  if (pids.length === 0) return null;
  return Promise.all(
    pids.map(async (pid): Promise<ProcessEntry> => {
      const raw = await io.readFile(`/proc/${pid}/cmdline`).catch(() => "");
      const argv = raw.split("\0");
      if (argv[argv.length - 1] === "") argv.pop();
      // A kernel thread, or a process that left meanwhile: no command line.
      if (argv.length === 0) return { pid };
      return { pid, command: argv.join(" "), argv };
    }),
  );
}

/**
 * A process list that several checks in a row share: it is read once, and kept for `ttlMs`. A
 * sweep that looks at many folders then reads the process table once (on Windows each read starts
 * a Script Host or a PowerShell).
 */
export function sharedProcessList(
  io: ProcessIo = defaultProcessIo,
  ttlMs = 2_000,
  timeoutMs = 5_000,
  now: () => number = Date.now,
): () => Promise<ProcessEntry[] | null> {
  let last: { at: number; list: Promise<ProcessEntry[] | null> } | undefined;
  return () => {
    const t = now();
    if (!last || t - last.at > ttlMs) last = { at: t, list: readProcessList(io, timeoutMs) };
    return last.list;
  };
}

/**
 * The command line of a process as one string, or null when the OS does not say (the process is
 * gone, or the query was denied). A null answer means "unknown", never "not the daemon".
 */
export async function readCommandLine(
  pid: number,
  io: ProcessIo = defaultProcessIo,
  timeoutMs = 5_000,
): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    let text: string | null;
    if (io.platform === "linux") {
      text = (await io.readFile(`/proc/${pid}/cmdline`)).split("\0").join(" ");
    } else if (io.platform === "win32") {
      text =
        (
          await io.jscript?.(commandLineJscript(pid), Math.min(timeoutMs, WSH_TIMEOUT_MS))
        )?.trim() ||
        (await io.run(
          ...powershell(
            `(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=${pid}" -Property CommandLine).CommandLine`,
          ),
          timeoutMs,
        ));
    } else {
      text = await io.run("ps", ["-o", "command=", "-p", String(pid)], timeoutMs);
    }
    const line = (text ?? "").trim();
    return line === "" ? null : line;
  } catch {
    return null;
  }
}

/** A long-lived Windows query helper: see `WINDOWS_WALK_JSCRIPT`. */
export interface WmiWalker {
  /**
   * The rows of `startPid` and its ancestors, or null when the helper did not answer in time.
   * Null at once, and the helper starting in the background, when it is not running yet.
   */
  walk(startPid: number, max: number, timeoutMs: number): Promise<string | null>;
  /** Start the helper now, so the first `walk` does not pay for it. */
  warm(): void;
  /** Stop the helper. A later `walk` starts a new one. */
  close(): void;
}

export interface WmiWalkerOptions {
  /** Where the script is written when the helper starts. */
  scriptPath: string;
  /** Replaces `child_process.spawn`, for tests. */
  spawnFn?: (file: string, args: string[]) => ChildProcessWithoutNullStreams;
}

/** Time the helper gets to start and connect to WMI before it counts as stuck. */
const WALKER_COLD_START_MS = 15_000;

/**
 * Runs `WINDOWS_WALK_JSCRIPT` under cscript and keeps it for later requests. One request is in
 * flight at a time. The helper takes a moment to start (a process and the WMI connection, seconds
 * on a busy machine), so the first `walk` only starts it and answers null at once; the caller reads
 * the process table itself that time, as it would without a helper. Once the helper has answered
 * its first request, `walk` goes through it. A request that times out, or a helper that dies,
 * answers null and starts the cycle again, so a wedged query never blocks the callers behind it.
 */
export function createWmiWalker(opts: WmiWalkerOptions): WmiWalker {
  const spawnFn =
    opts.spawnFn ??
    ((file, args) =>
      spawn(file, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }) as never);
  let child: ChildProcessWithoutNullStreams | undefined;
  let buffer = "";
  // The waiting request: the rows read so far, and how to finish it.
  let pending: { rows: string[]; finish: (out: string | null) => void } | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  // True once the helper has answered a request, false while it starts or after it stopped.
  let hot = false;
  let warming = false;

  const stop = (): void => {
    hot = false;
    const c = child;
    child = undefined;
    buffer = "";
    pending?.finish(null);
    if (c) {
      c.removeAllListeners();
      c.stdout.removeAllListeners();
      c.stdin.on("error", () => undefined);
      c.kill();
    }
  };

  const start = async (): Promise<ChildProcessWithoutNullStreams> => {
    if (child) return child;
    await writeFile(opts.scriptPath, WINDOWS_WALK_JSCRIPT);
    if (child) return child;
    const c = spawnFn("cscript.exe", ["//nologo", "//E:JScript", opts.scriptPath]);
    child = c;
    c.stdout.setEncoding("utf8");
    c.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const nl = buffer.indexOf("\n");
        if (nl < 0) return;
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (!pending) continue;
        if (line === "--") pending.finish(pending.rows.join("\n"));
        else pending.rows.push(line);
      }
    });
    c.stdin.on("error", () => undefined);
    c.once("error", () => {
      if (child === c) stop();
    });
    c.once("exit", () => {
      if (child === c) stop();
    });
    // The helper must not keep the daemon alive.
    c.unref();
    (c.stdout as unknown as { unref?: () => void }).unref?.();
    (c.stdin as unknown as { unref?: () => void }).unref?.();
    return c;
  };

  const request = async (pid: number, max: number, timeoutMs: number): Promise<string | null> => {
    try {
      const c = await start();
      return await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => {
          // A late answer would be taken for the next request's: start over.
          stop();
        }, timeoutMs);
        const finish = (out: string | null) => {
          clearTimeout(timer);
          if (pending?.finish === finish) pending = undefined;
          resolve(out);
        };
        pending = { rows: [], finish };
        c.stdin.write(`${pid} ${max}\n`);
      });
    } catch {
      stop();
      return null;
    }
  };

  /** Start the helper and send it one request, so it has connected to WMI when it answers. */
  const warm = (): void => {
    if (warming || hot) return;
    warming = true;
    tail = tail
      .then(async () => {
        hot = (await request(process.pid, 1, WALKER_COLD_START_MS)) !== null;
      })
      .catch(() => undefined)
      .finally(() => {
        warming = false;
      });
  };

  return {
    walk(pid, max, timeoutMs) {
      if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
      if (!hot) {
        warm();
        return Promise.resolve(null);
      }
      const run = tail.then(() =>
        request(pid, Math.max(1, Math.min(max, MAX_ANCESTORS)), timeoutMs),
      );
      tail = run.catch(() => undefined);
      return run;
    },
    warm,
    close: stop,
  };
}
