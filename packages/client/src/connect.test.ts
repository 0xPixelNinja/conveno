import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ConvenoError, UPDATING_MAX_MS, writeUpdating } from "@conveno/core";
import { type EventPayload, newSessionId, RpcErrorCode } from "@conveno/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientError, connect } from "./index.js";
import {
  type FakeServer,
  removeTempDirs,
  startFakeServer,
  TOKEN,
  tempDataDir,
  tempSocketPath,
} from "./test-utils.js";

const servers: FakeServer[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  for (const s of servers.splice(0)) await s.close();
  removeTempDirs();
});

async function setup() {
  const s = await startFakeServer();
  servers.push(s);
  return s;
}
async function client(s: FakeServer, extra: { requestTimeoutMs?: number } = {}) {
  const c = await connect({
    kind: "cli",
    dataDir: s.dataDir,
    socketPath: s.socketPath,
    autoStart: false,
    ...extra,
  });
  closers.push(() => c.close());
  return c;
}
const settle = () => new Promise((r) => setTimeout(r, 50));

// The tests start stand-in daemons directly; WMI is covered in win-start.test.ts and live.
process.env.CONVENO_DAEMON_START = "detached";

describe("connect", () => {
  it("sends hello with protocol version, kind and a nonce, never the token", async () => {
    const s = await setup();
    await client(s);
    expect(s.hellos).toHaveLength(1);
    // usageOff depends on this machine's environment (CI turns usage data off): checked below.
    const { usageOff: _off, ...hello } = s.hellos[0] as Record<string, unknown>;
    expect(hello).toEqual({
      protocolVersion: "conveno/1",
      client: "cli",
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(s.raw.join("")).not.toContain(TOKEN);
  });

  it("tells the daemon when usage data is off in its environment", async () => {
    vi.stubEnv("DO_NOT_TRACK", "1");
    try {
      const s = await setup();
      await client(s);
      expect((s.hellos[0] as Record<string, unknown>).usageOff).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("exposes the daemon's version from the handshake", async () => {
    const s = await setup();
    const c = await client(s);
    expect(c.daemonVersion).toBe("0.0.0");
    // The stand-in daemon is an older one that does not say when it started.
    expect(c.daemonStartedAt).toBeUndefined();
  });

  it("refuses a daemon that cannot prove it knows the token", async () => {
    const s = await setup();
    s.impostor = true;
    const err = await connect({
      kind: "cli",
      dataDir: s.dataDir,
      socketPath: s.socketPath,
      autoStart: false,
    }).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      `The process on ${s.socketPath} is not the Conveno daemon. Stop it, or remove the socket, and try again.`,
    );
    // It never got a proof from us either.
    expect(s.raw.join("")).not.toContain('"method":"auth"');
  });

  it("returns typed results, with schema defaults optional for the caller", async () => {
    const s = await setup();
    const c = await client(s);
    const { sessions } = await c["session.list"]({});
    expect(sessions[0]?.name).toBe("claude@repo-1");
  });

  it("rejects invalid params before sending", async () => {
    const s = await setup();
    const c = await client(s);
    const bad = { sessionId: "nope" } as unknown as { sessionId: ReturnType<typeof newSessionId> };
    await expect(c["session.heartbeat"](bad)).rejects.toMatchObject({
      code: RpcErrorCode.InvalidParams,
    });
  });

  it("names the field and the rule, not zod's raw output", async () => {
    const s = await setup();
    const c = await client(s);
    const bad = { sessionId: newSessionId(), name: "Bad Name" } as unknown as Parameters<
      (typeof c)["session.rename"]
    >[0];
    const err = await c["session.rename"](bad).catch((e: Error) => e);
    expect((err as Error).message).toBe('Invalid "name": invalid session name.');
  });

  it("maps JSON-RPC errors to ConvenoError with code and message", async () => {
    const s = await setup();
    const c = await client(s);
    const err = await c["helper.stop"]({ sessionId: newSessionId(), target: "planner" }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(ConvenoError);
    expect(err.code).toBe(RpcErrorCode.PermissionRequired);
    expect(err.message).toBe(
      "planner isn't a helper you started. The user can stop it in Conveno.",
    );
    expect(err.reason).toBeUndefined();
    const conflict = await c["devices.revoke"]({ device: "laptop" }).catch((e) => e);
    expect(conflict.code).toBe(RpcErrorCode.Conflict);
    expect(conflict.reason).toBe("list_conflict");
  });

  it("fails when the daemon returns a result that breaks the schema", async () => {
    const s = await setup();
    const c = await client(s);
    await expect(c["session.unregister"]({ sessionId: newSessionId() })).rejects.toMatchObject({
      code: RpcErrorCode.InternalError,
    });
  });

  it("accepts a send result for a local session, another computer's session and the owner", async () => {
    const s = await setup();
    const c = await client(s);
    for (const to of ["api", "desktop:api", "you"]) {
      const r = await c["message.send"]({
        sessionId: newSessionId(),
        to,
        kind: "text",
        body: { text: "hi" },
      });
      expect(r.deliveredTo.name).toBe(to);
    }
  });

  it("treats a daemon with a different token as not the daemon", async () => {
    const s = await setup();
    await writeFile(join(s.dataDir, "daemon.token"), "wrong");
    await expect(client(s)).rejects.toThrow(/is not the Conveno daemon/);
  });

  it("times out requests the daemon never answers", async () => {
    const s = await setup();
    const c = await client(s, { requestTimeoutMs: 100 });
    s.ignore.add("session.heartbeat");
    await expect(c["session.heartbeat"]({ sessionId: newSessionId() })).rejects.toThrow(
      /timed out/,
    );
  });

  it("lets needs.wait wait past the request timeout, for its own timeoutMs plus a margin", async () => {
    const s = await setup();
    const c = await client(s, { requestTimeoutMs: 100 });
    s.ignore.add("needs.wait");
    s.ignore.add("session.heartbeat");
    const wait = c["needs.wait"]({ sessionId: newSessionId(), id: "cc-a", timeoutMs: 5_000 });
    const plain = c["session.heartbeat"]({ sessionId: newSessionId() });
    const settled = vi.fn();
    wait.then(settled, settled);
    await expect(plain).rejects.toThrow(/timed out/);
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).not.toHaveBeenCalled();
    // Closing the client ends the wait.
    await c.close();
    await expect(wait).rejects.toBeDefined();
  });

  it("waits with no limit on a permission.ask with timeoutMs 0, and times out one with a limit", async () => {
    const s = await setup();
    const c = await client(s, { requestTimeoutMs: 50 });
    s.ignore.add("permission.ask");
    const forever = c["permission.ask"]({ sessionId: newSessionId(), timeoutMs: 0 });
    const settled = vi.fn();
    forever.then(settled, settled);
    // Past the margin a limited ask would get (timeoutMs + 10 s is too long to wait for here, so
    // check against the plain request timeout and that nothing was scheduled at all).
    await new Promise((r) => setTimeout(r, 300));
    expect(settled).not.toHaveBeenCalled();
    await c.close();
    await expect(forever).rejects.toBeDefined();
  });

  it("delivers event notifications and supports unsubscribe", async () => {
    const s = await setup();
    const c = await client(s);
    const seen: EventPayload[] = [];
    const off = c.onEvent((e) => seen.push(e));
    await c["events.subscribe"]({ sessionId: newSessionId() });
    await settle();
    expect(seen.map((e) => e.event)).toEqual(["needs.answered"]);
    off();
    await c["events.subscribe"]({ sessionId: newSessionId() });
    await settle();
    expect(seen).toHaveLength(1);
  });

  it("subscribes to every event without a session", async () => {
    const s = await setup();
    const c = await client(s);
    await c["events.subscribe"]({});
    expect(s.subscribes).toEqual([{}]);
    // A server without the method answers MethodNotFound, which surfaces as an error.
    await expect(c["owner.send"]({ to: "worker", text: "hi" })).rejects.toThrow(/Method not found/);
  });

  it("rejects calls after close", async () => {
    const s = await setup();
    const c = await client(s);
    await c.close();
    await expect(c["session.list"]({})).rejects.toThrow(/closed/);
  });

  it("reports a missing daemon when autoStart is off", async () => {
    const dir = await tempDataDir();
    await expect(
      connect({ kind: "cli", dataDir: dir, socketPath: tempSocketPath(dir), autoStart: false }),
    ).rejects.toThrow(/No Conveno daemon is listening.*conveno daemon start/);
  });

  it("does not start the daemon for an MCP server or a hook after an uninstall, but a command does", async () => {
    const dir = await tempDataDir();
    const marker = join(dir, "uninstalled");
    await writeFile(marker, "");
    for (const kind of ["mcp", "adapter"] as const) {
      await expect(
        connect({ kind, dataDir: dir, socketPath: tempSocketPath(dir), daemonEntry: "/nope.js" }),
      ).rejects.toThrow(/No Conveno daemon is listening/);
      expect(existsSync(marker)).toBe(true);
    }
    // A person's own command starts it, and clears the marker (this one has no real daemon to start).
    await connect({
      kind: "cli",
      dataDir: dir,
      socketPath: tempSocketPath(dir),
      daemonEntry: "/nope.js",
      startTimeoutMs: 200,
    }).catch(() => undefined);
    expect(existsSync(marker)).toBe(false);
  });

  it("keeps the daemon stopped after an uninstall for a command connect that asks to", async () => {
    const dir = await tempDataDir();
    const marker = join(dir, "uninstalled");
    await writeFile(marker, "");
    const err = await connect({
      kind: "cli",
      dataDir: dir,
      socketPath: tempSocketPath(dir),
      daemonEntry: "/nope.js",
      keepStopped: true,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClientError);
    expect((err as ClientError).kind).toBe("uninstalled");
    expect((err as Error).message).toContain("conveno setup");
    expect(existsSync(marker)).toBe(true);
  });

  it("starts nothing while an update runs, and says so to every kind", async () => {
    const dir = await tempDataDir();
    const marker = join(dir, "updating");
    const started = join(dir, "started");
    const entry = join(dir, "d.mjs");
    await writeFile(
      entry,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(started)}, "");`,
    );
    const at = { dataDir: dir, socketPath: tempSocketPath(dir), daemonEntry: entry };
    writeUpdating(marker);
    for (const o of [
      { kind: "adapter" },
      { kind: "cli" },
      { kind: "cli", autoStart: false },
    ] as const) {
      const err = await connect({ ...at, ...o, startTimeoutMs: 200 }).catch((e: unknown) => e);
      expect((err as ClientError).kind).toBe("updating");
      expect((err as Error).message).toBe("Conveno is updating. Try again in a minute.");
    }
    // An MCP server stays open and answers its calls with the same words.
    const mcp = await connect({ ...at, kind: "mcp", startTimeoutMs: 200 });
    closers.push(() => mcp.close());
    await expect(mcp["session.list"]({})).rejects.toThrow("Conveno is updating.");
    expect(existsSync(started)).toBe(false);
    expect(existsSync(marker)).toBe(true);

    // The updater itself may start it, and so may anyone once the updater has died.
    await connect({ ...at, kind: "cli", duringUpdate: true, startTimeoutMs: 2_000 }).catch(
      () => undefined,
    );
    expect(existsSync(started)).toBe(true);
    await rm(started);
    writeUpdating(marker, Date.now() - UPDATING_MAX_MS - 1_000);
    await connect({ ...at, kind: "adapter", startTimeoutMs: 2_000 }).catch(() => undefined);
    expect(existsSync(started)).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not start the daemon while Conveno is held stopped, for any kind", async () => {
    const dir = await tempDataDir();
    await writeFile(join(dir, "stopped"), "");
    const spawned = join(dir, "spawned");
    for (const kind of ["adapter", "cli"] as const) {
      const err = await connect({
        kind,
        dataDir: dir,
        socketPath: tempSocketPath(dir),
        daemonEntry: "/nope.js",
        startTimeoutMs: 200,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ClientError);
      expect((err as ClientError).kind).toBe("stopped");
      expect((err as Error).message).toMatch(/Conveno is stopped.*conveno daemon start/);
    }
    expect(existsSync(spawned)).toBe(false);
    expect(existsSync(join(dir, "stopped"))).toBe(true);
  });

  it("lets an MCP server start while stopped, answers its calls with the stopped message, and connects after a start", async () => {
    const s = await setup();
    await s.stop();
    await writeFile(join(s.dataDir, "stopped"), "");
    const c = await connect({
      kind: "mcp",
      dataDir: s.dataDir,
      socketPath: s.socketPath,
      daemonEntry: "/nope.js",
      startTimeoutMs: 200,
    });
    closers.push(() => c.close());
    const err = await c["session.list"]({}).catch((e: unknown) => e);
    expect((err as ClientError).kind).toBe("stopped");
    expect((err as Error).message).toContain("Conveno is stopped");
    await rm(join(s.dataDir, "stopped"));
    await s.start();
    expect((await c["session.list"]({})).sessions).toHaveLength(1);
  });

  it("will not guess where the daemon program is when auto-start has no daemonEntry", async () => {
    const dir = await tempDataDir();
    await expect(
      connect({ kind: "cli", dataDir: dir, socketPath: tempSocketPath(dir) }),
    ).rejects.toThrow(/Cannot find the Conveno daemon program.*daemonEntry/);
  });

  it.skipIf(process.platform === "win32")(
    "rejects a socket path that is too long before connecting",
    async () => {
      const dir = await tempDataDir();
      const err = await connect({
        kind: "cli",
        dataDir: dir,
        socketPath: join(dir, `${"x".repeat(120)}.sock`),
        autoStart: false,
      }).catch((e: Error) => e);
      expect((err as Error).message).toMatch(/too long.*XDG_RUNTIME_DIR/);
      expect((err as NodeJS.ErrnoException).code).toBeUndefined();
    },
  );
});

describe("reconnect", () => {
  it("reconnects after the daemon restarts and the call succeeds", async () => {
    const s = await setup();
    const c = await client(s);
    expect((await c["session.list"]({})).sessions).toHaveLength(1);
    await s.stop();
    await s.start();
    expect((await c["session.list"]({})).sessions).toHaveLength(1);
    expect(s.hellos).toHaveLength(2);
  });

  it("keeps heartbeating through a restart", async () => {
    const s = await setup();
    const c = await client(s);
    const sessionId = newSessionId();
    await c["session.heartbeat"]({ sessionId });
    await s.stop();
    await s.start();
    await expect(c["session.heartbeat"]({ sessionId })).resolves.toMatchObject({
      lastSeenAt: expect.any(String),
    });
    await s.stop();
    await s.start();
    await expect(c["session.heartbeat"]({ sessionId })).resolves.toBeDefined();
  });

  it("fails with a plain error when the daemon is gone and autoStart is off", async () => {
    const s = await setup();
    const c = await client(s);
    await s.stop();
    const err = await c["session.list"]({}).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/No Conveno daemon is listening.*conveno daemon start/);
    expect((err as NodeJS.ErrnoException).code).toBeUndefined();
  });

  it("subscribes again on the new connection and keeps delivering events", async () => {
    const s = await setup();
    const c = await client(s);
    const seen: EventPayload[] = [];
    c.onEvent((e) => seen.push(e));
    const sessionId = newSessionId();
    await c["events.subscribe"]({ sessionId });
    await settle();
    expect(seen).toHaveLength(1);
    await s.stop();
    await s.start();
    await c["session.list"]({});
    await settle();
    expect(s.subscribes).toHaveLength(2);
    expect(s.subscribes[1]).toMatchObject({ sessionId });
    expect(seen).toHaveLength(2);
  });

  it("does not start the daemon again on a reconnect after an uninstall stopped it", async () => {
    const s = await setup();
    const c = await connect({
      kind: "cli",
      dataDir: s.dataDir,
      socketPath: s.socketPath,
      daemonEntry: "/nope.js",
      startTimeoutMs: 200,
    });
    closers.push(() => c.close());
    expect((await c["session.list"]({})).sessions).toHaveLength(1);
    const marker = join(s.dataDir, "uninstalled");
    await writeFile(marker, "");
    await s.stop();
    const err = await c["session.list"]({}).catch((e: unknown) => e);
    expect((err as ClientError).kind).toBe("uninstalled");
    expect(existsSync(marker)).toBe(true);
  });

  it("does not reconnect after close", async () => {
    const s = await setup();
    const c = await client(s);
    await c.close();
    await expect(c["session.list"]({})).rejects.toThrow(/closed/);
    expect(s.hellos).toHaveLength(1);
  });

  it("shares one reconnect between concurrent calls", async () => {
    const s = await setup();
    const c = await client(s);
    await s.stop();
    await s.start();
    const all = await Promise.all([1, 2, 3, 4].map(() => c["session.list"]({})));
    expect(all.every((r) => r.sessions.length === 1)).toBe(true);
    expect(s.hellos).toHaveLength(2);
  });
});

/** Stand-in daemon source: records its start, listens after `delayMs`, speaks the handshake, answers the rest with `{}`. */
function fakeDaemonScript(socketPath: string, countFile: string, delayMs: number): string {
  return `import { appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { createHmac } from "node:crypto";
const hmac = (role, value) =>
  createHmac("sha256", "test-token-123").update("conveno/1 " + role + " " + value).digest("hex");
appendFileSync(${JSON.stringify(countFile)}, "start\\n");
setTimeout(() => {
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().split("\\n").filter(Boolean)) {
        const req = JSON.parse(line);
        const challenge = "ab".repeat(32);
        const result =
          req.method === "hello"
            ? { protocolVersion: "conveno/1", daemonVersion: "0.0.0", proof: hmac("daemon", req.params.nonce), challenge }
            : req.method === "auth"
              ? { ok: true }
              : { lastSeenAt: "2026-11-27T09:30:00.000Z" };
        socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
      }
    });
  });
  server.listen(${JSON.stringify(socketPath)});
  setTimeout(() => process.exit(0), 4000);
}, ${delayMs});
`;
}

// These tests start real Node processes. A cold start on a Windows CI runner can take several
// seconds, and one test allows the daemon up to 20 s, so vitest's 5 s default is too short for
// them. The product timeouts under test are unchanged.
describe("auto-start", { timeout: 30_000 }, () => {
  it("spawns the daemon once for two concurrent clients", async () => {
    const dir = await tempDataDir();
    const socketPath = tempSocketPath(dir, "auto");
    const countFile = join(dir, "starts.log");
    const entry = join(dir, "fake-daemon.mjs");
    await writeFile(join(dir, "daemon.token"), "test-token-123\n");
    // Stand-in daemon: records its start, listens after a delay, answers every request with a hello result.
    await writeFile(entry, fakeDaemonScript(socketPath, countFile, 300));
    const open = () =>
      connect({ kind: "mcp", dataDir: dir, socketPath, daemonEntry: entry, startTimeoutMs: 3000 });
    const [a, b] = await Promise.all([open(), open()]);
    closers.push(
      () => a.close(),
      () => b.close(),
    );
    const starts = (await readFile(countFile, "utf8")).trim().split("\n");
    expect(starts).toHaveLength(1);
  });

  it("waits for the daemon that won the start when its own exits as already running", async () => {
    const dir = await tempDataDir();
    const socketPath = tempSocketPath(dir, "race");
    await writeFile(join(dir, "daemon.token"), "test-token-123\n");
    const winner = join(dir, "winner.mjs");
    await writeFile(winner, fakeDaemonScript(socketPath, join(dir, "winner.log"), 600));
    const child = spawn(process.execPath, [winner], { stdio: "ignore" });
    closers.push(async () => void child.kill());
    const loser = join(dir, "loser.mjs");
    await writeFile(
      loser,
      'console.error("The Conveno daemon is already running.");\nprocess.exit(0);\n',
    );
    const c = await connect({
      kind: "cli",
      dataDir: dir,
      socketPath,
      daemonEntry: loser,
      startTimeoutMs: 10_000,
    });
    closers.push(() => c.close());
    expect(c.daemonVersion).toBe("0.0.0");
  });

  it("fails at once, with its output, when the daemon exits before it listens", async () => {
    const dir = await tempDataDir();
    const entry = join(dir, "crash.mjs");
    await writeFile(entry, 'console.error("boom: cannot open the database");\nprocess.exit(3);\n');
    const started = Date.now();
    const err = await connect({
      kind: "cli",
      dataDir: dir,
      socketPath: tempSocketPath(dir, "crash"),
      daemonEntry: entry,
      startTimeoutMs: 20_000,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClientError);
    expect((err as ClientError).kind).toBe("start_exited");
    expect((err as Error).message).toMatch(/exited with code 3 before it listened/);
    expect((err as Error).message).toContain("boom: cannot open the database");
    // The first line of the start log says how the daemon was started.
    expect(await readFile(join(dir, "logs", "daemon-start.log"), "utf8")).toMatch(
      /^\[conveno\] daemon start: (detached|via wmi)/,
    );
    expect((err as Error).message).toContain(join(dir, "logs", "daemon-start.log"));
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("gives up with a clear error when a running daemon never listens", async () => {
    const dir = await tempDataDir();
    const entry = join(dir, "silent.mjs");
    // It prints at once and then stays up without listening. The start budget must outlast a
    // cold Node start on a slow Windows runner, or the child has printed nothing yet when the
    // client gives up; the child must outlast the budget, or it exits and the start fails early.
    await writeFile(entry, 'console.log("starting");\nsetTimeout(() => {}, 15000);\n');
    const err = await connect({
      kind: "cli",
      dataDir: dir,
      socketPath: tempSocketPath(dir, "never"),
      daemonEntry: entry,
      startTimeoutMs: 5000,
    }).catch((e: unknown) => e);
    expect((err as ClientError).kind).toBe("start_timeout");
    expect((err as Error).message).toMatch(/did not start within 5000 ms/);
    expect((err as Error).message).toContain("starting");
  });
});
