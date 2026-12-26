// "Install this AI tool for you": the install routes for each supported CLI, a runner with
// injected process I/O, and a re-check of where the CLI landed. No UI here. The routes and their
// folders are in each CLI's descriptor (core/src/clis): the vendors' own, fact-checked on
// 2026-12-01; do not add others or build commands from user text.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import {
  CLIS,
  type Env,
  findOnPath,
  type InstallDir,
  type IsFile,
  planSpawn,
  type SpawnPlan,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";

export type InstallCli = CliKind;

export interface InstallStep {
  file: string;
  args: string[];
  /** The command as a person would type it, for showing in the UI. */
  display: string;
}

export type InstallPlan =
  { installable: true; steps: InstallStep[] } | { installable: false; hint: string };

export type InstallResult = { ok: true } | { ok: false; reason: string; log: string };

export const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const NPM_DOCS_EACCES =
  "https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally";

const isWin = (platform: string): boolean => platform === "win32";

function script(platform: string, shUrl: string, psUrl: string): InstallStep {
  if (isWin(platform)) {
    const line = `irm ${psUrl} | iex`;
    return {
      file: "powershell",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", line],
      display: `powershell -NoProfile -ExecutionPolicy Bypass -Command "${line}"`,
    };
  }
  const line = `curl -fsSL ${shUrl} | bash`;
  return { file: "bash", args: ["-c", line], display: `bash -c "${line}"` };
}

function npmGlobal(platform: string, pkg: string): InstallStep {
  return {
    file: isWin(platform) ? "npm.cmd" : "npm",
    args: ["install", "-g", pkg],
    display: `npm install -g ${pkg}`,
  };
}

/** How to install `cli` on `platform`, or why Conveno cannot do it. Pure. */
export function installPlan(cli: InstallCli, platform: string): InstallPlan {
  const route = CLIS[cli].install.route;
  return {
    installable: true,
    steps: [
      route.kind === "script"
        ? script(platform, route.sh, route.ps)
        : npmGlobal(platform, route.package),
    ],
  };
}

export type UpdatePlan = { available: true; steps: InstallStep[] } | { available: false };

/**
 * Update route, only for OpenCode older than 2.2.1, the oldest release Conveno supports.
 * `opencode upgrade` stays within the installed major version; OpenCode 1 needs `--major` to reach
 * 2. An unreadable version gets no update.
 */
export function updatePlan(cli: InstallCli, installedVersion: string | undefined): UpdatePlan {
  if (cli !== "opencode" || installedVersion === undefined) return { available: false };
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(installedVersion.trim());
  if (!m) return { available: false };
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const old = major < 2 || (major === 2 && (minor < 2 || (minor === 2 && patch < 1)));
  if (!old) return { available: false };
  const args = major < 2 ? ["upgrade", "--major"] : ["upgrade"];
  return {
    available: true,
    steps: [{ file: "opencode", args, display: `opencode ${args.join(" ")}` }],
  };
}

// ---- runner -------------------------------------------------------------------------------

/** A started process. Output is stdout and stderr merged, as text. */
export interface ProcHandle {
  onData(cb: (chunk: string) => void): void;
  onClose(cb: (code: number | null) => void): void;
  onError(cb: (e: { code?: string; message: string }) => void): void;
  kill(): void;
  /** Ask it to end, so it can clean up after itself. Default: `kill`. */
  stop?(): void;
}

