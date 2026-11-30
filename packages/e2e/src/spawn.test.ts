import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliClient,
  type DaemonProc,
  type FakeSession,
  idOf,
  makeEnv,
  nameOf,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
  waitFor,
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
      return (await client["session.list"]({ includeOffline: true })).sessions;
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

  it("starts a headless session that registers, with the task as its prompt and a private log", async () => {
    const argsOut = join(t.root, "args-headless.json");
    const task = "first line\nsecond line with 'quotes' and \"double\" and $HOME";
    const ran = await conveno(
      { FAKE_ARGS_OUT: argsOut },
      "spawn",
      "claude",
      "--headless",
      "--cwd",
      work,
      "--name",
      "e2e-worker",
      "--task",
      task,
      "--yes",
    );
    expect(ran.err).not.toContain("Could not");
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("Started e2e-worker");

    const all = await sessions();
    const me = all.find((s) => s.name === "e2e-worker");
    expect(me).toMatchObject({ cli: "claude", status: expect.stringMatching(/idle|busy/) });
    if (me?.hostPid) hostPids.push(me.hostPid);

    // Claude's documented one-shot form, with the task as one argument, line breaks intact.
    const got = JSON.parse(readFileSync(argsOut, "utf8")) as { args: string[]; cwd: string };
    expect(got.args).toEqual(["-p", task]);

    const log = join(t.dataDir, "logs", "spawn", "e2e-worker.log");
    await waitFor(
      "the log to hold the CLI's output",
      () =>
        existsSync(log) && readFileSync(log, "utf8").includes("fake cli started with 2 arguments"),
    );
    if (process.platform !== "win32") expect(statSync(log).mode & 0o777).toBe(0o600);

    const status = await conveno({}, "status");
    expect(status.out).toContain("e2e-worker");
  });

  it("names the session the usual way when --name is not given", async () => {
    const ran = await conveno(
      {},
      "spawn",
      "claude",
      "--headless",
      "--cwd",
      work,
      "--task",
      "go",
      "--yes",
    );
    expect(ran.code).toBe(0);
    const s = (await sessions()).find((x) => /^claude@proj-\d+$/.test(x.name));
    expect(s).toBeDefined();
    if (s?.hostPid) hostPids.push(s.hostPid);
  });

  it("lets an agent spawn through the spawn_session tool and records who spawned it", async () => {
    const home = join(t.root, "home");
    orchestrator = await startFakeSession(t, "codex", work, { PATH: env.PATH ?? "" });
    const parent = idOf((await orchestrator.call("whoami")).text);

    const res = await orchestrator.call("spawn_session", {
      cli: "claude",
      cwd: work,
      name: "tool-worker",
      task: "review the diff",
      headless: true,
    });
    expect(res.isError).toBe(false);
    expect(res.text).toContain("Started tool-worker");

    const child = (await sessions()).find((s) => s.name === "tool-worker");
    expect(child?.spawnedBy).toBe(parent);
    expect(child?.spawnDepth).toBe(1);
    if (child?.hostPid) hostPids.push(child.hostPid);

    // An agent may not point the new session outside the home folder.
    const outside = await orchestrator.call("spawn_session", {
      cli: "claude",
      cwd: t.root,
      task: "x",
      headless: true,
    });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain("outside your home folder");
    expect(home.length).toBeGreaterThan(0);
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
      "--headless",
      "--cwd",
      work,
      "--task",
      "x",
      "--yes",
    );
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Grok is not installed");

    const unknown = await conveno({}, "spawn", "bash", "--yes");
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("not a CLI Conveno can start");
  });

  it("stops at the concurrency limit", async () => {
    const limited = await conveno(
      { CONVENO_SPAWN_MAX: "1" },
      "spawn",
      "claude",
      "--headless",
      "--cwd",
      work,
      "--task",
      "x",
      "--yes",
    );
    expect(limited.code).toBe(1);
    expect(limited.err).toContain("the limit is 1");
  });

  it("reports a CLI that exits before it registers, with the log path", async () => {
    // Free the slots held by the sessions started above.
    for (const pid of hostPids.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    const ran = await conveno(
      { FAKE_EXIT_AT_START: "3" },
      "spawn",
      "claude",
      "--headless",
      "--cwd",
      work,
      "--name",
      "dies-early",
      "--task",
      "x",
      "--yes",
    );
    expect(ran.code).toBe(1);
    expect(ran.err).toContain("exited (code 3) before it registered");
    expect(ran.err).toContain("dies-early.log");
  });
});
