import { execFile, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, win32 } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createTheme, type Theme } from "@conveno/brand";
import { connect } from "@conveno/client";
import {
  createUsage,
  dataDir,
  defaultIsAlive,
  type Launcher,
  launcherPath,
  launcherText,
  needsQuoting,
  planSpawn,
  readAncestry,
  readCommandLine,
} from "@conveno/core";
import { adapterList } from "./adapters.js";
import type { Ctx } from "./ctx.js";
import { PromptCancelled } from "./fmt.js";
import { readAllStdin } from "./hook-entry.js";
import { type ShimIo, windowsCmdShimOnPath, windowsConvenoIsThisInstall } from "./shim.js";
import { VERSION } from "./version.js";

/**
 * Path of the daemon's entry script: `daemon.js`, built next to `bin.js` in this package's dist.
 * Undefined when it is not there (running from source), so auto-start reports a missing program.
 */
export function resolveDaemonEntry(from: string | URL = import.meta.url): string | undefined {
  const entry = fileURLToPath(new URL("./daemon.js", from));
  return existsSync(entry) ? entry : undefined;
}

/** Path of this install's `bin.js` (a sibling of the bundled chunk that holds this code). */
function cliBinPath(): string {
  return fileURLToPath(new URL("./bin.js", import.meta.url));
}

const real = (p: string): string | undefined => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};

/**
 * The first `conveno` on PATH, when it is a link to this very install. On Windows that is a
 * `.cmd` or `.ps1` shim, which is read to see which script it starts.
 */
function pathConvenoIsThisInstall(
  env: Readonly<Record<string, string | undefined>>,
  binPath: string,
  platform: NodeJS.Platform,
  shimIo?: ShimIo,
): boolean {
  if (platform === "win32") return windowsConvenoIsThisInstall(env, binPath, shimIo);
  const mine = real(binPath);
  if (!mine) return false;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "conveno");
    if (existsSync(candidate)) return real(candidate) === mine;
  }
  return false;
}

export function convenoCommand(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  binPath = cliBinPath(),
  nodePath = process.execPath,
  shimIo?: ShimIo,
): string[] {
  return pathConvenoIsThisInstall(env, binPath, platform, shimIo)
    ? ["conveno"]
    : [nodePath, binPath];
}

/** The 8.3 short form of a Windows path, or the path itself when it cannot be read. */
export function windowsShortPath(
  path: string,
  run: (command: string) => string = (c) =>
    spawnSync("cmd", ["/d", "/c", c], {
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: true,
    }).stdout ?? "",
  exists: (p: string) => boolean = existsSync,
): string {
  // The launcher's folder may not exist yet: shorten the nearest folder that does.
  let head = path;
  const tail: string[] = [];
  while (!exists(head)) {
    const up = win32.dirname(head);
    if (up === head) return path;
    tail.unshift(win32.basename(head));
    head = up;
  }
  try {
    const short = run(`for %I in ("${head}") do @echo %~sI`).trim();
    return short ? win32.join(short, ...tail) : path;
  } catch {
    return path;
  }
}

const isAscii = (s: string): boolean => /^[\x20-\x7e]*$/.test(s);

/** The launcher script for this install, and how the PATH `conveno` relates to it. */
export function convenoLauncher(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  dir: string,
  binPath = cliBinPath(),
  nodePath = process.execPath,
  shimIo?: ShimIo,
  home = homedir(),
  shortPath: (p: string) => string = windowsShortPath,
): Launcher {
  const onPath = pathConvenoIsThisInstall(env, binPath, platform, shimIo);
  // Grok never auto-allows a quoted command, so the path must need no quoting (no space, `(`,
  // non-ASCII letter, ...). Windows tries the 8.3 short name first; `~` in it is fine unquoted.
  const win = platform === "win32";
  const plain = (p: string): boolean => !needsQuoting(win ? p.replace(/\\/g, "/") : p);
  let path = launcherPath(platform, dir, home);
  if (win && !plain(path)) path = shortPath(path);
  // cmd reads the .cmd file in the OEM code page, so it must be pure ASCII: short paths, or none.
  let node = nodePath;
  let bin = binPath;
  let ascii = true;
  if (win) {
    const short = (p: string): string => (isAscii(p) ? p : shortPath(p));
    node = short(node);
    bin = short(bin);
    ascii = isAscii(node) && isAscii(bin);
  }
  return {
    path,
    ...(!plain(path) || !ascii ? { spaced: true } : {}),
    text: launcherText(platform, node, bin),
    onPath,
    cmdShim: platform === "win32" && onPath && windowsCmdShimOnPath(env, shimIo),
  };
}

