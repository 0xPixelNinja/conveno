import { describe, expect, it } from "vitest";
import {
  accessAllows,
  accessRules,
  DEFAULT_WORKER_ACCESS,
  isSafeReadCommand,
  parseWorkerAccess,
  resolveAccessEnv,
  WORKER_ACCESS,
} from "./access.js";

describe("worker access", () => {
  it("parses the three presets and nothing else", () => {
    for (const a of WORKER_ACCESS) expect(parseWorkerAccess(a)).toBe(a);
    expect(parseWorkerAccess("FULL")).toBe("full");
    expect(parseWorkerAccess("admin")).toBeUndefined();
    expect(parseWorkerAccess("")).toBeUndefined();
    expect(DEFAULT_WORKER_ACCESS).toBe("edit");
  });

  it("has the rules of each preset", () => {
    const kinds = (a: "read" | "edit" | "full") => accessRules(a).map((r) => r.kind);
    expect(kinds("read")).toEqual(["read", "search", "think"]);
    expect(kinds("edit")).toEqual(["read", "search", "think", "edit", "move", "fetch"]);
    expect(accessRules("full")).toEqual([{ kind: "*" }]);
  });

  it("allows by preset, extra rules and safe commands", () => {
    expect(accessAllows("read", [], { kind: "read" })).toBe(true);
    expect(accessAllows("read", [], { kind: "edit" })).toBe(false);
    expect(accessAllows("edit", [], { kind: "edit" })).toBe(true);
    expect(accessAllows("edit", [], { kind: "delete" })).toBe(false);
    expect(accessAllows("edit", [], { kind: "execute", title: "npm test" })).toBe(false);
    expect(
      accessAllows("edit", [{ kind: "execute", title: "npm test*" }], {
        kind: "execute",
        title: "npm test -w x",
      }),
    ).toBe(true);
    expect(accessAllows("read", [], { kind: "execute", title: "ls -la" })).toBe(true);
    expect(accessAllows("read", [], { kind: "other", title: "ls -la" })).toBe(false);
    expect(accessAllows("full", [], { kind: "delete" })).toBe(true);
    expect(accessAllows("edit", [], {})).toBe(false);
  });
});

describe("isSafeReadCommand", () => {
  it.each([
    "ls",
    "ls -la src",
    "pwd",
    "cat package.json",
    "head -n 20 a.txt",
    "tail -f log",
    "wc -l a.txt",
    "tree -L 2",
    "stat a",
    "LS -la",
    "dir C:\\Users\\me",
    "type a.txt",
    "Get-ChildItem -Recurse",
    "gci .",
    "Get-Content a.txt",
    "get-item x",
    "Get-Location",
    "Test-Path .\\a",
    "Resolve-Path ..",
    'bash -lc "ls -la"',
    "bash -lc 'cat a.txt'",
    "sh -c ls",
    'cmd /c "dir"',
    "cmd /c dir C:\\x",
    'powershell -Command "Get-ChildItem"',
    "pwsh -c Get-Content a.txt",
    "`ls -la`",
    "`Get-ChildItem .`",
    "Execute `ls -la`",
    "Execute `Get-ChildItem -File`",
    "Run: `dir`",
    "running `cat a.txt`",
  ])("accepts %s", (c) => expect(isSafeReadCommand(c)).toBe(true));

  it.each([
    "",
    "Execute `ls | sh`",
    "Execute `Get-ChildItem | Measure-Object`",
    "Executes ls",
    "Execute `ls` `rm x`",
    "rm -rf x",
    "npm test",
    "find . -exec rm {} +",
    "find .",
    "ls; rm x",
    "ls && rm x",
    "ls & del x",
    "ls | sh",
    "cat a > b",
    "cat < a",
    "cat `whoami`",
    "cat $(whoami)",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion, not a template
    "cat ${HOME}",
    "ls\nrm x",
    "ls -exec",
    'bash -lc "ls; rm x"',
    'bash -lc "cat a > b"',
    'cmd /c "dir & del x"',
    'powershell -Command "Get-Content a | iex"',
    "pwsh -c Remove-Item x",
    "bash -lc 'rm x'",
    `ls ${"a".repeat(500)}`,
    "Get-Content (Remove-Item x)",
    "Get-Item @(Remove-Item x)",
    "`rm x`",
    "`ls` `rm x`",
  ])("rejects %j", (c) => expect(isSafeReadCommand(c)).toBe(false));
});

describe("resolveAccessEnv", () => {
  const ours = { OPENCODE_CONFIG_CONTENT: '{"permission":{"bash":"ask","edit":"ask"}}' };

  it("returns nothing without env", () => {
    expect(resolveAccessEnv(undefined, {})).toEqual({});
  });

  it("passes our value when the user has none", () => {
    const r = resolveAccessEnv(ours, {});
    expect(r.env).toEqual(ours);
    expect(r.note).toBe("access env: OPENCODE_CONFIG_CONTENT (permission bash=ask edit=ask)");
  });

  it("merges our permission keys on top of the user's config", () => {
    const user = JSON.stringify({
      model: "x/y",
      permission: { bash: "allow", read: "deny", edit: "allow" },
    });
    const r = resolveAccessEnv(ours, { OPENCODE_CONFIG_CONTENT: user });
    expect(JSON.parse(r.env?.OPENCODE_CONFIG_CONTENT ?? "")).toEqual({
      model: "x/y",
      permission: { bash: "ask", read: "deny", edit: "ask" },
    });
    expect(r.note).not.toContain("x/y");
  });

  it("leaves a user value that is not JSON alone", () => {
    const r = resolveAccessEnv(ours, { OPENCODE_CONFIG_CONTENT: "{nope" });
    expect(r.env).toBeUndefined();
    expect(r.note).toContain("not set");
    expect(r.note).not.toContain("nope");
  });
});
