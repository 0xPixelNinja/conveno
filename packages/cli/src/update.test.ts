import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstallDeps, ProcHandle } from "./installers.js";
import {
  type CheckDeps,
  detectInstaller,
  isNewer,
  latestVersion,
  manualCommand,
  packageDir,
  registryUrl,
  runUpdate,
  updateCheckOff,
  updateStep,
} from "./update.js";

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "conveno-update-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const reply = (version: unknown, ok = true) =>
  vi.fn(async () => ({ ok, json: async () => ({ version }) }) as unknown as Response);

function deps(over: Partial<CheckDeps> = {}): CheckDeps {
  return {
    settingsFile: join(dir, "settings.json"),
    env: {},
    now: () => 1_000_000,
    current: "0.2.5",
    ...over,
  };
}

describe("isNewer", () => {
  it("compares versions", () => {
    expect(isNewer("0.2.2", "0.2.1")).toBe(true);
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("0.2.1", "0.2.1")).toBe(false);
    expect(isNewer("0.2.0", "0.2.1")).toBe(false);
  });
  it("puts a release above its release candidates", () => {
    expect(isNewer("0.2.1", "0.2.1-rc.1")).toBe(true);
    expect(isNewer("0.2.1-rc.1", "0.2.1")).toBe(false);
    expect(isNewer("0.2.1-rc.2", "0.2.1-rc.1")).toBe(true);
    expect(isNewer("0.2.0", "0.2.1-rc.1")).toBe(false);
  });
  it("ignores what it cannot read", () => {
    expect(isNewer("nope", "0.2.1")).toBe(false);
  });
});

describe("the daily check", () => {
  it("asks npm with a plain request and caches the answer for a day", async () => {
    const fetch = reply("0.2.2");
    expect(await latestVersion(deps({ fetch }))).toBe("0.2.2");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(registryUrl("latest"));
    expect(Object.keys(init.headers as object)).toEqual(["accept"]);
    expect(await latestVersion(deps({ fetch, now: () => 1_000_000 + 3_600_000 }))).toBe("0.2.2");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await latestVersion(deps({ fetch, now: () => 1_000_000 + 90_000_000 }))).toBe("0.2.2");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("an rc build is offered the newer of the next rc and the release", async () => {
    const answer = (url: string) =>
      new Response(JSON.stringify({ version: url.endsWith("/next") ? "0.2.6-rc.17" : "0.2.5" }));
    const fetch = vi.fn(async (url: string) => answer(url));
    expect(await latestVersion(deps({ fetch: fetch as never, current: "0.2.6-rc.16" }))).toBe(
      "0.2.6-rc.17",
    );
    const stable = vi.fn(async (url: string) => answer(url));
    expect(
      await latestVersion(
        deps({ fetch: stable as never, current: "0.2.5", settingsFile: undefined }),
      ),
    ).toBe("0.2.5");
    expect(stable).toHaveBeenCalledTimes(1);
  });

  it("says nothing when offline, and keeps the last answer", async () => {
    const down = vi.fn(async () => {
      throw new Error("ENOTFOUND");
    });
    expect(await latestVersion(deps({ fetch: down as never }))).toBeUndefined();
    await latestVersion(deps({ fetch: reply("0.2.2") }));
    const later = deps({ fetch: down as never, now: () => 1_000_000 + 90_000_000 });
    // The request failed: nothing is thrown and the last answer is not lost.
    expect(await latestVersion(later)).toBeUndefined();
    expect(await latestVersion(deps({ fetch: reply(7), now: () => 1_000_000 + 90_000_000 }))).toBe(
      "0.2.2",
    );
    expect(await latestVersion(deps({ fetch: reply("0.2.3", false) }), { force: true })).toBe(
      "0.2.2",
    );
  });

  it("does not ask when turned off by the environment or the settings", async () => {
    const fetch = reply("0.2.2");
    expect(await latestVersion(deps({ fetch, env: { CONVENO_NO_UPDATE_CHECK: "1" } }))).toBe(
      undefined,
    );
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ updateCheck: false }));
    expect(await latestVersion(deps({ fetch }))).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(
      updateCheckOff(deps({ env: { CONVENO_NO_UPDATE_CHECK: "0" }, settingsFile: undefined })),
    ).toBe(false);
    // Asking by hand still works.
    expect(await latestVersion(deps({ fetch }), { force: true })).toBe("0.2.2");
    expect(readFileSync(join(dir, "update-check.json"), "utf8")).toContain("0.2.2");
  });
});

