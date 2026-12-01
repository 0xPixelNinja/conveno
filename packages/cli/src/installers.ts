// "Install this AI tool for you": the install routes for each supported CLI, a runner with
// injected process I/O, and a re-check of where the CLI landed. No UI here. The routes are the
// vendors' own, fact-checked on 2026-12-01; do not add others or build commands from user text.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { type Env, findOnPath, type IsFile, planSpawn, type SpawnPlan } from "@conveno/core";

export type InstallCli =
  | "claude"
  | "codex"
  | "copilot"
  | "opencode"
  | "grok"
  | "antigravity"
  | "cursor";

export interface InstallStep {
  file: string;
  args: string[];
  /** The command as a person would type it, for showing in the UI. */
  display: string;
}

export type InstallPlan =
  | { installable: true; steps: InstallStep[] }
  | { installable: false; hint: string };

export type InstallResult = { ok: true } | { ok: false; reason: string; log: string };

const COPILOT_MIN_NODE = 22;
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

/** Major version of a Node version string such as "v22.4.0" or "22.4.0". NaN when unreadable. */
function nodeMajor(version: string): number {
  return Number.parseInt(version.replace(/^v/i, ""), 10);
}

/** How to install `cli` on `platform`, or why Conveno cannot do it. Pure. */
export function installPlan(cli: InstallCli, platform: string, nodeVersion: string): InstallPlan {
  switch (cli) {
    case "claude":
      return {
        installable: true,
        steps: [script(platform, "https://claude.ai/install.sh", "https://claude.ai/install.ps1")],
      };
    case "codex":
      return { installable: true, steps: [npmGlobal(platform, "@openai/codex")] };
    case "copilot": {
      if (!(nodeMajor(nodeVersion) >= COPILOT_MIN_NODE)) {
        return {
          installable: false,
          hint: `GitHub Copilot CLI needs Node ${COPILOT_MIN_NODE} or newer, and this computer has Node ${nodeVersion.replace(/^v/i, "")}. Update Node from nodejs.org, then run conveno setup again.`,
        };
      }
      return { installable: true, steps: [npmGlobal(platform, "@github/copilot")] };
    }
    case "opencode":
      // @opencode/cli is OpenCode 2. The old opencode-ai package is the 1.x line: never install it.
      return { installable: true, steps: [npmGlobal(platform, "@opencode/cli")] };
    case "grok":
      return {
        installable: true,
        steps: [script(platform, "https://x.ai/cli/install.sh", "https://x.ai/cli/install.ps1")],
      };
    case "antigravity":
      return {
        installable: true,
        steps: [
          script(
            platform,
            "https://antigravity.google/cli/install.sh",
            "https://antigravity.google/cli/install.ps1",
          ),
        ],
      };
    case "cursor":
      return {
        installable: false,
        hint: "Install Cursor's CLI from cursor.com, then run conveno setup again.",
      };
  }
}

export type UpdatePlan = { available: true; steps: InstallStep[] } | { available: false };

/**
 * Update route, only for opencode below 2.4. `opencode upgrade` moves within the installed major
 * version; OpenCode 1 needs `--major` to reach 2 (reference/src/opencode cmd/upgrade.ts). An
 * unreadable version gets no update.
 */
export function updatePlan(cli: InstallCli, installedVersion: string | undefined): UpdatePlan {
  if (cli !== "opencode" || installedVersion === undefined) return { available: false };
  const m = /^v?(\d+)\.(\d+)/.exec(installedVersion.trim());
  if (!m) return { available: false };
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major > 2 || (major === 2 && minor >= 4)) return { available: false };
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
}

export interface InstallDeps {
  platform: string;
  env: Env;
  home: string;
  nodeVersion: string;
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
    nodeVersion: process.versions.node,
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
    function finish(o: Omit<RunOutcome, "lines">): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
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
  });
}

