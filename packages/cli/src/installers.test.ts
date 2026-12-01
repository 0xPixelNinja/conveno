import type { SpawnPlan } from "@conveno/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findAfterInstall,
  INSTALL_TIMEOUT_MS,
  type InstallCli,
  type InstallDeps,
  installPlan,
  type ProcHandle,
  runInstall,
  updatePlan,
} from "./installers.js";

afterEach(() => vi.useRealTimers());

interface FakeScript {
  chunks?: string[];
  code?: number | null;
  error?: { code?: string; message: string };
  hang?: boolean;
}

function fakeDeps(
  scripts: FakeScript[],
  over: Partial<InstallDeps> = {},
): { deps: InstallDeps; calls: SpawnPlan[]; killed: () => number } {
  const calls: SpawnPlan[] = [];
  let kills = 0;
  let i = 0;
  const deps: InstallDeps = {
    platform: "linux",
    env: { PATH: "/usr/bin" },
    home: "/home/u",
    nodeVersion: "24.1.0",
    isFile: () => false,
    spawn: (plan): ProcHandle => {
      calls.push(plan);
      const s = scripts[i++] ?? { code: 0 };
      let data: (c: string) => void = () => {};
      let close: (c: number | null) => void = () => {};
      let err: (e: { code?: string; message: string }) => void = () => {};
      queueMicrotask(() => {
        if (s.hang) return;
        for (const c of s.chunks ?? []) data(c);
        if (s.error) err(s.error);
        else close(s.code ?? 0);
      });
      return {
        onData: (cb) => {
          data = cb;
        },
        onClose: (cb) => {
          close = cb;
        },
        onError: (cb) => {
          err = cb;
        },
        kill: () => {
          kills++;
        },
      };
    },
    ...over,
  };
  return { deps, calls, killed: () => kills };
}

describe("installPlan", () => {
  const steps = (cli: InstallCli, platform: string, node = "24.0.0") => {
    const p = installPlan(cli, platform, node);
    if (!p.installable) throw new Error("expected installable");
    return p.steps;
  };

  it("claude uses the native installer on each platform", () => {
    expect(steps("claude", "linux")[0]).toEqual({
      file: "bash",
      args: ["-c", "curl -fsSL https://claude.ai/install.sh | bash"],
      display: 'bash -c "curl -fsSL https://claude.ai/install.sh | bash"',
    });
    expect(steps("claude", "darwin")[0]?.file).toBe("bash");
    expect(steps("claude", "win32")[0]).toMatchObject({
      file: "powershell",
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "irm https://claude.ai/install.ps1 | iex",
      ],
    });
  });

  it("grok and antigravity use their own scripts", () => {
    expect(steps("grok", "linux")[0]?.args[1]).toBe(
      "curl -fsSL https://x.ai/cli/install.sh | bash",
    );
    expect(steps("grok", "win32")[0]?.args[4]).toBe("irm https://x.ai/cli/install.ps1 | iex");
    expect(steps("antigravity", "darwin")[0]?.args[1]).toBe(
      "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    );
    expect(steps("antigravity", "win32")[0]?.args[4]).toBe(
      "irm https://antigravity.google/cli/install.ps1 | iex",
    );
  });

  it("npm-based CLIs use the official packages", () => {
    expect(steps("codex", "linux")[0]).toMatchObject({
      file: "npm",
      args: ["install", "-g", "@openai/codex"],
    });
    expect(steps("opencode", "linux")[0]?.args).toEqual(["install", "-g", "@opencode/cli"]);
    expect(steps("copilot", "linux", "v22.0.0")[0]?.args).toEqual([
      "install",
      "-g",
      "@github/copilot",
    ]);
  });

  it("never installs the old opencode-ai package", () => {
    for (const platform of ["linux", "darwin", "win32"]) {
      expect(JSON.stringify(installPlan("opencode", platform, "24.0.0"))).not.toContain(
        "opencode-ai",
      );
    }
  });

  it("uses npm.cmd on Windows", () => {
    expect(steps("codex", "win32")[0]?.file).toBe("npm.cmd");
    expect(steps("opencode", "win32")[0]?.file).toBe("npm.cmd");
  });

  it("copilot needs Node 22 and says so", () => {
    const p = installPlan("copilot", "linux", "20.11.0");
    expect(p.installable).toBe(false);
    if (!p.installable) expect(p.hint).toMatch(/Node 22 or newer.*Node 20\.11\.0/);
    expect(installPlan("copilot", "linux", "21.9.0").installable).toBe(false);
    expect(installPlan("copilot", "linux", "garbage").installable).toBe(false);
  });

  it("cursor has no installer", () => {
    expect(installPlan("cursor", "linux", "24.0.0")).toEqual({
      installable: false,
      hint: "Install Cursor's CLI from cursor.com, then run conveno setup again.",
    });
  });
});

