import { describe, expect, it } from "vitest";
import {
  accessAllows,
  accessEnvFor,
  accessRules,
  DEFAULT_WORKER_ACCESS,
  isSafeReadCommand,
  parseWorkerAccess,
  WORKER_ACCESS,
} from "./access.js";

describe("helper access", () => {
  it("parses the presets and nothing else", () => {
    for (const a of WORKER_ACCESS) expect(parseWorkerAccess(a)).toBe(a);
    expect(parseWorkerAccess("FULL")).toBe("full");
    expect(parseWorkerAccess("admin")).toBeUndefined();
    expect(parseWorkerAccess("")).toBeUndefined();
    expect(DEFAULT_WORKER_ACCESS).toBe("full");
  });

  it("has the rules of each preset", () => {
    const kinds = (a: "research" | "read" | "edit" | "full") => accessRules(a).map((r) => r.kind);
    expect(kinds("research")).toEqual(["read", "search", "think", "fetch"]);
    expect(kinds("read")).toEqual(["read", "search", "think", "fetch"]);
    expect(kinds("edit")).toEqual(["read", "search", "think", "fetch", "edit", "move"]);
    expect(accessRules("full")).toEqual([{ kind: "*" }]);
  });

  it("research and read may fetch from the web; research runs no command at all", () => {
    expect(accessAllows("research", { kind: "fetch", title: "Fetch https://example.com" })).toBe(
      true,
    );
    expect(accessAllows("read", { kind: "fetch" })).toBe(true);
    expect(accessAllows("research", { kind: "read" })).toBe(true);
    expect(accessAllows("research", { kind: "edit" })).toBe(false);
    expect(accessAllows("research", { kind: "execute", title: "ls -la" })).toBe(false);
    expect(accessAllows("read", { kind: "execute", title: "ls -la" })).toBe(true);
    expect(parseWorkerAccess("Research")).toBe("research");
  });

  it("allows by preset and safe commands", () => {
    expect(accessAllows("read", { kind: "read" })).toBe(true);
    expect(accessAllows("read", { kind: "edit" })).toBe(false);
    expect(accessAllows("edit", { kind: "edit" })).toBe(true);
    expect(accessAllows("edit", { kind: "delete" })).toBe(false);
    expect(accessAllows("edit", { kind: "execute", title: "npm test" })).toBe(false);
    expect(accessAllows("read", { kind: "execute", title: "ls -la" })).toBe(true);
    expect(accessAllows("read", { kind: "other", title: "ls -la" })).toBe(false);
    expect(accessAllows("full", { kind: "delete" })).toBe(true);
    expect(accessAllows("edit", {})).toBe(false);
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
  ])("accepts %s", (c) => expect(isSafeReadCommand(c)).toBe(true));

  it.each([
    "",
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
    "Execute `ls | sh`",
    "Execute `Get-ChildItem | Measure-Object`",
    "Executes ls",
    "Execute `ls` `rm x`",
  ])("rejects %j", (c) => expect(isSafeReadCommand(c)).toBe(false));
});

describe("accessEnvFor", () => {
  const table = {
    edit: {
      OPENCODE_CONFIG_CONTENT: '{"permissions":[{"action":"shell","resource":"*","effect":"ask"}]}',
    },
  };
  it("gives edit access its variables and the other presets none", () => {
    expect(accessEnvFor(table, "edit", {})).toEqual(table.edit);
    for (const a of ["research", "read", "full"] as const)
      expect(accessEnvFor(table, a, {})).toEqual({});
    expect(accessEnvFor(undefined, "edit", {})).toEqual({});
  });
  it("merges into a JSON object the user set and wins on conflict", () => {
    const user = JSON.stringify({
      model: "x/y",
      permissions: [{ action: "shell", resource: "*", effect: "allow" }],
    });
    const out = accessEnvFor(table, "edit", { OPENCODE_CONFIG_CONTENT: user });
    expect(JSON.parse(out.OPENCODE_CONFIG_CONTENT as string)).toEqual({
      model: "x/y",
      permissions: [
        { action: "shell", resource: "*", effect: "allow" },
        { action: "shell", resource: "*", effect: "ask" },
      ],
    });
    // Not JSON: ours replaces it.
    expect(accessEnvFor(table, "edit", { OPENCODE_CONFIG_CONTENT: "nope" })).toEqual(table.edit);
  });
});