export interface InstallDeps {
  platform: string;
  env: Env;
  home: string;
  spawn(plan: SpawnPlan, env: Env): ProcHandle;
  isFile: IsFile;
  /** Default INSTALL_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** Real process I/O. */
export function realInstallDeps(): InstallDeps {
  const platform = process.platform;
  return {
    platform,
    env: process.env,
    home: homedir(),
    isFile: (p) => {
      try {
        return statSync(p).isFile();
      } catch {
        return false;
      }
    },
    spawn: (plan, env) => {
      const child = spawn(plan.file, plan.args, {
        env: env as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: platform !== "win32",
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
      return {
        ...(platform === "win32"
          ? {}
          : {
              stop: () => {
                try {
                  if (child.pid) process.kill(-child.pid, "SIGTERM");
                } catch {
                  // It ended by itself.
                }
              },
            }),
        onData: (cb) => {
          child.stdout?.setEncoding("utf8").on("data", cb);
          child.stderr?.setEncoding("utf8").on("data", cb);
        },
        onClose: (cb) => child.on("close", (code) => cb(code)),
        onError: (cb) =>
          child.on("error", (e) =>
            cb({ code: (e as NodeJS.ErrnoException).code, message: e.message }),
          ),
        kill: () => {
          try {
            if (platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
            else if (child.pid) {
              // Killing PowerShell alone leaves the installer it started running: end the tree.
              spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
              }).on("error", () => child.kill());
            } else child.kill();
          } catch {
            child.kill();
          }
        },
      };
    },
  };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const LOG_MAX_LINES = 200;
/** How long an installer that was asked to end may clean up. npm can wait for a slow download. */
const STOP_GRACE_MS = 3_000;

interface RunOutcome {
  code: number | null;
  timedOut: boolean;
  spawnError?: { code?: string; message: string };
  lines: string[];
}

function runOne(
  step: InstallStep,
  deps: InstallDeps,
  onProgress: (line: string) => void,
  signal?: AbortSignal,
): Promise<RunOutcome> {
  const plan = planSpawn(step.file, step.args, {
    platform: deps.platform,
    env: deps.env,
    isFile: deps.isFile,
  });
  return new Promise((resolve) => {
    const lines: string[] = [];
    let pending = "";
    let settled = false;
    let proc: ProcHandle | undefined;
    const emit = (raw: string) => {
      const line = raw.replace(ANSI, "").replace(/\r/g, "").trimEnd();
      if (line === "") return;
      lines.push(line);
      onProgress(line);
    };
    const timer = setTimeout(() => {
      proc?.kill();
      finish({ code: null, timedOut: true });
    }, deps.timeoutMs ?? INSTALL_TIMEOUT_MS);
    let grace: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (!proc) return;
      (proc.stop ?? proc.kill)();
      grace = setTimeout(() => {
        proc?.kill();
        finish({ code: null, timedOut: false });
      }, STOP_GRACE_MS);
    };
    function finish(o: Omit<RunOutcome, "lines">): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", stop);
      if (pending) emit(pending);
      resolve({ ...o, lines });
    }
    try {
      proc = deps.spawn(plan, deps.env);
    } catch (e) {
      finish({ code: null, timedOut: false, spawnError: { message: (e as Error).message } });
      return;
    }
    proc.onData((chunk) => {
      const parts = (pending + chunk).split("\n");
      pending = parts.pop() ?? "";
      for (const p of parts) emit(p);
    });
    proc.onError((e) => finish({ code: null, timedOut: false, spawnError: e }));
    proc.onClose((code) => finish({ code, timedOut: false }));
    signal?.addEventListener("abort", stop, { once: true });
  });
}

const NETWORK =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|getaddrinfo|Could not resolve host|Network is unreachable|Failed to connect|Unable to connect|remote name could not be resolved|curl: \((6|7|28|35|52|56)\)/i;
const OLD_NODE = /EBADENGINE|Unsupported engine|requires (a )?node/i;
const PERMISSION = /EACCES|EPERM|permission denied/i;
const CURL_FAILED = /curl: \((\d+)\)/;

/** One friendly line for a failed run, picked from what the process printed. */
function friendlyReason(log: string, code: number | null): string {
  if (OLD_NODE.test(log)) {
    return "Needs a newer Node. Get it from nodejs.org, then try again.";
  }
  if (PERMISSION.test(log)) {
    return `npm can't install here. Fix its permissions (no sudo): ${NPM_DOCS_EACCES}`;
  }
  if (NETWORK.test(log)) {
    return "No internet. Check your connection and try again.";
  }
  if (code === null) return "The installer didn't finish.";
  return `The installer failed (exit code ${code}).`;
}

/** Run install or update steps one after another. Stops at the first failure, or on `signal`. */
export async function runSteps(
  steps: InstallStep[],
  deps: InstallDeps,
  onProgress: (line: string) => void,
  signal?: AbortSignal,
): Promise<InstallResult> {
  const all: string[] = [];
  const fail = (reason: string): InstallResult => ({
    ok: false,
    reason,
    log: all.slice(-LOG_MAX_LINES).join("\n"),
  });
  for (const step of steps) {
    if (signal?.aborted) return fail("The install was stopped.");
    const out = await runOne(step, deps, onProgress, signal);
    all.push(...out.lines);
    if (out.timedOut) {
      return fail("The install took longer than 10 minutes, so Conveno stopped it.");
    }
    if (out.spawnError) {
      all.push(out.spawnError.message);
      if (out.spawnError.code === "ENOENT") {
        return fail(`Could not find "${step.file.replace(/\.cmd$/i, "")}" on this computer.`);
      }
      return fail(friendlyReason(out.spawnError.message, null));
    }
    const text = out.lines.join("\n");
    if (out.code !== 0) return fail(friendlyReason(text, out.code));
    // `curl ... | bash` exits 0 when curl fails, because bash only sees empty input.
    const curl = CURL_FAILED.exec(text);
    if (curl) {
      return fail(
        NETWORK.test(text)
          ? friendlyReason(text, null)
          : `The download failed (curl error ${curl[1]}).`,
      );
    }
  }
  return { ok: true };
}

/** Install `cli` using its official route. Output lines go to `onProgress`. */
export async function runInstall(
  cli: InstallCli,
  deps: InstallDeps,
  onProgress: (line: string) => void,
): Promise<InstallResult> {
  const plan = installPlan(cli, deps.platform);
  if (!plan.installable) return { ok: false, reason: plan.hint, log: "" };
  return runSteps(plan.steps, deps, onProgress);
}

// ---- find after install -------------------------------------------------------------------

/** What a command prints, stdout and stderr together. Undefined when it fails or takes 15 s. */
export function capture(
  file: string,
  args: string[],
  deps: InstallDeps,
): Promise<string | undefined> {
  const plan = planSpawn(file, args, {
    platform: deps.platform,
    env: deps.env,
    isFile: deps.isFile,
  });
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let proc: ProcHandle | undefined;
    const timer = setTimeout(() => {
      proc?.kill();
      end(undefined);
    }, 15_000);
    function end(v: string | undefined): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    }
    try {
      proc = deps.spawn(plan, deps.env);
    } catch {
      end(undefined);
      return;
    }
    proc.onData((c) => {
      out += c;
    });
    proc.onError(() => end(undefined));
    proc.onClose((code) => end(code === 0 ? out : undefined));
  });
}

