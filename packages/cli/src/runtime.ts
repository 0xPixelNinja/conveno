import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import antigravityAdapter from "@conveno/adapter-antigravity";
import claudeAdapter from "@conveno/adapter-claude";
import codexAdapter from "@conveno/adapter-codex";
import copilotAdapter from "@conveno/adapter-copilot";
import cursorAdapter from "@conveno/adapter-cursor";
import grokAdapter from "@conveno/adapter-grok";
import opencodeAdapter from "@conveno/adapter-opencode";
import { createTheme, type Theme } from "@conveno/brand";
import { connect } from "@conveno/client";
import {
  dataDir,
  type Launcher,
  launcherPath,
  launcherText,
  planSpawn,
  readAncestry,
  readCommandLine,
} from "@conveno/core";
import { defaultIsAlive } from "@conveno/daemon";
import { runStdio } from "@conveno/mcp";
import type { Ctx } from "./ctx.js";
import { readAllStdin } from "./hook-entry.js";
import { type ShimIo, windowsCmdShimOnPath, windowsConvenoIsThisInstall } from "./shim.js";

/**
 * Path of the daemon's entry script: `daemon.js`, built next to `bin.js` in this package's dist.
 * Undefined when it is not there (running from source), so auto-start reports a missing program.
 */
export function resolveDaemonEntry(from: string | URL = import.meta.url): string | undefined {
  const entry = fileURLToPath(new URL("./daemon.js", from));
  return existsSync(entry) ? entry : undefined;
}

/** Path of this install's `bin.js` (a sibling of the bundled chunk that holds this code). */
export function cliBinPath(): string {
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
export function pathConvenoIsThisInstall(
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

/** The launcher script for this install, and how the PATH `conveno` relates to it. */
export function convenoLauncher(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  dir: string,
  binPath = cliBinPath(),
  nodePath = process.execPath,
  shimIo?: ShimIo,
): Launcher {
  const onPath = pathConvenoIsThisInstall(env, binPath, platform, shimIo);
  return {
    path: launcherPath(platform, dir),
    text: launcherText(platform, nodePath, binPath),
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
  return new Promise((resolve) => {
    rl.question(`${theme.status("prompt")} ${question} ${choices} `, (answer) => {
      rl.close();
      const a = answer.trim().toLowerCase();
      resolve(a === "" ? defaultYes : a === "y" || a === "yes");
    });
  });
}

/** Ask for one line of text, with the same readline handling as `ask`. */
export function promptLine(
  theme: Theme,
  question: string,
  io: PromptIo = { input: process.stdin, output: process.stderr },
): Promise<string> {
  const rl = createInterface({ input: io.input, output: io.output });
  return new Promise((resolve) => {
    rl.question(`${theme.status("prompt")} ${question} `, (answer) => {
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
      launcher: convenoLauncher(env, platform, dir),
    },
    adapters: [
      claudeAdapter,
      codexAdapter,
      opencodeAdapter,
      cursorAdapter,
      copilotAdapter,
      antigravityAdapter,
      grokAdapter,
    ],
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
    runMcp: runStdio,
    hookTimeoutMs: 2_000,
  };
}
