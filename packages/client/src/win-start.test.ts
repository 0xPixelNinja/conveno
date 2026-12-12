import { describe, expect, it } from "vitest";
import { cmdSafe, startViaWmi, wmiCommandLine } from "./win-start.js";

describe("wmiCommandLine", () => {
  it("quotes the program, the entry and the log, and appends output to the log", () => {
    expect(
      wmiCommandLine("C:\\Program Files\\nodejs\\node.exe", "C:\\a b\\daemon.js", "C:\\d\\s.log"),
    ).toBe(
      'cmd.exe /d /s /c ""C:\\Program Files\\nodejs\\node.exe" "C:\\a b\\daemon.js" >>"C:\\d\\s.log" 2>&1"',
    );
  });
  it("starts node itself with the arguments when there is no log", () => {
    expect(
      wmiCommandLine("C:\\n\\node.exe", "C:\\c\\bin.js", undefined, ["grok-wake", "ab-12"]),
    ).toBe('"C:\\n\\node.exe" "C:\\c\\bin.js" "grok-wake" "ab-12"');
    expect(wmiCommandLine("node.exe", "bin.js", undefined, ['a"b'])).toBeUndefined();
  });
  it("refuses a path cmd.exe would read differently", () => {
    expect(wmiCommandLine("node.exe", "C:\\50%\\d.js", "C:\\l.log")).toBeUndefined();
    expect(cmdSafe("C:\\x^y")).toBe(false);
    expect(cmdSafe("C:\\plain dir\\x")).toBe(true);
  });
});

describe("startViaWmi", () => {
  const base = {
    node: "node.exe",
    entry: "d.js",
    logPath: "l.log",
    env: { A: "1", B: undefined },
    cwd: "C:\\",
  };
  it("sends the environment, command and folder over stdin and returns the pid", async () => {
    let seen = "";
    const r = await startViaWmi({
      ...base,
      run: async (_s, stdin) => {
        seen = stdin;
        return { code: 0, stdout: "4242\n" };
      },
    });
    expect(r).toEqual({ pid: 4242 });
    const p = JSON.parse(Buffer.from(seen, "base64").toString("utf8")) as {
      vars: string[];
      cmd: string;
      cwd: string;
    };
    expect(p.vars).toEqual(["A=1"]);
    expect(p.cmd).toContain("node.exe");
    expect(p.cwd).toBe("C:\\");
  });
  it("gives up on a non-zero return value, a bad pid, or a throw", async () => {
    expect(
      await startViaWmi({ ...base, run: async () => ({ code: 8, stdout: "" }) }),
    ).toBeUndefined();
    expect(
      await startViaWmi({ ...base, run: async () => ({ code: 0, stdout: "x" }) }),
    ).toBeUndefined();
    expect(
      await startViaWmi({
        ...base,
        run: async () => {
          throw new Error("no powershell");
        },
      }),
    ).toBeUndefined();
  });
});
