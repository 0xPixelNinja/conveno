import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ctx } from "./ctx.js";
import {
  disableLoginStart,
  enableLoginStart,
  loginStartEnabled,
  startViaServiceManager,
  startWait,
} from "./login-start.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

async function make(platform: NodeJS.Platform, run: (cmd: string) => number = () => 0) {
  const calls: string[][] = [];
  const c = await testCtx({
    platform,
    env: { PATH: "/opt/tools:/usr/bin" },
    daemonEntry: "/pkg/dist/daemon.js",
    spawnRunner: ["/usr/bin/node", "/pkg/dist/bin.js"],
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: run(cmd), stdout: "" };
    },
  });
  ctxs.push(c);
  return { c, calls };
}

describe("start at login", () => {
  it("Linux: writes a user unit that restarts only on failure, and enables it", async () => {
    const { c, calls } = await make("linux");
    expect(await enableLoginStart(c)).toEqual({ ok: true });
    const text = await readFile(join(c.home, ".config/systemd/user/conveno.service"), "utf8");
    expect(text).toContain('ExecStart="/usr/bin/node" "/pkg/dist/daemon.js"');
    expect(text).toContain('Environment="PATH=/opt/tools:/usr/bin"');
    expect(text).toContain("Restart=on-failure");
    expect(text).toContain("WantedBy=default.target");
    expect(calls).toContainEqual(["systemctl", "--user", "enable", "--now", "conveno.service"]);
  });

  it("does nothing again when the unit is already as it should be", async () => {
    const { c, calls } = await make("linux");
    await enableLoginStart(c);
    calls.length = 0;
    expect(await enableLoginStart(c)).toEqual({ ok: true });
    expect(calls).toEqual([]);
  });

  it("Linux without systemd: leaves no file and says why", async () => {
    const { c } = await make("linux", (cmd) => (cmd === "systemctl" ? 1 : 0));
    const r = await enableLoginStart(c);
    expect(r.ok).toBe(false);
    expect(r.why).toBeTruthy();
    expect(existsSync(join(c.home, ".config/systemd/user/conveno.service"))).toBe(false);
  });

  it("macOS: a LaunchAgent that restarts only after a failed exit", async () => {
    const { c, calls } = await make("darwin");
    expect(await enableLoginStart(c)).toEqual({ ok: true });
    const file = join(c.home, "Library/LaunchAgents/com.conveno.daemon.plist");
    const text = await readFile(file, "utf8");
    expect(text).toContain("<key>RunAtLoad</key><true/>");
    expect(text).toMatch(/SuccessfulExit<\/key><false\/>/);
    expect(text).toContain("<string>/pkg/dist/daemon.js</string>");
    expect(calls).toContainEqual(["launchctl", "load", "-w", file]);
  });

  it("Windows: a Run entry that starts the service through conveno", async () => {
    const { c, calls } = await make("win32");
    expect(await enableLoginStart(c)).toEqual({ ok: true });
    const [cmd, ...args] = calls[0] as string[];
    expect(cmd).toBe("reg");
    expect(args[0]).toBe("add");
    expect(args).toContain('"/usr/bin/node" "/pkg/dist/bin.js" daemon start');
  });

  it("does nothing when told not to, or when there is no path to run", async () => {
    const { c, calls } = await make("linux");
    expect(await enableLoginStart({ ...c, env: { CONVENO_NO_LOGIN_START: "1" } })).toEqual({
      ok: true,
    });
    expect(await enableLoginStart({ ...c, daemonEntry: undefined as never })).toEqual({ ok: true });
    expect(calls).toEqual([]);
  });

  it("removes what it set", async () => {
    const { c, calls } = await make("linux");
    await enableLoginStart(c);
    await disableLoginStart(c);
    expect(existsSync(join(c.home, ".config/systemd/user/conveno.service"))).toBe(false);
    expect(calls).toContainEqual(["systemctl", "--user", "disable", "conveno.service"]);
    const w = await make("win32");
    await disableLoginStart(w.c);
    expect(w.calls[0]?.slice(0, 2)).toEqual(["reg", "delete"]);
  });

  it("reads whether it starts at login, without changing anything", async () => {
    const l = await make("linux");
    expect(await loginStartEnabled(l.c)).toBe(false);
    await enableLoginStart(l.c);
    l.calls.length = 0;
    expect(await loginStartEnabled(l.c)).toBe(true);
    expect(l.calls).toEqual([["systemctl", "--user", "is-enabled", "conveno.service"]]);
    const off = await make("linux");
    await enableLoginStart(off.c);
    const disabled = { ...off.c, exec: async () => ({ code: 1, stdout: "" }) };
    expect(await loginStartEnabled(disabled)).toBe(false);

    const m = await make("darwin");
    expect(await loginStartEnabled(m.c)).toBe(false);
    await enableLoginStart(m.c);
    expect(await loginStartEnabled(m.c)).toBe(true);

    const w = await make("win32", () => 1);
    expect(await loginStartEnabled(w.c)).toBe(false);
    const w2 = await make("win32");
    expect(await loginStartEnabled(w2.c)).toBe(true);
    expect(w2.calls[0]?.slice(0, 2)).toEqual(["reg", "query"]);
  });
});

