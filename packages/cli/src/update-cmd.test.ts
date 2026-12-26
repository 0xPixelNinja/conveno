import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isUpdating, UPDATING_MAX_MS, writeUpdating } from "@conveno/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InstallDeps, ProcHandle } from "./installers.js";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";
import { VERSION } from "./version.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const NEXT = "99.0.0";

const put = (pkg: string, version: string): void => {
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ version }));
  writeFileSync(join(pkg, "dist", "daemon.js"), "");
};

/** A fake package manager: it prints `lines`, runs `onRun`, and exits with `code`. */
function installer(
  code: number,
  lines: string[],
  onRun: () => void,
  platform = "linux",
): InstallDeps {
  return {
    platform,
    env: {},
    home: "/h",
    isFile: () => true,
    spawn: () => {
      onRun();
      const handle: ProcHandle = {
        onData: (cb) =>
          setImmediate(() => {
            for (const l of lines) cb(`${l}\n`);
          }),
        onClose: (cb) => setTimeout(() => cb(code), 5),
        onError: () => undefined,
        kill: () => undefined,
      };
      return handle;
    },
  };
}

async function setup(o: {
  latest?: string | undefined;
  code?: number;
  lines?: string[];
  win?: boolean;
  /** The new version's service does not start. */
  broken?: boolean;
}) {
  // No login service here: the update tests drive the CLI's own start.
  const c = await testCtx({ interactive: false, env: { CONVENO_NO_LOGIN_START: "1" } });
  ctxs.push(c);
  const pkg = join(c.root, "lib", "node_modules", "@conveno", "cli");
  put(pkg, VERSION);
  const fetchLatest = vi.fn(async () =>
    o.latest === undefined
      ? ({ ok: false } as Response)
      : ({ ok: true, json: async () => ({ version: o.latest }) } as Response),
  );
  c.updater = {
    scriptPath: join(pkg, "dist", "bin.js"),
    fetch: fetchLatest as unknown as typeof fetch,
    install: installer(
      o.code ?? 0,
      o.lines ?? [],
      () => {
        if (o.code) return;
        put(pkg, NEXT);
      },
      o.win ? "win32" : "linux",
    ),
  };
  const started = vi.fn();
  c.connect = (async (opts: { autoStart?: boolean; daemonEntry?: string }) => {
    if (!opts.autoStart) throw new Error("no daemon");
    started();
    const from = join(opts.daemonEntry ?? "", "..", "..", "package.json");
    const daemonVersion = JSON.parse(readFileSync(from, "utf8")).version as string;
    if (o.broken && daemonVersion === NEXT) throw new Error("it exited");
    return { daemonVersion, close: async () => undefined };
  }) as never;
  return { c, started, pkg };
}

