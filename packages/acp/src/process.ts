import { spawn, spawnSync } from "node:child_process";
import type { Readable, Writable } from "node:stream";

/** Set on every agent the ACP host starts. `conveno hook` exits at once when it is set. */
export const ACP_WORKER_ENV = "CONVENO_ACP_WORKER";

/** The ACP server a host runs: its pipes, and a promise of its exit. */
export interface AgentProcess {
  pid: number;
  stdin: Writable;
  stdout: Readable;
  /** Resolves once the process has exited, with its code or the signal that ended it. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** End the process and everything it started. Never throws. */
  killTree(): void;
}

export interface StartAgentOptions {
  file: string;
  args: readonly string[];
  cwd: string;
  windowsVerbatimArguments?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  /** Where the server's stderr goes. Default: this process's stderr (the host's log). */
  stderr?: Writable;
}

/**
 * End `pid` and its descendants. POSIX: the agent leads its own process group (it was started
 * detached), so the whole group gets SIGKILL. Windows has no process groups; `taskkill /T` ends the
 * tree by parent pid. Never throws: the process may be gone already.
 */
export function killProcessTree(pid: number, platform: string = process.platform): void {
  if (platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Start a CLI's ACP server with piped stdio. On POSIX it gets its own process group, so stopping
 * it ends the tools it started too. Whatever happens to the host, the server's stdin closes when
 * the host exits, and an ACP server on stdio exits when its input closes (OpenCode and the
 * SDK-based adapters document this), so a crashed host leaves no worker behind.
 */
export function startAgentProcess(opts: StartAgentOptions): Promise<AgentProcess> {
  const platform = opts.platform ?? process.platform;
  return new Promise((resolve, reject) => {
    const child = spawn(opts.file, [...opts.args], {
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      detached: platform !== "win32",
      windowsHide: true,
      // The marker tells Conveno's hooks inside this worker to stand down: the host drives turns
      // and delivery itself, and a hook's process walk could reach a session that is not this one.
      env: { ...(opts.env ?? process.env), [ACP_WORKER_ENV]: "1" },
      ...(opts.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
      child.once("exit", (code, signal) => r({ code, signal }));
    });
    child.stderr.pipe(opts.stderr ?? process.stderr, { end: false });
    // A server that exits mid-write breaks the pipe; its exit is reported through `exited`.
    child.stdin.on("error", () => undefined);
    child.once("error", (e) => reject(new Error(`Could not start ${opts.file}: ${e.message}`)));
    child.once("spawn", () => {
      const pid = child.pid;
      if (pid === undefined) {
        reject(new Error(`${opts.file} has no pid.`));
        return;
      }
      resolve({
        pid,
        stdin: child.stdin,
        stdout: child.stdout,
        exited,
        killTree: () => killProcessTree(pid, platform),
      });
    });
  });
}