describe("start through the service manager", () => {
  /** A connect that refuses until `up()` holds; records every autoStart flag it sees. */
  const connectWhen = (up: () => boolean, seen: boolean[] = []) =>
    (async (o: { autoStart?: boolean }) => {
      seen.push(o.autoStart === true);
      if (!up()) throw new Error("ECONNREFUSED");
      return { close: async () => undefined };
    }) as unknown as Ctx["connect"];

  const withUnit = async (
    platform: NodeJS.Platform,
    run: (calls: string[][]) => (cmd: string, args: string[]) => number,
    up: (calls: string[][]) => boolean,
  ) => {
    const calls: string[][] = [];
    const exec = run(calls);
    const c = await testCtx({
      platform,
      env: { PATH: "/usr/bin" },
      daemonEntry: "/pkg/dist/daemon.js",
      spawnRunner: ["/usr/bin/node", "/pkg/dist/bin.js"],
      uid: 501,
      exec: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { code: exec(cmd, args), stdout: "" };
      },
    });
    ctxs.push(c);
    const seen: boolean[] = [];
    c.connect = connectWhen(() => up(calls), seen);
    await enableLoginStart(c, { start: false });
    calls.length = 0;
    return { c, calls, seen };
  };
  const started = (calls: string[][]) =>
    calls.some((x) => x.includes("start") || x.includes("kickstart") || x.includes("-w"));

  it("Linux: starts the unit, never spawns, and waits for the socket", async () => {
    startWait.ms = 500;
    const { c, calls, seen } = await withUnit(
      "linux",
      () => () => 0,
      (calls) => started(calls),
    );
    expect(await startViaServiceManager(c)).toBe("started");
    expect(calls).toContainEqual(["systemctl", "--user", "start", "conveno.service"]);
    expect(seen.every((auto) => !auto)).toBe(true);
  });

  it("Linux: enables a unit that is not enabled yet", async () => {
    startWait.ms = 500;
    const { c, calls } = await withUnit(
      "linux",
      () => (_cmd, args) => (args.includes("is-enabled") ? 1 : 0),
      (calls) => started(calls),
    );
    expect(await startViaServiceManager(c)).toBe("started");
    expect(calls).toContainEqual(["systemctl", "--user", "enable", "conveno.service"]);
  });

  it("Linux: systemctl failing is 'failed' so the caller falls back to auto-start", async () => {
    startWait.ms = 500;
    const { c } = await withUnit(
      "linux",
      () => (_cmd, args) => (args.includes("start") ? 1 : 0),
      () => false,
    );
    expect(await startViaServiceManager(c)).toBe("failed");
  });

  it("Linux: a daemon that never answers is 'failed'", async () => {
    startWait.ms = 150;
    startWait.stepMs = 20;
    const { c } = await withUnit(
      "linux",
      () => () => 0,
      () => false,
    );
    expect(await startViaServiceManager(c)).toBe("failed");
    startWait.stepMs = 100;
  });

  it("Linux: no unit file is 'unmanaged' and touches nothing", async () => {
    const { c, calls } = await make("linux");
    c.connect = connectWhen(() => false);
    expect(await startViaServiceManager(c)).toBe("unmanaged");
    expect(calls).toEqual([]);
  });

  it("an already answering daemon is left alone", async () => {
    const { c, calls } = await withUnit(
      "linux",
      () => () => 0,
      () => true,
    );
    expect(await startViaServiceManager(c)).toBe("started");
    expect(calls).toEqual([]);
  });

  it("macOS: kickstarts a loaded agent", async () => {
    startWait.ms = 500;
    const { c, calls } = await withUnit(
      "darwin",
      () => () => 0,
      (calls) => started(calls),
    );
    expect(await startViaServiceManager(c)).toBe("started");
    expect(calls).toContainEqual(["launchctl", "kickstart", "gui/501/com.conveno.daemon"]);
    expect(calls.some((x) => x.includes("-w"))).toBe(false);
  });

  it("macOS: loads an agent that is not loaded", async () => {
    startWait.ms = 500;
    const { c, calls } = await withUnit(
      "darwin",
      () => (_cmd, args) => (args[0] === "list" ? 1 : 0),
      (calls) => started(calls),
    );
    expect(await startViaServiceManager(c)).toBe("started");
    expect(calls.some((x) => x[1] === "load" && x[2] === "-w")).toBe(true);
    expect(calls.some((x) => x.includes("kickstart"))).toBe(false);
  });

  it("Windows and opt-outs: unmanaged, nothing run", async () => {
    const w = await make("win32");
    expect(await startViaServiceManager(w.c)).toBe("unmanaged");
    const l = await make("linux");
    expect(await startViaServiceManager({ ...l.c, env: { CONVENO_NO_LOGIN_START: "1" } })).toBe(
      "unmanaged",
    );
    expect(w.calls).toEqual([]);
    expect(l.calls).toEqual([]);
  });

  it("enableLoginStart with start:false registers without starting a second copy", async () => {
    const l = await make("linux");
    await enableLoginStart(l.c, { start: false });
    expect(l.calls).toContainEqual(["systemctl", "--user", "enable", "conveno.service"]);
    expect(l.calls.flat()).not.toContain("--now");
    const m = await make("darwin");
    await enableLoginStart(m.c, { start: false });
    expect(m.calls.some((x) => x[1] === "load")).toBe(false);
  });
});
