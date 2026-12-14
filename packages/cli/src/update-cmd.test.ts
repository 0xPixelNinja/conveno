import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InstallDeps, ProcHandle } from "./installers.js";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const NEXT = "99.0.0";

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
}) {
  // No login service here: the update tests drive the CLI's own start.
  const c = await testCtx({ interactive: false, env: { CONVENO_NO_LOGIN_START: "1" } });
  ctxs.push(c);
  const pkg = join(c.root, "lib", "node_modules", "@conveno", "cli");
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
        mkdirSync(pkg, { recursive: true });
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ version: NEXT }));
      },
      o.win ? "win32" : "linux",
    ),
  };
  const started = vi.fn();
  c.connect = (async (opts: { autoStart?: boolean }) => {
    if (!opts.autoStart) throw new Error("no daemon");
    started();
    return { daemonVersion: NEXT, close: async () => undefined };
  }) as never;
  return { c, started };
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
