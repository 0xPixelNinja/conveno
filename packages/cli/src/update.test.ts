import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SpawnPlan } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstallDeps, ProcHandle } from "./installers.js";
import {
  type CheckDeps,
  canWrite,
  detectInstaller,
  isNewer,
  latestVersion,
  manualCommand,
  packageDir,
  registryUrl,
  runUpdate,
  type UpdateRun,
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

  it("a stable build never sees the test build an rc build cached", async () => {
    const fetch = vi.fn(async (url: string) => {
      const version = url.endsWith("/next") ? "0.2.6-rc.17" : "0.2.5";
      return new Response(JSON.stringify({ version }));
    });
    const rc = deps({ fetch: fetch as never, current: "0.2.6-rc.16" });
    const stable = deps({ fetch: fetch as never, current: "0.2.5" });
    expect(await latestVersion(rc)).toBe("0.2.6-rc.17");
    expect(await latestVersion(stable)).toBe("0.2.5");
    expect(await latestVersion(rc)).toBe("0.2.6-rc.17");
    // Not even when npm does not answer.
    const down = vi.fn(async () => ({ ok: false }));
    expect(await latestVersion({ ...stable, fetch: down as never })).toBeUndefined();
  });

  it("asks again when the cache is from before it named the channels", async () => {
    const old = { checkedAt: 1_000_000, latest: "0.2.6-rc.1" };
    writeFileSync(join(dir, "update-check.json"), JSON.stringify(old));
    const fetch = reply("0.2.5");
    expect(await latestVersion(deps({ fetch }))).toBe("0.2.5");
    expect(fetch).toHaveBeenCalledTimes(1);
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

describe("canWrite", () => {
  it("leaves nothing behind, and lets the install make a folder that is missing", () => {
    expect(canWrite(dir)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
    expect(canWrite(join(dir, "missing"))).toBe(true);
  });
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says no for a folder of someone else",
    () => {
      chmodSync(dir, 0o500);
      expect(canWrite(dir)).toBe(false);
      chmodSync(dir, 0o700);
    },
  );
});

describe("runUpdate", () => {
  const NEW = "0.2.7";
  const OLD = "0.2.6";
  const pkg = () => join(dir, "lib", "node_modules", "@conveno", "cli");
  const put = (version: string, at = pkg()) => {
    mkdirSync(join(at, "dist"), { recursive: true });
    writeFileSync(join(at, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(at, "dist", "daemon.js"), "");
  };
  const wanted = (plan: SpawnPlan) => /@conveno\/cli@([^"\s]+)/.exec(plan.args.join(" "))?.[1];

  /** A run where the package manager really puts files down, and a service that runs them. */
  function world(
    over: Partial<UpdateRun> & {
      /** What the install of a version does. Default: it puts that version down and exits 0. */
      onInstall?: (version: string) => { code: number; lines?: string[] } | undefined;
      /** Which version answers after a start. Default: the one on disk. */
      answers?: (version: string | undefined) => string | undefined;
      platform?: string;
    } = {},
  ) {
    put(OLD);
    const { onInstall, answers, platform, ...rest } = over;
    const log: string[] = [];
    const install: InstallDeps = {
      ...proc(0),
      ...(platform ? { platform } : {}),
      spawn: (plan, env) => {
        const version = wanted(plan) as string;
        log.push(`install ${version}`);
        const said = onInstall?.(version);
        if (!said) put(version);
        return proc(said?.code ?? 0, said?.lines).spawn(plan, env);
      },
    };
    const run: UpdateRun = {
      scriptPath: join(pkg(), "dist", "bin.js"),
      version: NEW,
      current: OLD,
      install,
      retry: "press u",
      wasStopped: false,
      onLine: () => undefined,
      stopService: async () => void log.push("stop"),
      startService: async (entry) => {
        const file = join(dirname(dirname(entry)), "package.json");
        const version = JSON.parse(readFileSync(file, "utf8")).version as string;
        log.push(`start ${version}`);
        return answers ? answers(version) : version;
      },
      ...rest,
    };
    return { run, log };
  }
  const NPM = "npm install -g --prefer-online @conveno/cli@0.2.7";

  it("stops the service, installs the exact version, and starts the service from the new files", async () => {
    const seen: string[] = [];
    const { run, log } = world({ onLine: (l) => seen.push(l) });
    run.install.spawn = ((spawn) => (plan, env) => {
      spawn(plan, env);
      return proc(0, ["added 1 package"]).spawn(plan, env);
    })(run.install.spawn);
    expect(await runUpdate(run)).toEqual({ kind: "done" });
    expect(log).toEqual(["stop", `install ${NEW}`, `start ${NEW}`]);
    expect(seen).toEqual(["added 1 package"]);
  });

  it("starts the copy on disk again after a failed install, and says why it failed", async () => {
    const { run, log } = world({
      onInstall: () => ({ code: 1, lines: ["npm ERR! EACCES permission denied"] }),
    });
    expect(await runUpdate(run)).toEqual({
      kind: "failed",
      reason: expect.stringContaining("permissions"),
      command: NPM,
      still: OLD,
    });
    expect(log).toEqual(["stop", `install ${NEW}`, `start ${OLD}`]);
  });

  it("leaves Conveno stopped after a failed install when the person had stopped it", async () => {
    const { run, log } = world({ onInstall: () => ({ code: 1 }), wasStopped: true });
    expect(await runUpdate(run)).toMatchObject({ kind: "failed", still: OLD });
    expect(log).toEqual(["stop", `install ${NEW}`]);
  });

  it("fails when the files installed are not the version it announced", async () => {
    const { run, log } = world({ onInstall: () => ({ code: 0 }) });
    expect(await runUpdate(run)).toEqual({
      kind: "failed",
      reason: "npm installed 0.2.6, not 0.2.7.",
      command: NPM,
      still: OLD,
    });
    expect(log.at(-1)).toBe(`start ${OLD}`);
  });

  it("puts the old version back when a failed install left half a copy", async () => {
    const { run, log } = world({
      onInstall: (v) => {
        if (v !== NEW) return undefined;
        rmSync(join(pkg(), "dist"), { recursive: true });
        return { code: 1 };
      },
    });
    expect(await runUpdate(run)).toMatchObject({ kind: "failed", command: NPM, still: OLD });
    expect(log.slice(-2)).toEqual([`install ${OLD}`, `start ${OLD}`]);
  });

  it("puts back the copy npm had moved aside, without the network", async () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "conveno"), "old");
    const { run, log } = world({
      onInstall: () => {
        renameSync(pkg(), join(dirname(pkg()), ".cli-AbC1"));
        renameSync(join(bin, "conveno"), join(bin, ".conveno-XyZ2"));
        mkdirSync(join(pkg(), "node_modules"), { recursive: true });
        return { code: 1 };
      },
    });
    expect(await runUpdate(run)).toMatchObject({ kind: "failed", still: OLD });
    expect(log).toEqual(["stop", `install ${NEW}`, `start ${OLD}`]);
    expect(readdirSync(bin)).toEqual(["conveno"]);
    expect(readdirSync(dirname(pkg()))).toEqual(["cli"]);
  });

  describe("when npm is cut off while it unpacks", () => {
    const aside = () => join(dirname(pkg()), ".cli-AbC1");
    /** The new copy has its first files only; the old one and its command are moved aside. */
    const cutOff = (bin: string, spoil?: () => void) => (version: string) => {
      if (version !== NEW) {
        writeFileSync(join(bin, "conveno"), "old");
        rmSync(pkg(), { recursive: true });
        return undefined;
      }
      renameSync(pkg(), aside());
      renameSync(join(bin, "conveno"), join(bin, ".conveno-XyZ2"));
      put(NEW);
      spoil?.();
      return { code: 1 };
    };
    const start = (spoil?: () => void) => {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(join(bin, "conveno"), "old");
      const w = world({ onInstall: cutOff(bin, spoil) });
      writeFileSync(join(pkg(), "dist", "chunk.js"), "");
      return { ...w, bin };
    };

    it("keeps the old version and its command, not the half unpacked new one", async () => {
      const { run, log, bin } = start();
      expect(await runUpdate(run)).toMatchObject({ kind: "failed", still: OLD });
      expect(log).toEqual(["stop", `install ${NEW}`, `start ${OLD}`]);
      expect(readdirSync(bin)).toEqual(["conveno"]);
      expect(readdirSync(dirname(pkg()))).toEqual(["cli"]);
      expect(existsSync(join(pkg(), "dist", "chunk.js"))).toBe(true);
    });

    it("installs the old version again when the copy moved aside has files missing", async () => {
      const { run, log } = start(() => rmSync(join(aside(), "dist", "chunk.js")));
      expect(await runUpdate(run)).toMatchObject({ kind: "failed", still: OLD });
      expect(log.slice(-2)).toEqual([`install ${OLD}`, `start ${OLD}`]);
    });

    it("keeps the new version when only npm's cleaning up was cut off", async () => {
      const { run, log, bin } = start(() => {
        writeFileSync(join(dir, "bin", "conveno"), "new");
        rmSync(join(aside(), "dist"), { recursive: true });
      });
      expect(await runUpdate(run)).toEqual({ kind: "done" });
      expect(log).toEqual(["stop", `install ${NEW}`, `start ${NEW}`]);
      expect(readdirSync(bin)).toEqual(["conveno"]);
      expect(readdirSync(dirname(pkg()))).toEqual(["cli"]);
    });

    it("clears what an earlier cut off update left aside before it installs", async () => {
      const { run } = world({
        onInstall: () => {
          expect(existsSync(aside())).toBe(false);
          return undefined;
        },
      });
      put("0.2.5", aside());
      expect(await runUpdate(run)).toEqual({ kind: "done" });
    });
  });

  it("starts a second time when an old AI window had started its own version", async () => {
    let calls = 0;
    const { run, log } = world({ answers: (v) => (++calls === 1 ? OLD : v) });
    expect(await runUpdate(run)).toEqual({ kind: "done" });
    expect(log).toEqual(["stop", `install ${NEW}`, `start ${NEW}`, "stop", `start ${NEW}`]);
  });

  it("goes back to the version before when the new service does not start", async () => {
    const { run, log } = world({ answers: (v) => (v === NEW ? undefined : v) });
    expect(await runUpdate(run)).toEqual({
      kind: "failed",
      reason: "0.2.7 was installed, but its background service did not start.",
      command: "",
      still: OLD,
    });
    expect(log.slice(-4)).toEqual([`start ${NEW}`, "stop", `install ${OLD}`, `start ${OLD}`]);
  });

  it("says so, with the command, when going back fails too", async () => {
    const { run } = world({
      answers: () => undefined,
      onInstall: (v) => (v === OLD ? { code: 1 } : undefined),
    });
    expect(await runUpdate(run)).toEqual({
      kind: "failed",
      reason:
        "0.2.7 was installed, but its background service did not start. Putting 0.2.6 back failed too.",
      command: "npm install -g --prefer-online @conveno/cli@0.2.6",
    });
  });

  it("says how to start the service when the old one does not start either", async () => {
    const { run } = world({ answers: () => undefined });
    expect(await runUpdate(run)).toMatchObject({
      kind: "failed",
      reason: expect.stringMatching(/The background service did not start again\.$/),
      command: "conveno daemon start",
      still: OLD,
    });
  });

  it("stops the package manager when told to, and starts what is on disk", async () => {
    const stop = new AbortController();
    const { run, log } = world({ signal: stop.signal });
    let close: (code: number | null) => void = () => undefined;
    run.install.spawn = () => ({
      onData: () => undefined,
      onError: () => undefined,
      onClose: (cb) => {
        close = cb;
        setTimeout(() => stop.abort(), 5);
      },
      kill: () => undefined,
      stop: () => {
        log.push("ended");
        close(null);
      },
    });
    expect(await runUpdate(run)).toMatchObject({
      kind: "failed",
      reason: "The update was stopped before it finished.",
      still: OLD,
    });
    expect(log).toEqual(["stop", "ended", `start ${OLD}`]);
  });

  it("touches nothing when it cannot write to the global folder", async () => {
    const locked = join(dir, "lib", "node_modules");
    const { run, log } = world({ canWrite: (d) => d !== locked });
    expect(await runUpdate(run)).toEqual({
      kind: "failed",
      reason: `Conveno cannot write to ${locked}. Nothing was changed.`,
      command: NPM,
      still: OLD,
    });
    expect(log).toEqual([]);
  });

  describe("with pnpm, which keeps each version in its own folder", () => {
    const home = () => join(dir, "pnpm", "global", "v11");
    const copy = (v: string) => join(home(), `id-${v}`, "node_modules", "@conveno", "cli");
    function pnpm(over: Partial<UpdateRun> = {}) {
      let now = OLD;
      put(OLD, copy(OLD));
      const entries: string[] = [];
      const install: InstallDeps = {
        ...proc(0),
        spawn: (plan, env) => {
          const args = plan.args.join(" ");
          if (args.includes("root")) return proc(0, [home()]).spawn(plan, env);
          if (args.includes("list")) {
            const deps = { "@conveno/cli": { version: now, path: copy(now) } };
            const json = JSON.stringify([{ path: home(), dependencies: deps }], null, 2);
            return proc(0, ["[WARN] something", json]).spawn(plan, env);
          }
          now = wanted(plan) as string;
          put(now, copy(now));
          return proc(0).spawn(plan, env);
        },
      };
      const { run } = world({
        scriptPath: join(copy(OLD), "dist", "bin.js"),
        install,
        startService: async (entry) => {
          entries.push(entry);
          return entry.includes(`id-${NEW}`) ? NEW : OLD;
        },
        ...over,
      });
      return { run, entries };
    }

    it("finds the new copy and starts the service from it", async () => {
      const { run, entries } = pnpm();
      expect(await runUpdate(run)).toEqual({ kind: "done" });
      expect(entries).toEqual([join(copy(NEW), "dist", "daemon.js")]);
    });

    it("checks pnpm's own global folder before it stops anything", async () => {
      const seen: string[] = [];
      const { run, entries } = pnpm({
        canWrite: (d) => {
          seen.push(d);
          return false;
        },
      });
      expect(await runUpdate(run)).toMatchObject({ kind: "failed", still: OLD });
      expect(seen).toEqual([home()]);
      expect(entries).toEqual([]);
    });
  });

  it.each(["yarn", "bun"])("works with %s, which keeps one folder", async (who) => {
    const at = join(
      dir,
      who === "bun" ? ".bun/install" : "yarn",
      "global/node_modules/@conveno/cli",
    );
    put(OLD, at);
    const entries: string[] = [];
    const { run } = world({
      scriptPath: join(at, "dist", "bin.js"),
      install: {
        ...proc(0),
        spawn: (plan, env) => {
          put(NEW, at);
          return proc(0).spawn(plan, env);
        },
      },
      startService: async (entry) => {
        entries.push(entry);
        return NEW;
      },
    });
    expect(await runUpdate(run)).toEqual({ kind: "done" });
    expect(entries).toEqual([join(at, "dist", "daemon.js")]);
  });

  describe("when files stay in use", () => {
    const busy = (code: string, over: Partial<UpdateRun> = {}, platform = "win32") => {
      const { run } = world({
        platform,
        onInstall: () => ({ code: 1, lines: [`npm error code ${code}`] }),
        ...over,
      });
      return runUpdate(run);
    };
    it.each(["EPERM", "EBUSY"])("on Windows (%s) says to close the AI tools", async (code) => {
      expect(await busy(code)).toMatchObject({
        kind: "failed",
        reason: "Some files are in use. Close your AI tools, then press u again.",
        command: NPM,
      });
    });
    it("names the command when the person ran it", async () => {
      expect(await busy("EPERM", { retry: "run conveno update" })).toMatchObject({
        reason: expect.stringMatching(/run conveno update again\.$/),
      });
    });
    it("is not claimed on other systems, where EPERM is a permissions problem", async () => {
      expect(await busy("EPERM", {}, "linux")).toMatchObject({
        kind: "failed",
        reason: expect.not.stringContaining("in use"),
      });
    });
  });

  it("shows the command when it cannot tell how it was installed", async () => {
    const { run, log } = world({ scriptPath: "/work/conveno/packages/cli/dist/bin.js" });
    expect(await runUpdate(run)).toEqual({ kind: "manual", command: manualCommand(NEW) });
    expect(log).toEqual([]);
  });
});
