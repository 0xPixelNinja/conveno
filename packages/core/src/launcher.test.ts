import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AdapterEnv,
  agentCommand,
  launcherPath,
  launcherText,
  needsQuoting,
  planLauncher,
  uninstallLauncher,
  usesLauncher,
} from "./index.js";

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

  it("uses ~/.conveno/bin on macOS, whose data dir has a space", () => {
    expect(
      launcherPath("darwin", "/Users/me/Library/Application Support/conveno", "/Users/me"),
    ).toBe("/Users/me/.conveno/bin/conveno");
    expect(launcherPath("linux", "/d", "/Users/me")).toBe("/d/bin/conveno");
  });

  it("falls back to what ran before when the launcher path has a space", () => {
    const e = env("win32", false);
    if (e.conveno.launcher) e.conveno.launcher.spaced = true;
    e.conveno.bin = "C:\\b\\bin.js";
    e.conveno.command = ["C:\\node.exe", "C:\\b\\bin.js"];
    expect(agentCommand(e, "grok")).toEqual(["C:\\node.exe", "C:\\b\\bin.js"]);
    expect(usesLauncher(e, "grok")).toBe(false);
    // On PATH with no .cmd beside it, agy used node and the script before.
    const p = env("win32", true);
    if (p.conveno.launcher) p.conveno.launcher.spaced = true;
    p.conveno.command = ["conveno"];
    p.conveno.bin = "C:\\b\\bin.js";
    expect(agentCommand(p, "antigravity")).toEqual(["node", "C:\\b\\bin.js"]);
    expect(agentCommand(p, "grok")).toEqual(["conveno"]);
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

  it("uninstall prunes bin, and ~/.conveno too", async () => {
    const root = await mkdtemp(join(tmpdir(), "conveno-launcher-"));
    try {
      for (const [dir, n] of [
        [join(root, "d", "bin"), 1],
        [join(root, ".conveno", "bin"), 2],
      ] as const) {
        await mkdir(dir, { recursive: true });
        const path = join(dir, "conveno");
        await writeFile(path, launcherText("linux", "/n", "/b.js"));
        const e = env("linux", false);
        if (e.conveno.launcher) e.conveno.launcher.path = path;
        expect(await uninstallLauncher(e)).toMatchObject({ deleteFile: true, pruneEmptyDir: n });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("plans the sh launcher executable, and the .cmd without a mode", async () => {
    const root = await mkdtemp(join(tmpdir(), "conveno-launcher-"));
    try {
      const mac = env("darwin", false);
      if (mac.conveno.launcher)
        mac.conveno.launcher.path = join(root, ".conveno", "bin", "conveno");
      const planned = await planLauncher(mac, "grok");
      expect(planned).toMatchObject({ kind: "add", mode: 0o755, pruneEmptyDir: 2 });
      const win = await planLauncher(env("win32", false), "grok");
      expect(win).toBeDefined();
      expect(win?.mode).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("needsQuoting matches what is safe unquoted in bash, PowerShell and cmd", () => {
    for (const ok of ["conveno", "/a/b-c_d.e/conveno", "C:/Users/JOHNSM~1/x", "a~b", "x=1,2:3"]) {
      expect(needsQuoting(ok)).toBe(false);
    }
    // A leading `~` is expanded by bash.
    for (const bad of [
      "~/x",
      "a b",
      "C:/Program Files(x86)/x",
      "o'brien",
      "jos\u00e9",
      "a$b",
      "",
    ]) {
      expect(needsQuoting(bad)).toBe(true);
    }
  });
});
