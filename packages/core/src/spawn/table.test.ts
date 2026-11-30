import { describe, expect, it } from "vitest";
import { buildCliArgs, isSpawnCli, SPAWN_CLIS, SPAWN_TABLE, safePrompt } from "./table.js";

describe("buildCliArgs", () => {
  const task = "fix the build";

  it.each([
    ["claude", ["fix the build"], ["-p", "fix the build"]],
    ["codex", ["fix the build"], ["exec", "fix the build"]],
    ["opencode", ["--prompt", "fix the build"], ["run", "fix the build"]],
    ["cursor", ["fix the build"], ["-p", "fix the build"]],
    ["copilot", ["--interactive=fix the build"], ["-p", "fix the build"]],
    ["grok", ["fix the build"], ["-p", "fix the build"]],
  ])("%s: interactive and headless", (cli, interactive, headless) => {
    expect(buildCliArgs(cli, "interactive", task)).toEqual(interactive);
    expect(buildCliArgs(cli, "headless", task)).toEqual(headless);
  });

  it("codex skips its repository check only outside a repository", () => {
    expect(buildCliArgs("codex", "headless", task, { outsideGit: true })).toEqual([
      "exec",
      "--skip-git-repo-check",
      task,
    ]);
    expect(buildCliArgs("codex", "headless", task, { outsideGit: false })).toEqual(["exec", task]);
    expect(buildCliArgs("claude", "headless", task, { outsideGit: true })).toEqual(["-p", task]);
  });

  it("antigravity has no interactive prompt, so none is passed", () => {
    expect(buildCliArgs("antigravity", "interactive", task)).toEqual([]);
    expect(buildCliArgs("antigravity", "headless", task)).toEqual(["-p", task]);
  });

  it("starts an interactive session with no task and no arguments", () => {
    for (const cli of SPAWN_CLIS) expect(buildCliArgs(cli, "interactive", undefined)).toEqual([]);
  });

  it("keeps a multi-line task as one argument", () => {
    const text = 'line one\nline "two" & $HOME\n';
    expect(buildCliArgs("claude", "headless", text)).toEqual(["-p", text]);
  });

  it("does not let a task that starts with a dash become a flag", () => {
    expect(safePrompt("-rf /")).toBe("Task: -rf /");
    expect(buildCliArgs("codex", "interactive", "--help")).toEqual(["Task: --help"]);
  });

  it("refuses headless without a task and unknown CLIs", () => {
    expect(() => buildCliArgs("claude", "headless", undefined)).toThrow(/needs a task/);
    expect(() => buildCliArgs("nope", "interactive", "x")).toThrow(/No spawn entry/);
  });
});

describe("SPAWN_TABLE", () => {
  it("cites documentation for every CLI", () => {
    for (const [cli, spec] of Object.entries(SPAWN_TABLE)) {
      expect(spec.binaries.length, cli).toBeGreaterThan(0);
      expect(spec.docs.length, cli).toBeGreaterThan(0);
    }
  });

  it("knows which names are spawnable", () => {
    expect(isSpawnCli("claude")).toBe(true);
    expect(isSpawnCli("toString")).toBe(false);
    expect(isSpawnCli("bash")).toBe(false);
  });
});
