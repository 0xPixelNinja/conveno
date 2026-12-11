import { describe, expect, it } from "vitest";
import {
  createWindowsCwdOf,
  isOpenCodeWindow,
  openCodeWindowOpen,
  WINDOWS_CWD_SCRIPT,
} from "./opencode-window.js";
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

describe("isOpenCodeWindow, by subcommand only", () => {
  it("counts a window whose options or folder hold a subcommand's word", () => {
    for (const argv of [
      ["/x/opencode", "--log-level", "debug"],
      ["/x/opencode", "-s", "serve"],
      ["/x/opencode", "run", "serve the api"],
      ["/x/opencode", "/srv/api"],
      ["/x/opencode", "mini"],
    ]) {
      expect(isOpenCodeWindow(argv), argv.join(" ")).toBe(true);
    }
    for (const argv of [
      ["/x/opencode", "serve"],
      ["/x/opencode", "--log-level", "info", "service", "start"],
      ["/x/opencode", "api", "get", "/run"],
    ]) {
      expect(isOpenCodeWindow(argv), argv.join(" ")).toBe(false);
    }
  });
});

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

describe("createWindowsCwdOf", () => {
  const decode = (args: string[]) =>
    Buffer.from(args[args.indexOf("-EncodedCommand") + 1] ?? "", "base64").toString("utf16le");

  it("reads a window's folder once with PowerShell, and remembers it", async () => {
    const calls: string[][] = [];
    const cwdOf = createWindowsCwdOf({
      run: async (file, args) => {
        calls.push([file, ...args]);
        return "cwd=C:\\Work\\App\\\r\n";
      },
    });
    expect(await cwdOf(42, "opencode")).toBe("C:\\Work\\App\\");
    expect(await cwdOf(42, "opencode")).toBe("C:\\Work\\App\\");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("powershell.exe");
    const script = decode(calls[0] ?? []);
    expect(script).toContain("[ConvenoCwd]::Of(42)");
    expect(script).not.toContain("__PID__");
    // A new process on the same pid is read again.
    await cwdOf(42, "opencode --continue");
    expect(calls).toHaveLength(2);
  });

  it("answers undefined while the read is slow, and the real folder once it is in", async () => {
    let finish: (out: string) => void = () => undefined;
    const cwdOf = createWindowsCwdOf({
      run: () => new Promise((done) => (finish = done)),
      waitMs: 10,
    });
    expect(await cwdOf(7)).toBeUndefined();
    finish("cwd=D:\\x\r\n");
    await new Promise((r) => setTimeout(r, 0));
    expect(await cwdOf(7)).toBe("D:\\x");
  });

  it("is undefined when the read fails, and tries again later", async () => {
    let t = 0;
    let n = 0;
    const cwdOf = createWindowsCwdOf({
      run: async () => {
        n++;
        return null;
      },
      now: () => t,
    });
    expect(await cwdOf(9)).toBeUndefined();
    expect(await cwdOf(9)).toBeUndefined();
    expect(n).toBe(1);
    t += 10 * 60_000;
    await cwdOf(9);
    expect(n).toBe(2);
    expect(await cwdOf(0)).toBeUndefined();
    expect(n).toBe(2);
  });

  it("keeps a window to its own folder through openCodeWindowOpen", async () => {
    const cwdOf = createWindowsCwdOf({ run: async () => "cwd=C:\\p-oc\\\r\n" });
    const o = { io: io("win32", [[20, "C:\\x\\opencode.exe opencode"]]), cwdOf };
    expect(await openCodeWindowOpen("C:\\p-oc", o)).toBe(true);
    expect(await openCodeWindowOpen("C:\\p-oc2", o)).toBe(false);
  });

  it("only puts an integer pid into the script", () => {
    expect(WINDOWS_CWD_SCRIPT.match(/__PID__/g)).toHaveLength(1);
  });
});
