import { describe, expect, it } from "vitest";
import { type AdapterEnv, agentCommand, launcherPath, launcherText } from "./index.js";

const env = (platform: NodeJS.Platform, onPath: boolean, cmdShim = false): AdapterEnv => ({
  home: "/h",
  platform,
  cwd: "/h",
  exec: async () => ({ code: 0, stdout: "" }),
  conveno: {
    command: ["node", "bin.js"],
    launcher: {
      path: platform === "win32" ? "C:\\d\\bin\\conveno.cmd" : "/d/bin/conveno",
      text: "",
      onPath,
      cmdShim,
    },
  },
  env: {},
});

describe("launcher", () => {
  it("writes a CRLF cmd file on Windows and a sh script elsewhere", () => {
    expect(launcherText("win32", "C:\\Program Files\\nodejs\\node.exe", "C:\\c\\bin.js")).toBe(
      '@rem Written by Conveno. `conveno uninstall` removes this file.\r\n@"C:\\Program Files\\nodejs\\node.exe" "C:\\c\\bin.js" %*\r\n',
    );
    expect(launcherText("linux", "/usr/bin/node", "/a b/bin.js")).toBe(
      '#!/bin/sh\n# Written by Conveno. `conveno uninstall` removes this file.\nexec "/usr/bin/node" "/a b/bin.js" "$@"\n',
    );
  });

  it("puts the launcher in <data dir>/bin", () => {
    expect(launcherPath("win32", "C:\\d")).toBe("C:\\d\\bin\\conveno.cmd");
    expect(launcherPath("linux", "/d")).toBe("/d/bin/conveno");
  });

  it("picks the command per CLI", () => {
    expect(agentCommand(env("linux", true), "grok")).toEqual(["conveno"]);
    expect(agentCommand(env("linux", false), "grok")).toEqual(["/d/bin/conveno"]);
    expect(agentCommand(env("win32", false), "grok")).toEqual(["C:/d/bin/conveno.cmd"]);
    expect(agentCommand(env("win32", true), "grok")).toEqual(["conveno"]);
    expect(agentCommand(env("win32", true, true), "antigravity")).toEqual(["conveno.cmd"]);
    expect(agentCommand(env("win32", true, false), "antigravity")).toEqual([
      "C:/d/bin/conveno.cmd",
    ]);
    expect(agentCommand(env("linux", true), "antigravity")).toEqual(["conveno"]);
  });
});