describe("updatePlan", () => {
  it("opencode 1.x gets upgrade --major", () => {
    expect(updatePlan("opencode", "1.14.2")).toMatchObject({
      available: true,
      steps: [{ file: "opencode", args: ["upgrade", "--major"] }],
    });
  });
  it("opencode 2.0 to 2.3 gets plain upgrade", () => {
    expect(updatePlan("opencode", "v2.3.9")).toMatchObject({
      available: true,
      steps: [{ args: ["upgrade"], display: "opencode upgrade" }],
    });
  });
  it("opencode 2.4 and later, unknown versions, and other CLIs get nothing", () => {
    expect(updatePlan("opencode", "2.4.0")).toEqual({ available: false });
    expect(updatePlan("opencode", "3.0.0")).toEqual({ available: false });
    expect(updatePlan("opencode", undefined)).toEqual({ available: false });
    expect(updatePlan("opencode", "dev")).toEqual({ available: false });
    expect(updatePlan("claude", "0.1.0")).toEqual({ available: false });
  });
});

describe("runInstall", () => {
  it("streams lines and reports success", async () => {
    const { deps, calls } = fakeDeps([
      { chunks: ["Downloading\nhalf", "-line\n\u001b[32mDone\u001b[0m\r\n"] },
    ]);
    const lines: string[] = [];
    expect(await runInstall("claude", deps, (l) => lines.push(l))).toEqual({ ok: true });
    expect(lines).toEqual(["Downloading", "half-line", "Done"]);
    expect(calls[0]).toEqual({
      file: "bash",
      args: ["-c", "curl -fsSL https://claude.ai/install.sh | bash"],
    });
  });

  it("flushes a last line without a newline", async () => {
    const { deps } = fakeDeps([{ chunks: ["tail"] }]);
    const lines: string[] = [];
    await runInstall("codex", deps, (l) => lines.push(l));
    expect(lines).toEqual(["tail"]);
  });

  it("maps a plain failure to the exit code", async () => {
    const { deps } = fakeDeps([{ chunks: ["boom\n"], code: 3 }]);
    const r = await runInstall("claude", deps, () => {});
    expect(r).toEqual({ ok: false, reason: "The installer failed (exit code 3).", log: "boom" });
  });

  it("maps EACCES to the npm docs fix and never says sudo as advice", async () => {
    const { deps } = fakeDeps([
      { chunks: ["npm error code EACCES\nnpm error syscall mkdir\n"], code: 243 },
    ]);
    const r = await runInstall("codex", deps, () => {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain("docs.npmjs.com/resolving-eacces-permissions-errors");
      expect(r.reason).toContain("do not use sudo");
      expect(r.log).toContain("EACCES");
    }
  });

  it("maps network errors to no internet", async () => {
    const { deps } = fakeDeps([
      { chunks: ["npm error code ENOTFOUND\nnpm error network request failed\n"], code: 1 },
    ]);
    const r = await runInstall("codex", deps, () => {});
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/reach the internet/) });
  });

  it("treats exit 0 with a curl error as a failure", async () => {
    const { deps } = fakeDeps([
      { chunks: ["curl: (6) Could not resolve host: claude.ai\n"], code: 0 },
    ]);
    const r = await runInstall("claude", deps, () => {});
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/reach the internet/) });
    const { deps: d2 } = fakeDeps([
      { chunks: ["curl: (22) The requested URL returned error: 404\n"] },
    ]);
    const r2 = await runInstall("claude", d2, () => {});
    expect(r2).toMatchObject({ ok: false, reason: "The download failed (curl error 22)." });
  });

  it("maps an engine error to old Node", async () => {
    const { deps } = fakeDeps([{ chunks: ["npm warn EBADENGINE Unsupported engine\n"], code: 1 }]);
    const r = await runInstall("codex", deps, () => {});
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/newer version of Node/) });
  });

  it("refuses copilot on old Node without spawning", async () => {
    const { deps, calls } = fakeDeps([], { nodeVersion: "20.0.0" });
    const r = await runInstall("copilot", deps, () => {});
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/Node 22/), log: "" });
    expect(calls).toHaveLength(0);
  });

  it("returns the cursor hint without spawning", async () => {
    const { deps, calls } = fakeDeps([]);
    const r = await runInstall("cursor", deps, () => {});
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/cursor\.com/) });
    expect(calls).toHaveLength(0);
  });

  it("times out after 10 minutes and kills the process", async () => {
    vi.useFakeTimers();
    const { deps, killed } = fakeDeps([{ hang: true }]);
    const p = runInstall("claude", deps, () => {});
    await vi.advanceTimersByTimeAsync(INSTALL_TIMEOUT_MS - 1);
    expect(killed()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    const r = await p;
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/longer than 10 minutes/) });
    expect(killed()).toBe(1);
  });

  it("reports a missing program", async () => {
    const { deps } = fakeDeps([{ error: { code: "ENOENT", message: "spawn npm ENOENT" } }]);
    const r = await runInstall("codex", deps, () => {});
    expect(r).toMatchObject({ ok: false, reason: 'Could not find "npm" on this computer.' });
  });

  it("runs npm through cmd.exe on Windows with the .cmd shim", async () => {
    const { deps, calls } = fakeDeps([{}], {
      platform: "win32",
      env: { Path: "C:\\nodejs", ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      isFile: (p) => p === "C:\\nodejs\\npm.cmd",
    });
    expect(await runInstall("codex", deps, () => {})).toEqual({ ok: true });
    expect(calls[0]?.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(calls[0]?.windowsVerbatimArguments).toBe(true);
    expect(calls[0]?.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(calls[0]?.args[3]).toContain("npm.cmd");
    expect(calls[0]?.args[3]).toContain("@openai/codex");
  });

  it("runs the PowerShell route directly on Windows", async () => {
    const { deps, calls } = fakeDeps([{}], {
      platform: "win32",
      env: { Path: "C:\\ps" },
      isFile: (p) => p.toLowerCase() === "c:\\ps\\powershell.exe",
    });
    await runInstall("grok", deps, () => {});
    expect(calls[0]?.file.toLowerCase()).toBe("c:\\ps\\powershell.exe");
    expect(calls[0]?.args[0]).toBe("-NoProfile");
    expect(calls[0]?.windowsVerbatimArguments).toBeUndefined();
  });
});

describe("findAfterInstall", () => {
  const withFiles = (
    files: string[],
    over: Partial<InstallDeps> = {},
    scripts: FakeScript[] = [],
  ) => {
    const set = new Set(files.map((f) => f.toLowerCase()));
    return fakeDeps(scripts, { isFile: (p) => set.has(p.toLowerCase()), ...over });
  };

  it("finds a CLI already on PATH", async () => {
    const { deps } = withFiles(["/usr/bin/claude"]);
    expect(await findAfterInstall("claude", deps)).toBe("/usr/bin/claude");
  });

  it("finds claude in ~/.local/bin", async () => {
    const { deps } = withFiles(["/home/u/.local/bin/claude"]);
    expect(await findAfterInstall("claude", deps)).toBe("/home/u/.local/bin/claude");
  });

  it("finds agy in ~/.local/bin and, on Windows, in LOCALAPPDATA", async () => {
    const { deps } = withFiles(["/home/u/.local/bin/agy"]);
    expect(await findAfterInstall("antigravity", deps)).toBe("/home/u/.local/bin/agy");
    const win = withFiles(["C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe"], {
      platform: "win32",
      env: { Path: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
      home: "C:\\Users\\u",
    });
    expect((await findAfterInstall("antigravity", win.deps))?.toLowerCase()).toBe(
      "C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe".toLowerCase(),
    );
  });

  it("finds claude in %USERPROFILE%\\.local\\bin on Windows", async () => {
    const { deps } = withFiles(["C:\\Users\\u\\.local\\bin\\claude.exe"], {
      platform: "win32",
      env: { Path: "C:\\Windows" },
      home: "C:\\Users\\u",
    });
    expect((await findAfterInstall("claude", deps))?.toLowerCase()).toBe(
      "C:\\Users\\u\\.local\\bin\\claude.exe".toLowerCase(),
    );
  });

  it("finds grok in ~/.grok/bin", async () => {
    const { deps } = withFiles(["/home/u/.grok/bin/grok"]);
    expect(await findAfterInstall("grok", deps)).toBe("/home/u/.grok/bin/grok");
    const win = withFiles(["C:\\Users\\u\\.grok\\bin\\grok.exe"], {
      platform: "win32",
      env: { Path: "C:\\Windows" },
      home: "C:\\Users\\u",
    });
    expect((await findAfterInstall("grok", win.deps))?.toLowerCase()).toBe(
      "C:\\Users\\u\\.grok\\bin\\grok.exe".toLowerCase(),
    );
  });

  it("finds an npm CLI in the npm global bin from `npm prefix -g`", async () => {
    const { deps, calls } = withFiles(["/opt/npm/bin/codex"], {}, [
      { chunks: ["/opt/npm\n"], code: 0 },
    ]);
    expect(await findAfterInstall("codex", deps)).toBe("/opt/npm/bin/codex");
    expect(calls[0]).toEqual({ file: "npm", args: ["prefix", "-g"] });
  });

  it("on Windows the npm prefix itself holds the shims", async () => {
    const { deps } = withFiles(
      ["C:\\npm\\opencode.cmd"],
      {
        platform: "win32",
        env: { Path: "C:\\nodejs", ComSpec: "cmd.exe" },
        isFile: (p) => ["c:\\nodejs\\npm.cmd", "c:\\npm\\opencode.cmd"].includes(p.toLowerCase()),
      },
      [{ chunks: ["C:\\npm\r\n"], code: 0 }],
    );
    expect((await findAfterInstall("opencode", deps))?.toLowerCase()).toBe(
      "C:\\npm\\opencode.cmd".toLowerCase(),
    );
  });

  it("returns null when nothing is found, npm fails, or the CLI has no known folder", async () => {
    expect(await findAfterInstall("claude", withFiles([]).deps)).toBeNull();
    expect(
      await findAfterInstall("codex", withFiles([], {}, [{ code: 1, chunks: ["x\n"] }]).deps),
    ).toBeNull();
    expect(await findAfterInstall("cursor", withFiles([]).deps)).toBeNull();
  });
});
