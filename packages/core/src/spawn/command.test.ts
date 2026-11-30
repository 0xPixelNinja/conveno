import { describe, expect, it } from "vitest";
import { findOnPath, planProgram, SpawnError } from "./command.js";

/** Case-insensitive like a Windows disk. */
const files = (map: Record<string, string>) => {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    isFile: (p: string) => lower.has(p.toLowerCase()),
    readFile: (p: string) => lower.get(p.toLowerCase()),
  };
};

describe("findOnPath", () => {
  it("walks PATH in order on POSIX", () => {
    const has = new Set(["/b/claude", "/c/claude"]);
    expect(findOnPath("claude", { PATH: "/a:/b:/c" }, "linux", (p) => has.has(p))).toBe(
      "/b/claude",
    );
    expect(findOnPath("nope", { PATH: "/a:/b" }, "linux", () => false)).toBeUndefined();
  });

  it("finds a Windows shim by PATHEXT", () => {
    const io = files({ "C:\\npm\\claude.cmd": "" });
    expect(
      findOnPath("claude", { Path: "C:\\bin;C:\\npm", PATHEXT: ".EXE;.CMD" }, "win32", io.isFile),
    ).toBe("C:\\npm\\claude.CMD");
  });
});

describe("planProgram", () => {
  it("runs the program itself on POSIX", () => {
    expect(planProgram("/usr/bin/claude", ["-p", "a\nb"], { platform: "linux" })).toEqual({
      file: "/usr/bin/claude",
      args: ["-p", "a\nb"],
    });
  });

  it("runs a Windows .exe directly", () => {
    expect(planProgram("C:\\bin\\grok.exe", ["-p", "x"], { platform: "win32", env: {} })).toEqual({
      file: "C:\\bin\\grok.exe",
      args: ["-p", "x"],
    });
  });

  it("runs the script of an npm shim with node, so a task can hold line breaks", () => {
    const shim =
      '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\@x\\cli\\cli.js" %*\r\n';
    const io = files({ "C:\\npm\\claude.cmd": shim, "C:\\npm\\node.exe": "" });
    expect(
      planProgram("C:\\npm\\claude.cmd", ["-p", "a\nb"], { platform: "win32", env: {}, io }),
    ).toEqual({
      file: "C:\\npm\\node.exe",
      args: ["C:\\npm\\node_modules\\@x\\cli\\cli.js", "-p", "a\nb"],
    });
  });

  it("falls back to node on PATH, then to this node", () => {
    const shim = '"%_prog%" "%dp0%\\cli.js" %*';
    const io = files({ "C:\\npm\\c.cmd": shim, "C:\\n\\node.exe": "" });
    expect(
      planProgram("C:\\npm\\c.cmd", [], { platform: "win32", env: { PATH: "C:\\n" }, io }).file,
    ).toBe("C:\\n\\node.EXE");
    expect(
      planProgram("C:\\npm\\c.cmd", [], {
        platform: "win32",
        env: { PATH: "" },
        io,
        nodePath: "D:\\node.exe",
      }).file,
    ).toBe("D:\\node.exe");
  });

  it("sends an unknown .cmd through cmd.exe with quoting", () => {
    const io = files({ "C:\\t\\tool.cmd": "@echo off\r\ntool.exe %*\r\n" });
    const plan = planProgram("C:\\t\\tool.cmd", ["-p", "a & b"], {
      platform: "win32",
      env: { ComSpec: "cmd.exe" },
      io,
    });
    expect(plan.file).toBe("cmd.exe");
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.args[3]).toContain("a^ ^&^ b");
  });

  it("refuses a line break for a .cmd it cannot read through", () => {
    const io = files({ "C:\\t\\tool.cmd": "@echo off\r\ntool.exe %*\r\n" });
    expect(() =>
      planProgram("C:\\t\\tool.cmd", ["a\nb"], { platform: "win32", env: {}, io }),
    ).toThrow(SpawnError);
  });
});
