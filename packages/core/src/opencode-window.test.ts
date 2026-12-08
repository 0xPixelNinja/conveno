import { describe, expect, it } from "vitest";
import { isOpenCodeWindow, openCodeWindowOpen } from "./opencode-window.js";
import type { ProcessIo } from "./process-info.js";

describe("isOpenCodeWindow", () => {
  it("counts the terminal app and a run, on any OS", () => {
    for (const c of [
      "/root/.opencode/bin/opencode",
      "/root/.opencode/bin/opencode --prompt hello there",
      "opencode run fix it",
      'C:\\Users\\a\\.opencode\\bin\\opencode.exe opencode  --prompt "This is a test"',
      "node /usr/lib/node_modules/@opencode/cli/bin/opencode --continue",
    ]) {
      expect(isOpenCodeWindow(c), c).toBe(true);
    }
  });

  it("does not count the service, MCP or ACP commands, or other programs", () => {
    for (const c of [
      "C:\\Users\\a\\.opencode\\bin\\opencode.exe serve --service",
      "opencode service start",
      "opencode mcp list",
      "opencode acp",
      "opencode api GET /session",
      'node "C:\\x\\dist\\bin.js" "mcp" "--cli" "opencode"',
      "cmd.exe /d /s /c conveno hook opencode Listen",
      "vim opencode.txt",
      "",
    ]) {
      expect(isOpenCodeWindow(c), c).toBe(false);
    }
  });
});

function io(platform: NodeJS.Platform, rows: Array<[number, string]>): ProcessIo {
  return {
    platform,
    readFile: async () => {
      throw new Error("ENOENT");
    },
    run: async () => rows.map(([pid, cmd]) => `${pid} 1 ${cmd}`).join("\n"),
  };
}

describe("openCodeWindowOpen", () => {
  const service = [10, "/x/opencode serve --service"] as [number, string];
  const tui = [20, "/x/opencode"] as [number, string];

  it("is false when only the service runs", async () => {
    expect(await openCodeWindowOpen("/a", { io: io("linux", [service]) })).toBe(false);
  });

  it("is true for the folder a window works in, false for another", async () => {
    const cwdOf = async () => "/a/";
    const o = { io: io("linux", [service, tui]), cwdOf };
    expect(await openCodeWindowOpen("/a", o)).toBe(true);
    expect(await openCodeWindowOpen("/b", o)).toBe(false);
  });

  it("is true for any folder when the OS does not give a window's folder", async () => {
    const o = { io: io("win32", [service, tui]), cwdOf: async () => undefined };
    expect(await openCodeWindowOpen("C:\\any", o)).toBe(true);
  });

  it("compares folders without case on Windows", async () => {
    const o = { io: io("win32", [tui]), cwdOf: async () => "C:\\Work\\App" };
    expect(await openCodeWindowOpen("c:\\work\\app", o)).toBe(true);
  });

  it("is undefined when the process table cannot be read", async () => {
    const broken: ProcessIo = {
      platform: "linux",
      readFile: async () => "",
      run: async () => null,
    };
    expect(await openCodeWindowOpen("/a", { io: broken })).toBeUndefined();
  });
});
