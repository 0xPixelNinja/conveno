import { describe, expect, it } from "vitest";
import { buildCliArgs, isSpawnCli, SPAWN_CLIS, SPAWN_TABLE, safePrompt } from "./table.js";

describe("buildCliArgs", () => {
  const task = "fix the build";

  it.each([
    ["claude", ["fix the build"]],
    ["codex", ["fix the build"]],
    ["opencode", ["--prompt", "fix the build"]],
    ["grok", ["fix the build"]],
  ])("%s: starts the interactive CLI with the task", (cli, args) => {
    expect(buildCliArgs(cli, task)).toEqual(args);
  });

  it("antigravity has no interactive prompt, so none is passed", () => {
    expect(buildCliArgs("antigravity", task)).toEqual([]);
  });

  it("starts an interactive session with no task and no arguments", () => {
    for (const cli of SPAWN_CLIS) expect(buildCliArgs(cli, undefined)).toEqual([]);
  });

  it("keeps a multi-line task as one argument", () => {
    const text = 'line one\nline "two" & $HOME\n';
    expect(buildCliArgs("claude", text)).toEqual([text]);
  });

  it("does not let a task that starts with a dash become a flag", () => {
    expect(safePrompt("-rf /")).toBe("Task: -rf /");
    expect(buildCliArgs("codex", "--help")).toEqual(["Task: --help"]);
  });

  it("refuses unknown CLIs", () => {
    expect(() => buildCliArgs("nope", "x")).toThrow(/No spawn entry/);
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

describe("accessEnv", () => {
  const env = (cli: string, a: "read" | "edit" | "full") =>
    SPAWN_TABLE[cli as keyof typeof SPAWN_TABLE].acp?.accessEnv?.(a);

  it("makes OpenCode ask for commands, and for edits in read", () => {
    const perm = (a: "read" | "edit") =>
      JSON.parse(env("opencode", a)?.OPENCODE_CONFIG_CONTENT ?? "{}");
    expect(perm("read")).toEqual({ permission: { bash: "ask", edit: "ask", webfetch: "ask" } });
    expect(perm("edit")).toEqual({ permission: { bash: "ask", webfetch: "ask" } });
    expect(env("opencode", "full")).toBeUndefined();
  });

  it("adds nothing for other CLIs", () => {
    for (const [cli, spec] of Object.entries(SPAWN_TABLE)) {
      if (cli === "opencode") continue;
      expect(spec.acp?.accessEnv).toBeUndefined();
    }
  });
});
