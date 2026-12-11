import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import type { ConvenoClient } from "../client.js";
import { dataPaths } from "../paths.js";
import { readSettings, workerAskTimeoutOf } from "../settings.js";
import type { Env } from "../win-spawn.js";
import { findOnPath, SpawnError } from "./command.js";
import { killProcessTree as killSpawnedTree } from "./kill-tree.js";
import { spawnDir } from "./registry.js";
import type { SpawnDeps } from "./session.js";

const isDirectory = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** A process with this pid exists. EPERM means it does, but belongs to someone else. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Any directory entry that is not a folder. `wt.exe` is an app execution alias on Windows, a
 * reparse point that `stat` can refuse to follow, so the entry itself is what counts there.
 */
const entryExists = (p: string): boolean => {
  try {
    return !lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

export function realSpawnDeps(opts: {
  platform: string;
  env: Env;
  home: string;
  dataDir: string;
  client: Pick<ConvenoClient, "session.list" | "message.send">;
  runner: readonly string[];
}): SpawnDeps {
  const { platform, env } = opts;
  return {
    ...opts,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    isAlive: pidAlive,
    isDir: isDirectory,
    realpath: (p: string) => realpathSync.native(p),
    which: (name) =>
      findOnPath(name, env, platform, platform === "win32" ? entryExists : undefined),
    acpNpxConsent: () =>
      readSettings(dataPaths(platform, opts.dataDir).settings).acpAdapterNpx === true,
    workerAccess: () => readSettings(dataPaths(platform, opts.dataDir).settings).workerAccess,
    workerModels: () => readSettings(dataPaths(platform, opts.dataDir).settings).workerModels,
    workerUnanswered: () =>
      readSettings(dataPaths(platform, opts.dataDir).settings).workerUnanswered ?? "deny",
    workerAskTimeoutSec: () =>
      workerAskTimeoutOf(readSettings(dataPaths(platform, opts.dataDir).settings)),
    repoExists: existsSync,
    killProcess: (pid) => killSpawnedTree(pid, platform),
    prepareFiles: (dataDir) => {
      const launch = join(spawnDir(dataDir), "launch");
      const logs = join(dataDir, "logs", "spawn");
      mkdirSync(launch, { recursive: true, mode: 0o700 });
      mkdirSync(logs, { recursive: true, mode: 0o700 });
      return {
        launchPath: (name) => join(launch, `${name}.json`),
        logPath: (name) => join(logs, `${name}.log`),
      };
    },
    launchTerminal: (plan) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(plan.file, plan.args, {
          ...(plan.cwd ? { cwd: plan.cwd } : {}),
          stdio: plan.wait ? ["ignore", "ignore", "pipe"] : "ignore",
          detached: !plan.wait,
          ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        });
        child.once("error", (e) =>
          reject(new SpawnError(`Could not start ${plan.terminal}: ${e.message}`)),
        );
        if (!plan.wait) {
          child.once("spawn", () => {
            child.unref();
            resolve();
          });
          return;
        }
        let err = "";
        child.stderr?.on("data", (d: Buffer) => {
          err += d.toString();
        });
        child.once("exit", (code) =>
          code === 0
            ? resolve()
            : reject(
                new SpawnError(
                  `${plan.terminal} could not open a window (exit ${code}).${err.trim() ? ` ${err.trim()}` : ""}`,
                ),
              ),
        );
      }),
    launchBackground: (plan, { cwd, logPath }) =>
      new Promise((resolve, reject) => {
        // Created with mode 0600 and tightened if it already existed: the log holds the task's output.
        const fd = openSync(logPath, "a", 0o600);
        try {
          chmodSync(logPath, 0o600);
        } catch {
          // Windows has no POSIX modes.
        }
        const child = spawn(plan.file, plan.args, {
          cwd,
          detached: true,
          stdio: ["ignore", fd, fd],
          windowsHide: true,
          ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        });
        closeSync(fd);
        const exit = new Promise<number | null>((r) => {
          child.once("exit", (code) => r(code));
          child.once("error", () => r(null));
        });
        child.once("error", (e) =>
          reject(new SpawnError(`Could not start ${plan.file}: ${e.message}`)),
        );
        child.once("spawn", () => {
          child.unref();
          if (child.pid === undefined) reject(new SpawnError(`${plan.file} has no pid.`));
          else resolve({ pid: child.pid, exit });
        });
      }),
  };
}
