import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type ClientError, connect } from "./index.js";
import { startWait, unitFile } from "./service-start.js";
import {
  type FakeServer,
  removeTempDirs,
  startFakeServer,
  tempDataDir,
  tempSocketPath,
} from "./test-utils.js";

process.env.CONVENO_DAEMON_START = "detached";

const servers: FakeServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  removeTempDirs();
  startWait.ms = 10_000;
});

/** A home with the systemd unit in it, and a fake systemctl that can bring the fake daemon up. */
async function withUnit(onStart: () => Promise<void> | void, startCode = 0) {
  const home = await tempDataDir();
  const unit = unitFile(home, {});
  await mkdir(dirname(unit), { recursive: true });
  await writeFile(unit, "[Service]\n");
  const calls: string[] = [];
  const exec = async (cmd: string, args: string[]) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (args[1] === "start") {
      if (startCode === 0) await onStart();
      return { code: startCode, stdout: "" };
    }
    return { code: 0, stdout: "" };
  };
  return { home, calls, service: { platform: "linux" as const, home, env: {}, exec } };
}

describe("auto-start through the login service", () => {
  it("starts through systemctl and does not spawn when the unit is there", async () => {
    const s = await startFakeServer();
    servers.push(s);
    await s.stop();
    const spawned = join(s.dataDir, "spawned");
    const u = await withUnit(() => s.start());
    const c = await connect({
      kind: "mcp",
      dataDir: s.dataDir,
      socketPath: s.socketPath,
      daemonEntry: join(s.dataDir, "never.js"),
      startTimeoutMs: 2_000,
      service: u.service,
    });
    expect(u.calls).toContain("systemctl --user start conveno.service");
    expect(existsSync(spawned)).toBe(false);
    expect((await c["session.list"]({})).sessions).toHaveLength(1);
    await c.close();
  });

  it("falls back to its own start when systemctl fails", async () => {
    const dir = await tempDataDir();
    const u = await withUnit(() => undefined, 1);
    const err = await connect({
      kind: "mcp",
      dataDir: dir,
      socketPath: tempSocketPath(dir),
      daemonEntry: join(dir, "missing-daemon.js"),
      startTimeoutMs: 300,
      service: u.service,
    }).catch((e: unknown) => e);
    expect(u.calls).toContain("systemctl --user start conveno.service");
    // The detached spawn of a missing script is what failed: the fallback ran.
    expect((err as ClientError).kind).toMatch(/start_exited|start_timeout/);
  });

  it("does not use systemctl while held stopped", async () => {
    const dir = await tempDataDir();
    await writeFile(join(dir, "stopped"), "");
    const u = await withUnit(() => undefined);
    const err = await connect({
      kind: "adapter",
      dataDir: dir,
      socketPath: tempSocketPath(dir),
      daemonEntry: "/nope.js",
      service: u.service,
    }).catch((e: unknown) => e);
    expect((err as ClientError).kind).toBe("stopped");
    expect(u.calls).toEqual([]);
  });

  it("does not use the login service on Windows", async () => {
    const dir = await tempDataDir();
    const u = await withUnit(() => undefined);
    await connect({
      kind: "mcp",
      dataDir: dir,
      socketPath: tempSocketPath(dir),
      daemonEntry: join(dir, "missing-daemon.js"),
      startTimeoutMs: 300,
      service: { ...u.service, platform: "win32" },
    }).catch(() => undefined);
    expect(u.calls).toEqual([]);
  });
});
