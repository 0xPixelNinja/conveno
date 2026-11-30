import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newDeviceId, newSessionId, type Session } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpawnError } from "./command.js";
import {
  readSpawnRecord,
  spawnRecordPath,
  updateSpawnRecord,
  writeSpawnRecord,
} from "./registry.js";
import { type SpawnDeps, type SpawnRequest, spawnSession } from "./session.js";
import type { TerminalPlan } from "./terminal.js";

const at = "2026-11-27T14:00:00.000Z";
const session = (name: string, over: Partial<Session> = {}): Session => ({
  id: newSessionId(),
  name,
  cli: "claude",
  deviceId: newDeviceId(),
  cwd: "/home/u/p",
  status: "idle",
  isOrchestrator: false,
  spawned: false,
  deliveryTier: "inbox",
  spawnDepth: 0,
  startedAt: at,
  lastSeenAt: at,
  ...over,
});

let root: string;
let sessions: Session[];
let sent: unknown[];
let opened: TerminalPlan[];
let headless: { plan: unknown; cwd: string; logPath: string }[];
/** Names the fake CLI registers under when it is started, in order of appearance. */
let registerAs: (name: string) => void;

function deps(over: Partial<SpawnDeps> = {}): SpawnDeps {
  return {
    platform: "linux",
    env: {},
    // Guards see POSIX-style paths on every host; the data and launch folders are real.
    home: "/home/u",
    dataDir: join(root, "data"),
    client: {
      "session.list": async () => ({ sessions }),
      "message.send": async (p: unknown) => {
        sent.push(p);
        return {} as never;
      },
    } as unknown as SpawnDeps["client"],
    runner: ["/node", "/conveno.js"],
    now: () => Date.now(),
    sleep: async () => undefined,
    isAlive: () => true,
    isDir: () => true,
    which: (n) => (n === "claude" || n === "agy" ? `/bin/${n}` : undefined),
    repoExists: () => false,
    killProcess: vi.fn(),
    prepareFiles: () => {
      mkdirSync(join(root, "launch"), { recursive: true });
      return {
        launchPath: (n) => join(root, "launch", `${n}.json`),
        logPath: (n) => join(root, `${n}.log`),
        turnsPath: (n) => join(root, `${n}.turns.jsonl`),
      };
    },
    launchTerminal: async (plan) => {
      opened.push(plan);
      for (const f of readdirSync(join(root, "launch"))) registerAs(f.replace(/\.json$/, ""));
    },
    launchHeadless: async (plan, o) => {
      headless.push({ plan, ...o });
      registerAs(o.logPath.replace(/^.*[\\/]/, "").replace(/\.log$/, ""));
      return { pid: 4321, exit: new Promise(() => undefined) };
    },
    ...over,
  };
}