describe("conveno update", () => {
  it("says so and exits 0 when this is the newest version", async () => {
    const { c, started } = await setup({ latest: "0.0.1" });
    expect(await main(["update"], c)).toBe(0);
    expect(c.outText()).toMatch(/latest/);
    expect(started).not.toHaveBeenCalled();
  });

  it("installs the newer version, starts the service again and exits 0", async () => {
    const { c, started } = await setup({ latest: NEXT });
    expect(await main(["update"], c)).toBe(0);
    expect(c.outText()).toContain(`Updated to ${NEXT}`);
    expect(started).toHaveBeenCalled();
  });

  it("starts Conveno again after an update even when it was stopped before, and leaves no hold", async () => {
    const { c, started } = await setup({ latest: NEXT });
    writeFileSync(join(c.dataDir, "stopped"), "");
    expect(await main(["update"], c)).toBe(0);
    expect(started).toHaveBeenCalled();
    expect(existsSync(join(c.dataDir, "stopped"))).toBe(false);
    expect(existsSync(join(c.dataDir, "uninstalled"))).toBe(false);
  });

  it("leaves a stopped Conveno stopped when the update fails, and starts it otherwise", async () => {
    for (const stopped of [true, false]) {
      const { c, started } = await setup({ latest: NEXT, code: 1 });
      const hold = join(c.dataDir, "stopped");
      if (stopped) writeFileSync(hold, "");
      expect(await main(["update"], c)).toBe(1);
      expect(started).toHaveBeenCalledTimes(stopped ? 0 : 1);
      expect(existsSync(hold)).toBe(stopped);
    }
  });

  it("goes back when the new service does not start, and does not say Updated", async () => {
    const { c, pkg } = await setup({ latest: NEXT, broken: true });
    writeFileSync(join(c.dataDir, "stopped"), "");
    const install = c.updater?.install as InstallDeps;
    install.spawn = ((spawn) => (plan, env) => {
      const handle = spawn(plan, env);
      if (plan.args.join(" ").includes(VERSION)) put(pkg, VERSION);
      return handle;
    })(install.spawn);
    expect(await main(["update"], c)).toBe(1);
    expect(c.outText()).not.toContain("Updated");
    expect(c.errText()).toContain(`Could not update to ${NEXT}. You're still on ${VERSION}.`);
    // Trying the new one released the stop: it is back.
    expect(existsSync(join(c.dataDir, "stopped"))).toBe(true);
  });

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)(
    "%s stops the install, starts Conveno again and clears the marker",
    async (sig, code) => {
      const { c, started } = await setup({ latest: NEXT });
      const marker = join(c.dataDir, "updating");
      const kill = vi.fn();
      let during = false;
      (c.updater?.install as InstallDeps).spawn = () => {
        let close: (code: number | null) => void = () => undefined;
        during = isUpdating(marker);
        setTimeout(() => process.emit(sig, sig), 5);
        return {
          onData: () => undefined,
          onError: () => undefined,
          onClose: (cb) => {
            close = cb;
          },
          kill: () => {
            kill();
            close(null);
          },
        };
      };
      const before = process.listenerCount(sig);
      expect(await main(["update"], c)).toBe(code);
      expect(during).toBe(true);
      expect(kill).toHaveBeenCalledTimes(1);
      expect(started).toHaveBeenCalledTimes(1);
      expect(existsSync(marker)).toBe(false);
      expect(c.errText()).toContain("The update was stopped before it finished.");
      expect(c.errText()).toContain(`You're still on ${VERSION}.`);
      expect(process.listenerCount(sig)).toBe(before);
    },
  );

  it("while an update runs, commands say so and start or stop nothing", async () => {
    const { c, started } = await setup({ latest: NEXT });
    const marker = join(c.dataDir, "updating");
    writeUpdating(marker);
    for (const args of [
      ["update"],
      ["daemon", "start"],
      ["daemon", "restart"],
      ["daemon", "stop"],
    ]) {
      expect(await main(args, c)).toBe(1);
      expect(c.errText()).toContain("Conveno is updating. Try again in a minute.");
    }
    expect(started).not.toHaveBeenCalled();
    expect(existsSync(join(c.dataDir, "stopped"))).toBe(false);
    for (const args of [["status"], ["doctor"]]) {
      expect(await main(args, c)).toBe(0);
      expect(c.outText()).toContain("Conveno is updating. Try again in a minute.");
    }
    expect(c.outText()).not.toContain("not set up");
    // The updater died long ago: the marker no longer counts.
    writeUpdating(marker, Date.now() - UPDATING_MAX_MS - 1_000);
    expect(
      await main(["daemon", "start"], {
        ...c,
        daemonEntry: join(c.root, "lib/node_modules/@conveno/cli/dist/daemon.js"),
      }),
    ).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it("exits 1 with the message when the registry cannot be reached", async () => {
    const { c } = await setup({ latest: undefined });
    expect(await main(["update"], c)).toBe(1);
    expect(c.errText()).toMatch(/Could not check/);
  });

  it("exits 1 with the reason when the install fails", async () => {
    const { c } = await setup({ latest: NEXT, code: 1, lines: ["npm error ENOTFOUND"] });
    expect(await main(["update"], c)).toBe(1);
    expect(c.errText()).toContain(`Could not update to ${NEXT}`);
    expect(c.errText()).toContain("npm install -g");
  });

  it("on Windows, files in use say to close the AI tools and run the command again", async () => {
    const { c } = await setup({
      latest: NEXT,
      code: 1,
      lines: ["npm error code EBUSY"],
      win: true,
    });
    c.updater = {
      ...(c.updater as NonNullable<typeof c.updater>),
      scriptPath: "C:/Users/u/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js",
    };
    expect(await main(["update"], c)).toBe(1);
    expect(c.errText()).toContain(
      "Some files are in use. Close your AI tools, then run conveno update again.",
    );
  });

  it("is listed in the help", async () => {
    const { c } = await setup({ latest: NEXT });
    await main(["--help"], c);
    expect(c.outText()).toMatch(/^\s+update\s+\S/m);
  });
});
