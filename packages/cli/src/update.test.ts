import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstallDeps, ProcHandle } from "./installers.js";
import {
  type CheckDeps,
  detectInstaller,
  isNewer,
  latestVersion,
  MANUAL_COMMAND,
  REGISTRY_URL,
  runUpdate,
  updateCheckOff,
  updateStep,
} from "./update.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-update-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const reply = (version: unknown, ok = true) =>
  vi.fn(async () => ({ ok, json: async () => ({ version }) }) as unknown as Response);

function deps(over: Partial<CheckDeps> = {}): CheckDeps {
  return { settingsFile: join(dir, "settings.json"), env: {}, now: () => 1_000_000, ...over };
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
    expect(url).toBe(REGISTRY_URL);
    expect(Object.keys(init.headers as object)).toEqual(["accept"]);
    expect(await latestVersion(deps({ fetch, now: () => 1_000_000 + 3_600_000 }))).toBe("0.2.2");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await latestVersion(deps({ fetch, now: () => 1_000_000 + 90_000_000 }))).toBe("0.2.2");
    expect(fetch).toHaveBeenCalledTimes(2);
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
  it("builds the global install for each, with .cmd on Windows", () => {
    expect(updateStep("npm", "linux").display).toBe("npm install -g @conveno/cli@latest");
    expect(updateStep("pnpm", "linux").display).toBe("pnpm add -g @conveno/cli@latest");
    expect(updateStep("yarn", "linux").display).toBe("yarn global add @conveno/cli@latest");
    expect(updateStep("bun", "linux").display).toBe("bun add -g @conveno/cli@latest");
    expect(updateStep("npm", "win32").file).toBe("npm.cmd");
    expect(updateStep("pnpm", "win32").file).toBe("pnpm.cmd");
    expect(updateStep("bun", "win32").file).toBe("bun");
  });
});

function proc(code: number, lines: string[] = []): InstallDeps {
  return {
    platform: "linux",
    env: {},
    home: "/h",
    isFile: () => true,
    spawn: () => {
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
  const scriptPath = "/usr/lib/node_modules/@conveno/cli/dist/bin.js";
  const stopService = async () => undefined;
  it("stops the service before installing, and on Windows says to close the AI tools when files stay in use", async () => {
    const order: string[] = [];
    const install = proc(1, ["npm error code EPERM", "npm error syscall rmdir"]);
    const out = await runUpdate({
      scriptPath: "C:/Users/u/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js",
      install: {
        ...install,
        platform: "win32",
        spawn: (plan, env) => {
          order.push("install");
          return install.spawn(plan, env);
        },
      },
      onLine: () => undefined,
      stopService: async () => void order.push("stop"),
    });
    expect(order).toEqual(["stop", "install"]);
    expect(out.kind).toBe("failed");
    if (out.kind === "failed") {
      expect(out.reason).toContain("Close your AI tools");
      expect(out.command).toBe("npm install -g @conveno/cli@latest");
    }
  });
  it("installs with the matching package manager and reports progress", async () => {
    const seen: string[] = [];
    const out = await runUpdate({
      scriptPath,
      install: proc(0, ["added 1 package"]),
      onLine: (l) => seen.push(l),
      stopService,
    });
    expect(out).toEqual({ kind: "done" });
    expect(seen).toEqual(["added 1 package"]);
  });
  it("says why it failed and what to run", async () => {
    const out = await runUpdate({
      scriptPath,
      install: proc(1, ["npm ERR! EACCES permission denied"]),
      onLine: () => undefined,
      stopService,
    });
    expect(out.kind).toBe("failed");
    if (out.kind === "failed") {
      expect(out.reason).toContain("permissions");
      expect(out.command).toBe("npm install -g @conveno/cli@latest");
    }
  });
  it("shows the command when it cannot tell how it was installed", async () => {
    const spawn = vi.fn();
    const out = await runUpdate({
      scriptPath: "/work/conveno/packages/cli/dist/bin.js",
      install: { ...proc(0), spawn },
      onLine: () => undefined,
      stopService,
    });
    expect(out).toEqual({ kind: "manual", command: MANUAL_COMMAND });
    expect(spawn).not.toHaveBeenCalled();
  });
});