const req = (over: Partial<SpawnRequest> = {}): SpawnRequest => ({
  cli: "claude",
  callerCwd: "/home/u/p",
  headless: false,
  confineToHome: false,
  ...over,
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "conveno-spawn-"));
  sessions = [];
  sent = [];
  opened = [];
  headless = [];
  registerAs = (name) => sessions.push(session(name));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("spawnSession", () => {
  it("opens a terminal, writes a launch file with the task, and returns the registered name", async () => {
    const res = await spawnSession(
      deps({
        env: { TMUX: "1" },
        which: (n) => (n === "claude" ? "/bin/claude" : n === "tmux" ? "/bin/tmux" : undefined),
      }),
      req({ name: "api-worker", task: "fix it\nplease" }),
    );
    expect(res).toMatchObject({
      name: "api-worker",
      cli: "claude",
      mode: "visible",
      task: "argument",
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]?.file).toBe("/bin/tmux");
    // The terminal's command line carries paths only; the task sits in the launch file.
    expect(opened[0]?.args.join(" ")).not.toContain("fix it");
    const launch = JSON.parse(readFileSync(join(root, "launch", "api-worker.json"), "utf8"));
    expect(launch).toMatchObject({
      file: "/bin/claude",
      args: ["fix it\nplease"],
      title: "api-worker",
    });
    const rec = readSpawnRecord(spawnRecordPath(join(root, "data"), "api-worker"));
    expect(rec).toMatchObject({ name: "api-worker", cli: "claude", headless: false });
  });

  it("starts a headless session with the one-shot arguments and a log", async () => {
    const res = await spawnSession(deps(), req({ headless: true, name: "bg", task: "go" }));
    expect(res).toMatchObject({ name: "bg", mode: "headless", task: "argument" });
    expect(res.logPath).toBe(join(root, "bg.log"));
    expect(headless[0]?.plan).toEqual({ file: "/bin/claude", args: ["-p", "go"] });
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "bg"))?.pid).toBe(4321);
  });

  it("uses the usual naming when no name is given", async () => {
    const res = await spawnSession(deps(), req({ headless: true, task: "go" }));
    expect(res.name).toBe("claude@p-1");
  });

  it("skips a name another session or a pending spawn already holds", async () => {
    sessions.push(session("claude@p-1"));
    writeSpawnRecord(spawnRecordPath(join(root, "data"), "claude@p-2"), {
      name: "claude@p-2",
      cli: "claude",
      startedAt: new Date().toISOString(),
      headless: true,
    });
    const res = await spawnSession(deps(), req({ headless: true, task: "go" }));
    expect(res.name).toBe("claude@p-3");
  });

  it("refuses a name that is taken or reserved", async () => {
    sessions.push(session("taken"));
    await expect(
      spawnSession(deps(), req({ headless: true, task: "x", name: "taken" })),
    ).rejects.toThrow(/already used/);
    await expect(
      spawnSession(deps(), req({ headless: true, task: "x", name: "orchestrator" })),
    ).rejects.toThrow(/reserved/);
  });

  it("records who asked", async () => {
    const parent = session("boss");
    await spawnSession(deps(), req({ headless: true, task: "go", name: "kid", requester: parent }));
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "kid"))?.spawnedBy).toBe(parent.id);
  });

  it("sends the task as a message when the CLI cannot take it on its command line", async () => {
    const parent = session("boss");
    registerAs = (name) => sessions.push(session(name, { cli: "antigravity" }));
    const res = await spawnSession(
      deps({
        env: { DISPLAY: ":0" },
        which: (n) => (n === "agy" || n === "xterm" ? `/bin/${n}` : undefined),
      }),
      req({ cli: "antigravity", task: "do it", requester: parent, name: "ag" }),
    );
    expect(res.task).toBe("message");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: parent.id, kind: "text", to: "ag" });
    expect(JSON.stringify(sent[0])).toContain("do it");
    const launch = JSON.parse(readFileSync(join(root, "launch", "ag.json"), "utf8"));
    expect(launch.args).toEqual([]);
  });

  describe("guards", () => {
    const fails = (over: Partial<SpawnRequest>, d: Partial<SpawnDeps> = {}) =>
      spawnSession(deps(d), req(over));

    it("refuses unknown CLIs", async () => {
      await expect(fails({ cli: "bash", task: "x" })).rejects.toThrow(
        /not a CLI Conveno can start/,
      );
      await expect(fails({ cli: "__proto__", task: "x" })).rejects.toThrow(SpawnError);
    });

    it("refuses a CLI that is not installed", async () => {
      await expect(fails({ cli: "codex", task: "x" })).rejects.toThrow(/codex is not installed/);
    });

    it("refuses a headless run with no task, and a task that is too long", async () => {
      await expect(fails({ headless: true })).rejects.toThrow(/needs a task/);
      await expect(fails({ task: "x".repeat(16_001) })).rejects.toThrow(/limit is 16000/);
    });

    it("refuses a first task for a CLI with no prompt argument when nobody asked", async () => {
      await expect(fails({ cli: "antigravity", task: "x" })).rejects.toThrow(
        /nobody to send it from/,
      );
    });

    it("refuses a spawn chain that is too deep", async () => {
      const deep = session("deep", { spawnDepth: 3 });
      await expect(fails({ headless: true, task: "x", requester: deep })).rejects.toThrow(
        /3 spawns deep/,
      );
    });

    it("refuses when the concurrency limit is reached", async () => {
      for (const n of ["a", "b"]) {
        writeSpawnRecord(spawnRecordPath(join(root, "data"), n), {
          name: n,
          cli: "claude",
          pid: 10,
          startedAt: at,
          headless: true,
        });
      }
      await expect(
        fails({ headless: true, task: "x" }, { env: { CONVENO_SPAWN_MAX: "2" } }),
      ).rejects.toThrow(/2 spawned sessions are already running; the limit is 2/);
    });

    it("does not count a spawn whose process has ended", async () => {
      writeSpawnRecord(spawnRecordPath(join(root, "data"), "old"), {
        name: "old",
        cli: "claude",
        pid: 10,
        startedAt: at,
        headless: true,
      });
      const res = await fails(
        { headless: true, task: "x" },
        { env: { CONVENO_SPAWN_MAX: "1" }, isAlive: () => false },
      );
      expect(res.mode).toBe("headless");
    });

    it("refuses a folder outside home when none was named", async () => {
      await expect(fails({ headless: true, task: "x", callerCwd: "/etc" })).rejects.toThrow(
        /outside your home/,
      );
    });

    it("has no way to run a program other than the table's", async () => {
      await spawnSession(
        deps(),
        req({ headless: true, task: "rm -rf / ; echo $(id)", name: "inj" }),
      );
      expect(headless[0]?.plan).toEqual({
        file: "/bin/claude",
        args: ["-p", "rm -rf / ; echo $(id)"],
      });
    });
  });

  describe("when the session does not register", () => {
    it("explains a terminal that is still waiting on the user", async () => {
      registerAs = () => undefined;
      let t = 0;
      await expect(
        spawnSession(
          deps({
            env: { TMUX: "1" },
            which: (n) => (n === "claude" || n === "tmux" ? `/bin/${n}` : undefined),
            now: () => (t += 20_000),
          }),
          req({ name: "slow", task: "x", timeoutMs: 30_000 }),
        ),
      ).rejects.toThrow(/did not register within 30 s.*waiting for you/);
      // The failed spawn leaves no record behind to count against the limit.
      expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "slow"))).toBeUndefined();
    });

    it("ends the process a terminal started when it never registers", async () => {
      registerAs = () => undefined;
      const kill = vi.fn();
      let t = 0;
      await expect(
        spawnSession(
          deps({
            env: { TMUX: "1" },
            which: (n) => (n === "claude" || n === "tmux" ? `/bin/${n}` : undefined),
            killProcess: kill,
            now: () => (t += 20_000),
            // The runner in the new window stamps its pid into the spawn record.
            launchTerminal: async () => {
              updateSpawnRecord(spawnRecordPath(join(root, "data"), "stray"), { pid: 555 });
            },
          }),
          req({ name: "stray", task: "x", timeoutMs: 30_000 }),
        ),
      ).rejects.toThrow(/Conveno closed it/);
      expect(kill).toHaveBeenCalledWith(555);
    });

    it("stops a headless CLI that never registers and points at its log", async () => {
      registerAs = () => undefined;
      const kill = vi.fn();
      let t = 0;
      const err = await spawnSession(
        deps({ killProcess: kill, now: () => (t += 20_000) }),
        req({ headless: true, name: "mute", task: "x", timeoutMs: 30_000 }),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SpawnError);
      expect((err as SpawnError).fix).toContain("mute.log");
      expect(kill).toHaveBeenCalledWith(4321);
    });

    it("names the reason a CLI wrote to its output before it exited, and says to sign in", async () => {
      registerAs = () => undefined;
      const err = await spawnSession(
        deps({
          launchHeadless: async (_plan, opts) => {
            writeFileSync(
              opts.logPath,
              "[conveno acp-host] stopped: it failed: Authentication required\n",
            );
            return { pid: 7, exit: Promise.resolve(1) };
          },
        }),
        req({ headless: true, name: "noauth", task: "x" }),
      ).catch((e: unknown) => e);
      expect((err as Error).message).toContain("It failed: Authentication required.");
      expect((err as SpawnError).fix).toMatch(/Sign in to .* then spawn again/);
      expect((err as SpawnError).fix).toContain("noauth.log");
    });

    it("reports only this run's output when the log of an earlier run with the same name is there", async () => {
      registerAs = () => undefined;
      writeFileSync(join(root, "again.log"), "stopped: it failed: Authentication required\n");
      const err = await spawnSession(
        deps({
          launchHeadless: async (_plan, opts) => {
            appendFileSync(opts.logPath, "Not inside a trusted directory\n");
            return { pid: 7, exit: Promise.resolve(1) };
          },
        }),
        req({ headless: true, name: "again", task: "x" }),
      ).catch((e: unknown) => e);
      expect((err as Error).message).toContain("Its last output: Not inside a trusted directory");
      expect((err as Error).message).not.toContain("Authentication");
      expect((err as SpawnError).fix).not.toMatch(/Sign in/);
    });

    it("reports a headless CLI that exits first", async () => {
      registerAs = () => undefined;
      const err = await spawnSession(
        deps({ launchHeadless: async () => ({ pid: 7, exit: Promise.resolve(2) }) }),
        req({ headless: true, name: "quit", task: "x" }),
      ).catch((e: unknown) => e);
      expect((err as Error).message).toMatch(/exited \(code 2\) before it registered/);
    });
  });

  it("writes nothing for a request that fails before it starts", async () => {
    await expect(spawnSession(deps(), req({ cli: "bash" }))).rejects.toThrow();
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "bash"))).toBeUndefined();
  });
});

