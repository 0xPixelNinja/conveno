// The entry of `conveno hook`. A hook runs at the end of every turn and must be quick, so this
// file imports only what a hook needs: the adapters, the daemon client and the hook itself. It
// leaves out the MCP server, the ACP host, the daemon and the other commands, which load far more
// code than a hook ever runs. `bin.ts` imports it on demand.

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { connect, startViaWmi } from "@conveno/client";
import { dataDir, hookLogPath, readAncestry } from "@conveno/core";
import { adapterList } from "./adapters.js";
import { type HookCtx, runHook } from "./hook.js";

export function readAllStdin(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => {
      data += c;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

/** `kill(pid, 0)` liveness: EPERM means the process exists but belongs to someone else. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Runs this same conveno with `args`, detached: its own session, no terminal, outliving the hook
 * (a hook runner ends the hook's process group at its time limit). On Windows a hook runner ends
 * the hook's job object instead, so WMI starts it outside any job; a plain detached start is the
 * fallback. Nothing is logged.
 */
async function startBackground(args: string[]): Promise<void> {
  const entry = process.argv[1];
  if (!entry) return;
  const node = process.execPath;
  if (process.platform === "win32") {
    if (await startViaWmi({ node, entry, args, env: process.env, cwd: process.cwd() })) return;
  }
  const child = spawn(node, [entry, ...args], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => undefined);
  child.unref();
}

export function createHookCtx(): HookCtx {
  const launcherPaths = process.argv[1] ? [process.argv[1]] : [];
  const data = dataDir(process.platform, process.env, homedir());
  return {
    dataDir: data,
    // On by default; CONVENO_HOOK_LOG=0 turns it off.
    ...(process.env.CONVENO_HOOK_LOG === "0" ? {} : { hookLog: hookLogPath(data) }),
    adapters: adapterList(),
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    readStdin: readAllStdin,
    connect,
    ancestry: (timeoutMs) => readAncestry({ timeoutMs, launcherPaths }),
    hostLookup: { ppid: process.ppid, launcherPaths },
    isAlive: isProcessAlive,
    startBackground,
    // Windows starts slower, and the daemon's process walk (WMI) is slower there too.
    hookTimeoutMs: process.platform === "win32" ? 3_500 : 2_000,
    ...(process.env.CONVENO_HOOK_TIMING_LOG
      ? {
          timingLog: process.env.CONVENO_HOOK_TIMING_LOG,
          uptimeMs: () => process.uptime() * 1000,
        }
      : {}),
  };
}

export function runHookEntry(argv: string[]): Promise<number> {
  return runHook(createHookCtx(), argv);
}