describe("how Conveno was installed", () => {
  it.each([
    ["/usr/lib/node_modules/@conveno/cli/dist/bin.js", "npm"],
    ["/home/a/.nvm/versions/node/v24/lib/node_modules/@conveno/cli/dist/bin.js", "npm"],
    ["C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js", "npm"],
    [
      "/home/a/.local/share/pnpm/global/5/node_modules/.pnpm/x/node_modules/@conveno/cli/dist/bin.js",
      "pnpm",
    ],
    [
      "C:\\Users\\a\\AppData\\Local\\pnpm\\global\\5\\node_modules\\@conveno\\cli\\dist\\bin.js",
      "pnpm",
    ],
    ["/home/a/.config/yarn/global/node_modules/@conveno/cli/dist/bin.js", "yarn"],
    ["/home/a/.bun/install/global/node_modules/@conveno/cli/dist/bin.js", "bun"],
  ])("%s is %s", (path, who) => {
    expect(detectInstaller(path)).toBe(who);
  });
  it("does not guess for npx, a project or a checkout", () => {
    expect(
      detectInstaller("/home/a/.npm/_npx/1/node_modules/@conveno/cli/dist/bin.js"),
    ).toBeUndefined();
    expect(detectInstaller("/work/app/node_modules/@conveno/cli/dist/bin.js")).toBeUndefined();
    expect(detectInstaller("/work/conveno/packages/cli/dist/bin.js")).toBeUndefined();
    expect(detectInstaller(undefined)).toBeUndefined();
  });
  it("builds the global install of the exact version for each, with .cmd on Windows", () => {
    const v = "0.2.7";
    expect(updateStep("npm", "linux", v).display).toBe(
      "npm install -g --prefer-online @conveno/cli@0.2.7",
    );
    expect(updateStep("pnpm", "linux", v).display).toBe("pnpm add -g @conveno/cli@0.2.7");
    expect(updateStep("yarn", "linux", v).display).toBe("yarn global add @conveno/cli@0.2.7");
    expect(updateStep("bun", "linux", v).display).toBe("bun add -g @conveno/cli@0.2.7");
    expect(updateStep("npm", "win32", v).file).toBe("npm.cmd");
    expect(updateStep("pnpm", "win32", v).file).toBe("pnpm.cmd");
    expect(updateStep("bun", "win32", v).file).toBe("bun");
  });
  it("finds the global folder's link to the package, not this version's own folder", () => {
    expect(packageDir("/usr/lib/node_modules/@conveno/cli/dist/bin.js")).toBe(
      join("/usr/lib/node_modules/@conveno/cli"),
    );
    expect(
      packageDir(
        "/h/.local/share/pnpm/global/5/node_modules/.pnpm/@conveno+cli@0.2.6/node_modules/@conveno/cli/dist/bin.js",
      ),
    ).toBe(join("/h/.local/share/pnpm/global/5/node_modules/@conveno/cli"));
    expect(packageDir("/work/conveno/packages/cli/dist/bin.js")).toBeUndefined();
  });
});

function proc(
  code: number,
  lines: string[] = [],
  onRun: () => void = () => undefined,
): InstallDeps {
  return {
    platform: "linux",
    env: {},
    home: "/h",
    isFile: () => true,
    spawn: () => {
      onRun();
      const handle: ProcHandle = {
        onData: (cb) => setImmediate(() => for_(lines, cb)),
        onClose: (cb) => setTimeout(() => cb(code), 5),
        onError: () => undefined,
        kill: () => undefined,
      };
      return handle;
    },
  };
}
const for_ = (lines: string[], cb: (c: string) => void): void => {
  for (const l of lines) cb(`${l}\n`);
};