describe("spawnSession over ACP", () => {
  const withAcp = (n: string) =>
    n === "claude" || n === "claude-agent-acp" || n === "opencode" ? `/bin/${n}` : undefined;

  it("starts conveno acp-host with a launch file naming the ACP server, the task and the MCP command", async () => {
    let launch: Record<string, unknown> | undefined;
    const res = await spawnSession(
      deps({
        which: withAcp,
        launchHeadless: async (plan, o) => {
          headless.push({ plan, ...o });
          const path = plan.args[2] as string;
          launch = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          registerAs("w1");
          return { pid: 99, exit: new Promise(() => undefined) };
        },
      }),
      req({ name: "w1", acp: "require", task: "do it", allow: ["read", "execute:npm test*"] }),
    );
    expect(res).toMatchObject({ name: "w1", mode: "acp", task: "prompt" });
    expect(headless[0]?.plan).toMatchObject({
      file: "/node",
      args: ["/conveno.js", "acp-host", expect.stringMatching(/w1\.json$/)],
    });
    expect(launch).toMatchObject({
      file: "/bin/claude-agent-acp",
      args: [],
      cli: "claude",
      name: "w1",
      task: "do it",
      from: "the user",
      allow: ["read", "execute:npm test*"],
      mcp: { command: "/node", args: ["/conveno.js", "mcp", "--cli", "claude"] },
    });
    const rec = readSpawnRecord(spawnRecordPath(join(root, "data"), "w1"));
    expect(rec).toMatchObject({ acp: true, pid: 99, headless: true });
  });

  it("needs no task: an ACP worker waits for messages", async () => {
    registerAs = (name) => sessions.push(session(name, { cli: "opencode" }));
    const res = await spawnSession(
      deps({ which: withAcp }),
      req({ cli: "opencode", name: "idle", acp: "require" }),
    );
    expect(res).toMatchObject({ mode: "acp", task: "none" });
  });

  it("prefers ACP for --headless and falls back to the one-shot mode when the server is missing", async () => {
    const a = await spawnSession(
      deps({ which: withAcp }),
      req({ name: "h1", headless: true, acp: "prefer", task: "x" }),
    );
    expect(a.mode).toBe("acp");
    const b = await spawnSession(
      deps(),
      req({ name: "h2", headless: true, acp: "prefer", task: "x" }),
    );
    expect(b.mode).toBe("headless");
    expect(headless[1]?.plan).toEqual({ file: "/bin/claude", args: ["-p", "x"] });
  });

  it("explains a missing ACP server when ACP is required", async () => {
    const err = await spawnSession(deps(), req({ name: "m", acp: "require" })).catch(
      (e: unknown) => e,
    );
    expect((err as SpawnError).message).toMatch(/claude-agent-acp/);
    expect((err as SpawnError).fix).toMatch(/npm i -g @agentclientprotocol\/claude-agent-acp/);
  });

  it("runs the pinned adapter with npx when the user allowed it, and records it", async () => {
    let plan: { file: string; args: string[] } | undefined;
    const progress: string[] = [];
    const res = await spawnSession(
      deps({
        which: (n) => (n === "claude" || n === "npx" ? `/bin/${n}` : undefined),
        acpNpxConsent: () => true,
        launchHeadless: async (p, o) => {
          headless.push({ plan: p, ...o });
          plan = JSON.parse(readFileSync(p.args[2] as string, "utf8"));
          registerAs("n1");
          return { pid: 5, exit: new Promise(() => undefined) };
        },
      }),
      req({ name: "n1", acp: "require", onProgress: (l) => progress.push(l) }),
    );
    expect(progress.join("\n")).toMatch(/Fetching the claude adapter with npx/);
    expect(plan).toMatchObject({
      setupTimeoutMs: 300_000,
      file: "/bin/npx",
      args: ["-y", expect.stringMatching(/^@agentclientprotocol\/claude-agent-acp@\d+\.\d+\.\d+$/)],
    });
    expect(res.adapter).toMatch(/^npx:@agentclientprotocol\/claude-agent-acp@/);
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "n1"))?.adapter).toBe(res.adapter);
  });

  it("gives a cold npx start a longer setup window than a local adapter", async () => {
    let spec: Record<string, unknown> | undefined;
    await spawnSession(
      deps({
        which: withAcp,
        launchHeadless: async (plan, o) => {
          headless.push({ plan, ...o });
          spec = JSON.parse(readFileSync(plan.args[2] as string, "utf8"));
          registerAs("t1");
          return { pid: 6, exit: new Promise(() => undefined) };
        },
      }),
      req({ name: "t1", acp: "require" }),
    );
    expect(spec?.setupTimeoutMs).toBeUndefined();
  });

  it("records an adapter found on PATH", async () => {
    const res = await spawnSession(
      deps({ which: withAcp, acpNpxConsent: () => true }),
      req({ name: "p1", acp: "require" }),
    );
    expect(res.adapter).toBe("path:claude-agent-acp");
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "p1"))?.adapter).toBe(
      "path:claude-agent-acp",
    );
  });

  it("says npx is missing when it was allowed and is not on PATH", async () => {
    const err = await spawnSession(
      deps({ acpNpxConsent: () => true }),
      req({ name: "x1", acp: "require" }),
    ).catch((e: unknown) => e);
    expect((err as SpawnError).message).toMatch(/npx was not found/);
  });

  it("points at conveno init and the manual commands when nothing may run", async () => {
    const err = await spawnSession(deps(), req({ name: "x2", acp: "require" })).catch(
      (e: unknown) => e,
    );
    expect((err as SpawnError).fix).toMatch(/conveno init/);
    expect((err as SpawnError).fix).toMatch(/npx -y @agentclientprotocol\/claude-agent-acp@/);
  });

  it("refuses --allow without ACP, and bad patterns", async () => {
    await expect(spawnSession(deps(), req({ name: "a", allow: ["read"] }))).rejects.toThrow(
      /only applies to a session driven over ACP/,
    );
    await expect(
      spawnSession(deps({ which: withAcp }), req({ name: "b", acp: "require", allow: ["root"] })),
    ).rejects.toThrow(/not a tool kind/);
  });

  it("lets an agent allow only read, search and think", async () => {
    const requester = session("boss");
    sessions.push(requester);
    await expect(
      spawnSession(
        deps({ which: withAcp }),
        req({ name: "c", acp: "require", allow: ["execute"], requester }),
      ),
    ).rejects.toThrow(/needs the user/);
    const ok = await spawnSession(
      deps({ which: withAcp }),
      req({ name: "d", acp: "require", allow: ["read,search"], requester, task: "t" }),
    );
    expect(ok.mode).toBe("acp");
  });
});