function exec(cmd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  const plan = planSpawn(cmd, args);
  return new Promise((resolve, reject) => {
    execFile(
      plan.file,
      plan.args,
      {
        timeout: 15_000,
        windowsHide: true,
        encoding: "utf8",
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout) => {
        if (!err) return resolve({ code: 0, stdout });
        const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
        if (typeof code === "number") return resolve({ code, stdout: stdout ?? "" });
        reject(err);
      },
    );
  });
}

/** Where `ask` reads the answer and writes the question. Tests pass fake streams. */
export interface PromptIo {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

/**
 * Ask a yes/no question. The readline interface is closed before the answer is returned, which
 * pauses stdin, so nothing started afterwards (a CLI's own `mcp add` command) shares it.
 */
export function ask(
  theme: Theme,
  question: string,
  defaultYes: boolean,
  io: PromptIo = { input: process.stdin, output: process.stderr },
): Promise<boolean> {
  const rl = createInterface({ input: io.input, output: io.output });
  const choices = theme.paint("quiet", defaultYes ? "[Y/n]" : "[y/N]");
  return new Promise((resolve, reject) => {
    let answered = false;
    rl.on("close", () => {
      if (!answered) reject(new PromptCancelled());
    });
    rl.question(`${theme.status("prompt")} ${question} ${choices} `, (answer) => {
      answered = true;
      rl.close();
      const a = answer.trim().toLowerCase();
      resolve(a === "" ? defaultYes : a === "y" || a === "yes");
    });
  });
}

/** Ask for one line of text, with the same readline handling as `ask`. */
function promptLine(
  theme: Theme,
  question: string,
  io: PromptIo = { input: process.stdin, output: process.stderr },
): Promise<string> {
  const rl = createInterface({ input: io.input, output: io.output });
  return new Promise((resolve, reject) => {
    let answered = false;
    rl.on("close", () => {
      if (!answered) reject(new PromptCancelled());
    });
    rl.question(`${theme.status("prompt")} ${question} `, (answer) => {
      answered = true;
      rl.close();
      resolve(answer.trim());
    });
  });
}

export function createRuntimeCtx(): Ctx {
  const home = homedir();
  const env = process.env;
  const platform = process.platform;
  const theme = createTheme();
  const daemonEntry = resolveDaemonEntry();
  const dir = dataDir(platform, env, home);
  return {
    home,
    platform,
    cwd: process.cwd(),
    env,
    dataDir: dir,
    ...(daemonEntry ? { daemonEntry } : {}),
    conveno: {
      command: convenoCommand(env, platform),
      bin: cliBinPath(),
      launcher: convenoLauncher(env, platform, dir, undefined, undefined, undefined, home),
    },
    adapters: adapterList(),
    spawnRunner: [process.execPath, cliBinPath()],
    exec,
    theme,
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    interactive: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    confirm: (q, d) => ask(theme, q, d),
    prompt: (q) => promptLine(theme, q),
    now: () => new Date(),
    readStdin: readAllStdin,
    connect,
    ancestry: (timeoutMs) =>
      readAncestry({ timeoutMs, launcherPaths: process.argv[1] ? [process.argv[1]] : [] }),
    isAlive: defaultIsAlive,
    commandLineOf: (pid) => readCommandLine(pid),
    kill: (pid) => process.kill(pid),
    stopTimeoutMs: 5_000,
    // The MCP SDK is large; only `conveno mcp` needs it.
    runMcp: async (o) => (await import("@conveno/mcp")).runStdio(o),
    hookTimeoutMs: 2_000,
    usage: createUsage({ dataDir: dir, env, now: () => new Date(), version: VERSION }),
  };
}