describe("runUpdate", () => {
  const pkg = () => join(dir, "lib", "node_modules", "@conveno", "cli");
  const scriptPath = () => join(pkg(), "dist", "bin.js");
  /** The package manager's install: it leaves this version's files in the global folder. */
  const installs = (version: string) => () => {
    mkdirSync(pkg(), { recursive: true });
    writeFileSync(join(pkg(), "package.json"), JSON.stringify({ version }));
  };
  const base = {
    version: "0.2.7",
    retry: "press u",
    onLine: () => undefined,
    stopService: async () => undefined,
  };

  it("stops the service, installs the exact version, and starts the service from the new files", async () => {
    const order: string[] = [];
    const install = proc(0, ["added 1 package"], () => {
      order.push("install");
      installs("0.2.7")();
    });
    const seen: string[] = [];
    const out = await runUpdate({
      ...base,
      scriptPath: scriptPath(),
      install,
      onLine: (l) => seen.push(l),
      stopService: async () => void order.push("stop"),
      startService: async (entry) => {
        order.push(`start ${entry}`);
        return "0.2.7";
      },
    });
    expect(out).toEqual({ kind: "done" });
    expect(order).toEqual(["stop", "install", `start ${join(pkg(), "dist", "daemon.js")}`]);
    expect(seen).toEqual(["added 1 package"]);
  });

  it("fails when the files installed are not the version it announced", async () => {
    const startService = vi.fn(async () => "0.2.7");
    const out = await runUpdate({
      ...base,
      scriptPath: scriptPath(),
      install: proc(0, [], installs("0.2.6")),
      startService,
    });
    expect(out).toEqual({
      kind: "failed",
      reason: "npm installed 0.2.6, not 0.2.7.",
      command: "npm install -g --prefer-online @conveno/cli@0.2.7",
    });
    expect(startService).not.toHaveBeenCalled();
  });

  it("restarts a service still on the old version once, then says so", async () => {
    const stopService = vi.fn(async () => undefined);
    const again = vi.fn().mockResolvedValueOnce("0.2.6").mockResolvedValueOnce("0.2.7");
    expect(
      await runUpdate({
        ...base,
        scriptPath: scriptPath(),
        install: proc(0, [], installs("0.2.7")),
        stopService,
        startService: again,
      }),
    ).toEqual({ kind: "done" });
    expect(stopService).toHaveBeenCalledTimes(2);
    const out = await runUpdate({
      ...base,
      scriptPath: scriptPath(),
      install: proc(0, [], installs("0.2.7")),
      startService: async () => "0.2.6",
    });
    expect(out).toEqual({
      kind: "done",
      note: "The background service is still 0.2.6. Run conveno daemon stop, then open Conveno again.",
    });
  });

  describe("when files stay in use", () => {
    const winPath = "C:/Users/u/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js";
    it.each(["EPERM", "EBUSY"])("on Windows (%s) says to close the AI tools", async (code) => {
      const install = proc(1, [`npm error code ${code}`, "npm error syscall rmdir"]);
      const out = await runUpdate({
        ...base,
        scriptPath: winPath,
        install: { ...install, platform: "win32" },
        startService: async () => "0.2.7",
      });
      expect(out).toEqual({
        kind: "failed",
        reason: "Some files are in use. Close your AI tools, then press u again.",
        command: "npm install -g --prefer-online @conveno/cli@0.2.7",
      });
    });
    it("names the command when the person ran it", async () => {
      const out = await runUpdate({
        ...base,
        retry: "run conveno update",
        scriptPath: winPath,
        install: { ...proc(1, ["npm error code EPERM"]), platform: "win32" },
        startService: async () => "0.2.7",
      });
      expect(out).toMatchObject({ reason: expect.stringMatching(/run conveno update again\.$/) });
    });
    it("is not claimed on other systems, where EPERM is a permissions problem", async () => {
      const out = await runUpdate({
        ...base,
        scriptPath: scriptPath(),
        install: proc(1, ["npm error code EPERM"]),
        startService: async () => "0.2.7",
      });
      expect(out).toMatchObject({ kind: "failed", reason: expect.not.stringContaining("in use") });
    });
  });

  it("says why it failed and what to run", async () => {
    const out = await runUpdate({
      ...base,
      scriptPath: scriptPath(),
      install: proc(1, ["npm ERR! EACCES permission denied"]),
      startService: async () => "0.2.7",
    });
    expect(out.kind).toBe("failed");
    if (out.kind === "failed") {
      expect(out.reason).toContain("permissions");
      expect(out.command).toBe("npm install -g --prefer-online @conveno/cli@0.2.7");
    }
  });

  it("shows the command when it cannot tell how it was installed", async () => {
    const spawn = vi.fn();
    const out = await runUpdate({
      ...base,
      scriptPath: "/work/conveno/packages/cli/dist/bin.js",
      install: { ...proc(0), spawn },
      startService: async () => "0.2.7",
    });
    expect(out).toEqual({ kind: "manual", command: manualCommand("0.2.7") });
    expect(spawn).not.toHaveBeenCalled();
  });
});