const NETWORK =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|getaddrinfo|Could not resolve host|Network is unreachable|Failed to connect|Unable to connect|remote name could not be resolved|curl: \((6|7|28|35|52|56)\)/i;
const OLD_NODE = /EBADENGINE|Unsupported engine|requires (a )?node/i;
const PERMISSION = /EACCES|EPERM|permission denied/i;
const CURL_FAILED = /curl: \((\d+)\)/;

/** One friendly line for a failed run, picked from what the process printed. */
export function friendlyReason(log: string, code: number | null): string {
  if (OLD_NODE.test(log)) {
    return "This tool needs a newer version of Node. Update Node from nodejs.org, then run conveno setup again.";
  }
  if (PERMISSION.test(log)) {
    return `npm is not allowed to install here. Fix npm's folder permissions (do not use sudo): ${NPM_DOCS_EACCES}`;
  }
  if (NETWORK.test(log)) {
    return "Could not reach the internet. Check your connection and try again.";
  }
  if (code === null) return "The installer did not finish.";
  return `The installer failed (exit code ${code}).`;
}

/** Run install or update steps one after another. Stops at the first failure. */
export async function runSteps(
  steps: InstallStep[],
  deps: InstallDeps,
  onProgress: (line: string) => void,
): Promise<InstallResult> {
  const all: string[] = [];
  const fail = (reason: string): InstallResult => ({
    ok: false,
    reason,
    log: all.slice(-LOG_MAX_LINES).join("\n"),
  });
  for (const step of steps) {
    const out = await runOne(step, deps, onProgress);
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
  const plan = installPlan(cli, deps.platform, deps.nodeVersion);
  if (!plan.installable) return { ok: false, reason: plan.hint, log: "" };
  return runSteps(plan.steps, deps, onProgress);
}

// ---- find after install -------------------------------------------------------------------

const BINARIES: Record<InstallCli, readonly string[]> = {
  claude: ["claude"],
  codex: ["codex"],
  copilot: ["copilot"],
  opencode: ["opencode"],
  grok: ["grok"],
  antigravity: ["agy"],
  cursor: ["cursor-agent", "agent"],
};

/** Run `npm prefix -g` and return its first output line. Undefined on any failure. */
function npmPrefix(deps: InstallDeps): Promise<string | undefined> {
  const plan = planSpawn(isWin(deps.platform) ? "npm.cmd" : "npm", ["prefix", "-g"], {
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
    proc.onClose((code) =>
      end(code === 0 ? out.split(/\r?\n/)[0]?.trim() || undefined : undefined),
    );
  });
}

/** Folders each install route is known to use, beyond what PATH already has. */
async function extraDirs(cli: InstallCli, deps: InstallDeps): Promise<string[]> {
  const w = isWin(deps.platform);
  const p = w ? win32 : posix;
  const local = p.join(deps.home, ".local", "bin");
  switch (cli) {
    case "claude":
      return [local];
    case "antigravity":
      return w
        ? [p.join(deps.env.LOCALAPPDATA || p.join(deps.home, "AppData", "Local"), "agy", "bin")]
        : [local];
    case "grok":
      // The script's default BIN_DIR: ~/.grok/bin (install.sh), %USERPROFILE%\.grok\bin (install.ps1).
      return [p.join(deps.home, ".grok", "bin")];
    case "codex":
    case "copilot":
    case "opencode": {
      const prefix = await npmPrefix(deps);
      if (!prefix) return [];
      return [w ? prefix : p.join(prefix, "bin")];
    }
    case "cursor":
      return [];
  }
}

/**
 * Where the CLI is after an install: first on the current PATH, then with PATH extended by the
 * install route's default folders. The full path, or null (the person needs a new terminal).
 */
export async function findAfterInstall(cli: InstallCli, deps: InstallDeps): Promise<string | null> {
  const search = (env: Env): string | null => {
    for (const name of BINARIES[cli]) {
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
