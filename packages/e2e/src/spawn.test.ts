import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliClient,
  type DaemonProc,
  type FakeSession,
  makeEnv,
  nameOf,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
} from "./harness.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI_BIN = join(here, "..", "..", "cli", "dist", "bin.js");
const FAKE_CLI = join(here, "fixtures", "fake-cli.mjs");

interface Ran {
  code: number;
  out: string;
  err: string;
}

/**
 * A directory with a `claude` that is the fake CLI: a shell script on POSIX, an npm-style `.cmd`
 * shim on Windows (so the shim route of `conveno spawn` is the one under test there).
 */
function installFakeClaude(dir: string): void {
  mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") {
    writeFileSync(
      join(dir, "claude.cmd"),
      `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n"node"  "${FAKE_CLI}" %*\r\n`,
    );
    return;
  }
  const file = join(dir, "claude");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" "$@"\n`);
  chmodSync(file, 0o755);
}

describe("conveno spawn against the real daemon", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let bin: string;
  let work: string;
  let env: Record<string, string>;
  let orchestrator: FakeSession | undefined;
  const hostPids: number[] = [];

  /** Run the built `conveno` with the fake `claude` first on PATH. Stdin is not a terminal. */
  const conveno = (extra: Record<string, string>, ...args: string[]): Promise<Ran> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [CLI_BIN, ...args],
        { env: { ...process.env, ...env, ...extra }, windowsHide: true, timeout: 80_000 },
        (error, out, err) => {
          const code = typeof error?.code === "number" ? error.code : error ? 1 : 0;
          resolve({ code, out, err });
        },
      );
    });

  const sessions = async () => {
    const client = await cliClient(t);
    try {
      return (await client["session.list"]({})).sessions;
    } finally {
      await client.close();
    }
  };

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    bin = join(t.root, "bin");
    installFakeClaude(bin);
    env = { ...t.env, NO_COLOR: "1", PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
    // A working folder inside the isolated home, so the home-folder guard passes.
    work = join(t.root, "home", "proj");
    mkdirSync(work, { recursive: true });
  });

  afterAll(async () => {
    for (const pid of hostPids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    await orchestrator?.close();
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  it("refuses a spawn_session folder outside the home folder", async () => {
    orchestrator = await startFakeSession(t, "codex", work, { PATH: env.PATH ?? "" });
    const outside = await orchestrator.call("spawn_session", {
      cli: "claude",
      cwd: t.root,
      task: "x",
    });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain("outside your home folder");
    expect(nameOf((await orchestrator.call("whoami")).text)).not.toBe("");
  });

  const hasTmux = ((): boolean => {
    if (process.platform === "win32") return false;
    try {
      execFileSync("tmux", ["-V"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasTmux)("opens the real CLI in a new tmux window", async () => {
    const sock = `cvn${Math.random().toString(36).slice(2, 8)}`;
    const argsOut = join(t.root, "args-tmux.json");
    const tmuxEnv = { ...process.env, ...env, FAKE_ARGS_OUT: argsOut };
    const tmux = (...a: string[]): string =>
      execFileSync("tmux", ["-L", sock, "-f", "/dev/null", ...a], {
        env: tmuxEnv,
        encoding: "utf8",
      });
    try {
      tmux("new-session", "-d", "-s", "main");
      const info = tmux("display-message", "-p", "-t", "main", "#{socket_path},#{pid},0").trim();
      const ran = await conveno(
        { TMUX: info, FAKE_ARGS_OUT: argsOut },
        "spawn",
        "claude",
        "--window",
        "--cwd",
        work,
        "--name",
        "tmux-worker",
        "--task",
        "do the thing",
        "--yes",
      );
      expect(ran.code, ran.err).toBe(0);
      expect(ran.out).toContain("Started tmux-worker");
      expect(ran.out).toContain("tmux");
      const s = (await sessions()).find((x) => x.name === "tmux-worker");
      expect(s).toBeDefined();
      if (s?.hostPid) hostPids.push(s.hostPid);
      // Interactive form: the task is the positional prompt, and the launch file is gone.
      const got = JSON.parse(readFileSync(argsOut, "utf8")) as { args: string[]; cwd: string };
      expect(got.args).toEqual(["do the thing"]);
      expect(tmux("list-windows", "-F", "#{window_name}")).toContain("tmux-worker");
      expect(existsSync(join(t.dataDir, "spawn", "launch", "tmux-worker.json"))).toBe(false);
    } finally {
      try {
        tmux("kill-server");
      } catch {
        // Already gone.
      }
    }
  });

  it("refuses a CLI that is not installed and one it does not know", async () => {
    // Only the fake bin dir is on PATH (node runs by absolute path), so grok is not installed whatever
    // this machine has. Windows keeps System32 for its own tools.
    const onlyBin =
      process.platform === "win32"
        ? `${bin}${delimiter}${join(process.env.SystemRoot ?? "C:\\Windows", "System32")}`
        : bin;
    const missing = await conveno(
      { PATH: onlyBin },
      "spawn",
      "grok",
      "--cwd",
      work,
      "--task",
      "x",
      "--yes",
    );
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Grok Build (beta on 2.0) is not installed");

    const unknown = await conveno({}, "spawn", "bash", "--yes");
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("not a CLI Conveno can start");
  });
});