/** The first line of `npm prefix -g`. Undefined on any failure. */
const npmPrefix = async (deps: InstallDeps): Promise<string | undefined> =>
  (await capture(isWin(deps.platform) ? "npm.cmd" : "npm", ["prefix", "-g"], deps))
    ?.split(/\r?\n/)[0]
    ?.trim() || undefined;

/** Folders each install route is known to use, beyond what PATH already has. */
async function extraDirs(cli: InstallCli, deps: InstallDeps): Promise<string[]> {
  const w = isWin(deps.platform);
  const p = w ? win32 : posix;
  const out: string[] = [];
  const dirs: readonly InstallDir[] = CLIS[cli].install.dirs;
  for (const dir of dirs) {
    if (dir.from === "npmPrefix") {
      const prefix = await npmPrefix(deps);
      if (prefix) out.push(w ? prefix : p.join(prefix, "bin"));
      continue;
    }
    if (dir.only && dir.only !== (w ? "win32" : "posix")) continue;
    const base =
      dir.from === "home"
        ? deps.home
        : deps.env.LOCALAPPDATA || p.join(deps.home, "AppData", "Local");
    out.push(p.join(base, ...dir.path));
  }
  return out;
}

/**
 * Where the CLI is after an install: first on the current PATH, then with PATH extended by the
 * install route's default folders. The full path, or null (the person needs a new terminal).
 */
export async function findAfterInstall(cli: InstallCli, deps: InstallDeps): Promise<string | null> {
  const search = (env: Env): string | null => {
    for (const name of CLIS[cli].binaries) {
      const hit = findOnPath(name, env, deps.platform, deps.isFile);
      if (hit) return hit;
    }
    return null;
  };
  const direct = search(deps.env);
  if (direct) return direct;
  const dirs = await extraDirs(cli, deps);
  if (dirs.length === 0) return null;
  const w = isWin(deps.platform);
  const env: Record<string, string | undefined> = {};
  let current = "";
  for (const [k, v] of Object.entries(deps.env)) {
    if (k.toLowerCase() === "path") current = v ?? "";
    else env[k] = v;
  }
  env[w ? "Path" : "PATH"] = [...dirs, current].filter(Boolean).join(w ? ";" : ":");
  return search(env);
}
