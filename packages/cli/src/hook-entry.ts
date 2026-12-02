// The entry of `conveno hook`. A hook runs at the end of every turn and must be quick, so this
// file imports only what a hook needs: the adapters, the daemon client and the hook itself. It
// leaves out the MCP server, the ACP host, the daemon and the other commands, which load far more
// code than a hook ever runs. `bin.ts` imports it on demand.

import { homedir } from "node:os";
import antigravityAdapter from "@conveno/adapter-antigravity";
import claudeAdapter from "@conveno/adapter-claude";
import codexAdapter from "@conveno/adapter-codex";
import copilotAdapter from "@conveno/adapter-copilot";
import cursorAdapter from "@conveno/adapter-cursor";
import grokAdapter from "@conveno/adapter-grok";
import opencodeAdapter from "@conveno/adapter-opencode";
import { connect } from "@conveno/client";
import { dataDir, readAncestry } from "@conveno/core";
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
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function createHookCtx(): HookCtx {
  const launcherPaths = process.argv[1] ? [process.argv[1]] : [];
  return {
    dataDir: dataDir(process.platform, process.env, homedir()),
    adapters: [
      claudeAdapter,
      codexAdapter,
      opencodeAdapter,
      cursorAdapter,
      copilotAdapter,
      antigravityAdapter,
      grokAdapter,
    ],
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    readStdin: readAllStdin,
    connect,
    ancestry: (timeoutMs) => readAncestry({ timeoutMs, launcherPaths }),
    hostLookup: { ppid: process.ppid, launcherPaths },
    isAlive: isProcessAlive,
    hookTimeoutMs: 2_000,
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
