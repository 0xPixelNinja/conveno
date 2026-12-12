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
import { decodeAcpLaunchSpec } from "./acp-launch.js";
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
let background: { plan: unknown; cwd: string; logPath: string }[];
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
    which: (n) =>
      n === "claude" || n === "agy" || n === "claude-agent-acp" || n === "opencode"
        ? `/bin/${n}`
        : undefined,
    repoExists: () => false,
    killProcess: vi.fn(),
    prepareFiles: () => {
      mkdirSync(join(root, "launch"), { recursive: true });
      return {
        launchPath: (n) => join(root, "launch", `${n}.json`),
        logPath: (n) => join(root, `${n}.log`),
      };
    },
    launchTerminal: async (plan) => {
      opened.push(plan);
      for (const f of readdirSync(join(root, "launch"))) registerAs(f.replace(/\.json$/, ""));
    },
    launchBackground: async (plan, o) => {
      background.push({ plan, ...o });
      registerAs(o.logPath.replace(/^.*[\\/]/, "").replace(/\.log$/, ""));
      return { pid: 4321, exit: new Promise(() => undefined) };
    },
    ...over,
  };
}

const req = (over: Partial<SpawnRequest> = {}): SpawnRequest => ({
  cli: "claude",
  callerCwd: "/home/u/p",
  confineToHome: false,
  ...over,
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "conveno-spawn-"));
  sessions = [];
  sent = [];
  opened = [];
  background = [];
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
      req({ window: true, name: "api-helper", task: "fix it\nplease" }),
    );
    expect(res).toMatchObject({
      name: "api-helper",
      cli: "claude",
      window: true,
      task: "argument",
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]?.file).toBe("/bin/tmux");
    // The terminal's command line carries paths only; the task sits in the launch file.
    expect(opened[0]?.args.join(" ")).not.toContain("fix it");
    const launch = JSON.parse(readFileSync(join(root, "launch", "api-helper.json"), "utf8"));
    expect(launch).toMatchObject({
      file: "/bin/claude",
      args: ["fix it\nplease"],
      title: "api-helper",
    });
    const rec = readSpawnRecord(spawnRecordPath(join(root, "data"), "api-helper"));
    expect(rec).toMatchObject({ name: "api-helper", cli: "claude", cwd: "/home/u/p" });
    expect(rec?.acp).toBeUndefined();
  });

  it("starts a background helper by default: an ACP host with a log, the task in its launch file", async () => {
    const res = await spawnSession(deps(), req({ name: "bg", task: "go" }));
    expect(res).toMatchObject({ name: "bg", window: false, task: "prompt" });
    expect(res.logPath).toBe(join(root, "bg.log"));
    expect(background[0]?.plan).toMatchObject({
      file: "/node",
      args: ["/conveno.js", "acp-host", expect.stringMatching(/bg\.json$/)],
    });
    expect(opened).toHaveLength(0);
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "bg"))).toMatchObject({
      acp: true,
      pid: 4321,
    });
  });

  it("hands a codex helper the user's own codex through CODEX_PATH", async () => {
    registerAs = (name) => sessions.push(session(name, { cli: "codex" }));
    await spawnSession(
      deps({ which: (n) => (n === "codex-acp" || n === "codex" ? `/bin/${n}` : undefined) }),
      req({ cli: "codex", name: "cx", task: "go" }),
    );
    const text = readFileSync(join(root, "launch", "cx.json"), "utf8");
    expect(JSON.parse(text).env).toEqual({ CODEX_PATH: "/bin/codex" });
    expect(decodeAcpLaunchSpec(text).env).toEqual({ CODEX_PATH: "/bin/codex" });
    // A launch file never carries anything but plain NAME=value strings.
    const odd = decodeAcpLaunchSpec(
      JSON.stringify({ ...JSON.parse(text), env: { "A B": "x", N: 1, OK: "y" } }),
    );
    expect(odd.env).toEqual({ OK: "y" });
  });

  it("asks Grok to turn off its own always-approve for a helper's session", async () => {
    registerAs = (name) => sessions.push(session(name, { cli: "grok" }));
    await spawnSession(
      deps({ which: (n) => (n === "grok" ? "/bin/grok" : undefined) }),
      req({ cli: "grok", name: "gk", task: "go", access: "read" }),
    );
    const text = readFileSync(join(root, "launch", "gk.json"), "utf8");
    expect(decodeAcpLaunchSpec(text).sessionMeta).toEqual({ yoloMode: false });
    const odd = decodeAcpLaunchSpec(
      JSON.stringify({ ...JSON.parse(text), sessionMeta: { a: 1, b: [], yoloMode: false } }),
    );
    expect(odd.sessionMeta).toEqual({ yoloMode: false });
  });

  it("uses the usual naming when no name is given", async () => {
    const res = await spawnSession(deps(), req({ task: "go" }));
    expect(res.name).toBe("claude@p-1");
  });

  it("skips a name another session or a pending spawn already holds", async () => {
    sessions.push(session("claude@p-1"));
    writeSpawnRecord(spawnRecordPath(join(root, "data"), "claude@p-2"), {
      name: "claude@p-2",
      cli: "claude",
      startedAt: new Date().toISOString(),
    });
    const res = await spawnSession(deps(), req({ task: "go" }));
    expect(res.name).toBe("claude@p-3");
  });

  it("refuses a name that is taken or reserved", async () => {
    sessions.push(session("taken"));
    await expect(spawnSession(deps(), req({ task: "x", name: "taken" }))).rejects.toThrow(
      /already used/,
    );
    await expect(spawnSession(deps(), req({ task: "x", name: "conveno" }))).rejects.toThrow(
      /reserved/,
    );
  });

  it("records who asked", async () => {
    const parent = session("main");
    await spawnSession(deps(), req({ task: "go", name: "kid", requester: parent }));
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "kid"))?.spawnedBy).toBe(parent.id);
  });

  it("sends the task as a message when the CLI cannot take it on its command line", async () => {
    const parent = session("main");
    registerAs = (name) => sessions.push(session(name, { cli: "antigravity" }));
    const res = await spawnSession(
      deps({
        env: { DISPLAY: ":0" },
        which: (n) => (n === "agy" || n === "xterm" ? `/bin/${n}` : undefined),
      }),
      req({ window: true, cli: "antigravity", task: "do it", requester: parent, name: "ag" }),
    );
    expect(res.task).toBe("message");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: parent.id, kind: "text", to: "ag" });
    expect(JSON.stringify(sent[0])).toContain("do it");
    const launch = JSON.parse(readFileSync(join(root, "launch", "ag.json"), "utf8"));
    expect(launch.args).toEqual([]);
    // The window gets its own token from spawn-run: the launch file names the variable only.
    expect(launch.tokenEnv).toBe("ANTIGRAVITY_SERVER_CSRF_TOKEN");
    expect(Object.keys(launch)).not.toContain("env");
  });

  describe("guards", () => {
    const fails = (over: Partial<SpawnRequest>, d: Partial<SpawnDeps> = {}) =>
      spawnSession(deps(d), req(over));

    it("refuses a window where none can open, with a stable code", async () => {
      const err = await fails({ window: true }, { platform: "win32", env: {} }).catch((e) => e);
      expect(err).toBeInstanceOf(SpawnError);
      expect((err as SpawnError).code).toBe("no-window");
      expect((err as SpawnError).message).toMatch(/No window can open/);
      expect(opened).toHaveLength(0);
    });

    it("refuses unknown CLIs", async () => {
      await expect(fails({ cli: "bash", task: "x" })).rejects.toThrow(
        /not a CLI Conveno can start/,
      );
      await expect(fails({ cli: "__proto__", task: "x" })).rejects.toThrow(SpawnError);
    });

    it("refuses a CLI that is not installed", async () => {
      await expect(fails({ window: true, cli: "codex", task: "x" })).rejects.toThrow(
        /codex is not installed/,
      );
    });

    it("refuses a task that is too long", async () => {
      await expect(fails({ task: "x".repeat(16_001) })).rejects.toThrow(/limit is 16000/);
    });

    it("refuses a first task for a CLI with no prompt argument when nobody asked", async () => {
      await expect(fails({ window: true, cli: "antigravity", task: "x" })).rejects.toThrow(
        /nobody to send it from/,
      );
    });

    it("refuses a spawn chain that is too deep", async () => {
      const deep = session("deep", { spawnDepth: 3 });
      await expect(fails({ task: "x", requester: deep })).rejects.toThrow(/3 spawns deep/);
    });

    it("refuses when the concurrency limit is reached", async () => {
      for (const n of ["a", "b"]) {
        writeSpawnRecord(spawnRecordPath(join(root, "data"), n), {
          name: n,
          cli: "claude",
          pid: 10,
          startedAt: at,
        });
      }
      await expect(fails({ task: "x" }, { env: { CONVENO_SPAWN_MAX: "2" } })).rejects.toThrow(
        /2 spawned sessions are already running; the limit is 2/,
      );
    });

    it("does not count a spawn whose process has ended", async () => {
      writeSpawnRecord(spawnRecordPath(join(root, "data"), "old"), {
        name: "old",
        cli: "claude",
        pid: 10,
        startedAt: at,
      });
      const res = await fails(
        { task: "x" },
        { env: { CONVENO_SPAWN_MAX: "1" }, isAlive: () => false },
      );
      expect(res.window).toBe(false);
    });

    it("refuses a folder outside home when none was named", async () => {
      await expect(fails({ task: "x", callerCwd: "/etc" })).rejects.toThrow(/outside your home/);
    });

    it("starts outside home where a connected session, even an offline one, is open", async () => {
      sessions = [session("old", { cwd: "/srv/proj", status: "offline" } as Partial<Session>)];
      const res = await spawnSession(deps(), req({ task: "x", callerCwd: "/srv/proj/sub" }));
      expect(res.cwd).toBe("/srv/proj/sub");
      await expect(
        spawnSession(deps(), req({ task: "x", callerCwd: "/etc", confineToHome: true })),
      ).rejects.toThrow(/outside your home/);
    });

    it("has no way to run a program other than the table's", async () => {
      await spawnSession(deps(), req({ task: "rm -rf / ; echo $(id)", name: "inj" }));
      // The host command line carries a path only; the task sits in the launch file.
      expect(JSON.stringify(background[0]?.plan)).not.toContain("rm -rf");
      expect(background[0]?.plan).toMatchObject({ file: "/node" });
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
          req({ window: true, name: "slow", task: "x", timeoutMs: 30_000 }),
        ),
      ).rejects.toThrow(/did not register within 30 s.*waiting for you/);
      // The failed spawn leaves no record behind to count against the limit.
      expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "slow"))).toBeUndefined();
    });

    it("ends a terminal's process that never registers and tells the person to close the window", async () => {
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
          req({ window: true, name: "stray", task: "x", timeoutMs: 30_000 }),
        ),
      ).rejects.toThrow(/Close its window/);
      expect(kill).toHaveBeenCalledWith(555);
    });

    it("does not say it closed a window whose runner was already gone", async () => {
      registerAs = () => undefined;
      const kill = vi.fn();
      let t = 0;
      const err = await spawnSession(
        deps({
          env: { TMUX: "1" },
          which: (n) => (n === "claude" || n === "tmux" ? `/bin/${n}` : undefined),
          killProcess: kill,
          isAlive: (pid) => pid !== 555,
          now: () => (t += 20_000),
          launchTerminal: async () => {
            updateSpawnRecord(spawnRecordPath(join(root, "data"), "gone"), { pid: 555 });
          },
        }),
        req({ window: true, name: "gone", task: "x", timeoutMs: 30_000 }),
      ).catch((e: unknown) => e);
      expect(kill).not.toHaveBeenCalled();
      expect((err as Error).message).not.toMatch(/ended it/);
    });

    it("stops a background helper that never registers and points at its log", async () => {
      registerAs = () => undefined;
      const kill = vi.fn();
      let t = 0;
      const err = await spawnSession(
        deps({ killProcess: kill, now: () => (t += 20_000) }),
        req({ name: "mute", task: "x", timeoutMs: 30_000 }),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SpawnError);
      expect((err as SpawnError).fix).toContain("mute.log");
      expect(kill).toHaveBeenCalledWith(4321);
    });

    it("names the reason a CLI wrote to its output before it exited, and says to sign in", async () => {
      registerAs = () => undefined;
      const err = await spawnSession(
        deps({
          launchBackground: async (_plan, opts) => {
            writeFileSync(
              opts.logPath,
              "[conveno acp-host] stopped: it failed: Authentication required\n",
            );
            return { pid: 7, exit: Promise.resolve(1) };
          },
        }),
        req({ name: "noauth", task: "x" }),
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
          launchBackground: async (_plan, opts) => {
            appendFileSync(opts.logPath, "Not inside a trusted directory\n");
            return { pid: 7, exit: Promise.resolve(1) };
          },
        }),
        req({ name: "again", task: "x" }),
      ).catch((e: unknown) => e);
      expect((err as Error).message).toContain("Its last output: Not inside a trusted directory");
      expect((err as Error).message).not.toContain("Authentication");
      expect((err as SpawnError).fix).not.toMatch(/Sign in/);
    });

    it("reports a background helper that exits first", async () => {
      registerAs = () => undefined;
      const err = await spawnSession(
        deps({ launchBackground: async () => ({ pid: 7, exit: Promise.resolve(2) }) }),
        req({ name: "quit", task: "x" }),
      ).catch((e: unknown) => e);
      expect((err as Error).message).toMatch(/exited \(code 2\) before it registered/);
    });
  });

  it("writes nothing for a request that fails before it starts", async () => {
    await expect(spawnSession(deps(), req({ cli: "bash" }))).rejects.toThrow();
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "bash"))).toBeUndefined();
  });
});

describe("spawnSession in the background", () => {
  const withAcp = (n: string) =>
    n === "claude" || n === "claude-agent-acp" || n === "opencode" ? `/bin/${n}` : undefined;
  const noAdapter = (n: string) => (n === "claude" ? `/bin/${n}` : undefined);

  it("starts conveno acp-host with a launch file naming the ACP server, the task and the MCP command", async () => {
    let launch: Record<string, unknown> | undefined;
    const res = await spawnSession(
      deps({
        which: withAcp,
        launchBackground: async (plan, o) => {
          background.push({ plan, ...o });
          const path = plan.args[2] as string;
          launch = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          registerAs("w1");
          return { pid: 99, exit: new Promise(() => undefined) };
        },
      }),
      req({ name: "w1", task: "do it" }),
    );
    expect(res).toMatchObject({ name: "w1", window: false, task: "prompt" });
    expect(background[0]?.plan).toMatchObject({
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
      mcp: { command: "/node", args: ["/conveno.js", "mcp", "--cli", "claude"] },
    });
    const rec = readSpawnRecord(spawnRecordPath(join(root, "data"), "w1"));
    expect(rec).toMatchObject({ acp: true, pid: 99 });
  });

  it("needs no task: an ACP helper waits for messages", async () => {
    registerAs = (name) => sessions.push(session(name, { cli: "opencode" }));
    const res = await spawnSession(
      deps({ which: withAcp }),
      req({ cli: "opencode", name: "idle" }),
    );
    expect(res).toMatchObject({ task: "none" });
  });

  it("explains a missing ACP server when ACP is required", async () => {
    const err = await spawnSession(deps({ which: noAdapter }), req({ name: "m" })).catch(
      (e: unknown) => e,
    );
    expect((err as SpawnError).message).toMatch(/claude-agent-acp/);
    expect((err as SpawnError).fix).toMatch(/npm i -g @agentclientprotocol\/claude-agent-acp/);
    expect((err as SpawnError).code).toBe("adapter-missing");
  });

  it("runs the pinned adapter with npx when the user allowed it, and records it", async () => {
    let plan: { file: string; args: string[] } | undefined;
    const progress: string[] = [];
    const res = await spawnSession(
      deps({
        which: (n) => (n === "claude" || n === "npx" ? `/bin/${n}` : undefined),
        acpNpxConsent: () => true,
        launchBackground: async (p, o) => {
          background.push({ plan: p, ...o });
          plan = JSON.parse(readFileSync(p.args[2] as string, "utf8"));
          registerAs("n1");
          return { pid: 5, exit: new Promise(() => undefined) };
        },
      }),
      req({ name: "n1", onProgress: (l) => progress.push(l) }),
    );
    expect(progress.join("\n")).toMatch(/Starting the claude add-on with npx/);
    // Plain words: no protocol name, no process id, no "adapter".
    expect(progress.join("\n")).toContain(
      "Started claude in the background. Waiting for it to connect.",
    );
    expect(progress.join("\n")).not.toMatch(/ACP|pid|adapter/i);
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
        launchBackground: async (plan, o) => {
          background.push({ plan, ...o });
          spec = JSON.parse(readFileSync(plan.args[2] as string, "utf8"));
          registerAs("t1");
          return { pid: 6, exit: new Promise(() => undefined) };
        },
      }),
      req({ name: "t1" }),
    );
    expect(spec?.setupTimeoutMs).toBeUndefined();
  });

  it("records an adapter found on PATH", async () => {
    const res = await spawnSession(
      deps({ which: withAcp, acpNpxConsent: () => true }),
      req({ name: "p1" }),
    );
    expect(res.adapter).toBe("path:claude-agent-acp");
    expect(readSpawnRecord(spawnRecordPath(join(root, "data"), "p1"))?.adapter).toBe(
      "path:claude-agent-acp",
    );
  });

  it("says npx is missing when it was allowed and is not on PATH", async () => {
    const err = await spawnSession(
      deps({ which: noAdapter, acpNpxConsent: () => true }),
      req({ name: "x1" }),
    ).catch((e: unknown) => e);
    expect((err as SpawnError).message).toMatch(/npx was not found/);
  });

  it("points at conveno setup and the manual commands when nothing may run", async () => {
    const err = await spawnSession(deps({ which: noAdapter }), req({ name: "x2" })).catch(
      (e: unknown) => e,
    );
    expect((err as SpawnError).fix).toMatch(/conveno setup/);
    expect((err as SpawnError).fix).toMatch(/npx -y @agentclientprotocol\/claude-agent-acp@/);
  });

  it("puts the access preset and its mode in the launch file", async () => {
    const launched = async (
      name: string,
      over: Partial<SpawnRequest>,
      d: Partial<SpawnDeps> = {},
    ) => {
      let spec: Record<string, unknown> | undefined;
      await spawnSession(
        deps({
          ...d,
          launchBackground: async (plan, o) => {
            spec = JSON.parse(readFileSync(plan.args[2] as string, "utf8"));
            registerAs(name);
            return { pid: 1, exit: new Promise(() => undefined), ...o } as never;
          },
        }),
        req({ name, ...over }),
      );
      return spec;
    };
    // No flag, no setting: the full preset.
    expect(await launched("ac1", {})).toMatchObject({ access: "full", mode: "bypassPermissions" });
    expect(await launched("ac2", { access: "read" })).toMatchObject({
      access: "read",
      mode: "plan",
    });
    expect(await launched("ac3", { access: "full" })).toMatchObject({
      access: "full",
      mode: "bypassPermissions",
    });
    // The settings supply the default; the request wins over them.
    expect(await launched("ac4", {}, { workerAccess: () => "read" })).toMatchObject({
      access: "read",
    });
    expect(await launched("ac5", { access: "full" }, { workerAccess: () => "read" })).toMatchObject(
      { access: "full" },
    );
  });

  it("makes an OpenCode helper with edit access ask before shell commands", async () => {
    registerAs = (name) => sessions.push(session(name, { cli: "opencode" }));
    const envOf = async (name: string, access: SpawnRequest["access"]) => {
      let spec: Record<string, unknown> | undefined;
      await spawnSession(
        deps({
          which: withAcp,
          launchBackground: async (plan, o) => {
            spec = JSON.parse(readFileSync(plan.args[2] as string, "utf8"));
            registerAs(name);
            return { pid: 1, exit: new Promise(() => undefined), ...o } as never;
          },
        }),
        req({ name, cli: "opencode", access }),
      );
      return spec?.env as Record<string, string> | undefined;
    };
    const edit = await envOf("oc-edit", "edit");
    expect(JSON.parse(edit?.OPENCODE_CONFIG_CONTENT ?? "null")).toEqual({
      permissions: [{ action: "shell", resource: "*", effect: "ask" }],
    });
    expect((await envOf("oc-full", "full"))?.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect((await envOf("oc-read", "read"))?.OPENCODE_CONFIG_CONTENT).toBeUndefined();
  });

  it("resolves model and effort: request, then settings default, then nothing", async () => {
    const launched = async (
      name: string,
      over: Partial<SpawnRequest>,
      d: Partial<SpawnDeps> = {},
    ) => {
      let spec: Record<string, unknown> | undefined;
      await spawnSession(
        deps({
          ...d,
          launchBackground: async (plan, o) => {
            spec = JSON.parse(readFileSync(plan.args[2] as string, "utf8"));
            registerAs(name);
            return { pid: 1, exit: new Promise(() => undefined), ...o } as never;
          },
        }),
        req({ name, ...over }),
      );
      return spec;
    };
    const none = await launched("m1", {});
    expect(none).not.toHaveProperty("model");
    expect(none).not.toHaveProperty("effort");
    expect(none?.modelMenuPath).toMatch(/worker-models\.json$/);
    const defaults = { workerModels: () => ({ claude: { model: "sonnet", effort: "low" } }) };
    expect(await launched("m2", {}, defaults)).toMatchObject({ model: "sonnet", effort: "low" });
    // Per field: the request wins for the field it sets, the default fills the other.
    expect(await launched("m3", { model: " opus " }, defaults)).toMatchObject({
      model: "opus",
      effort: "low",
    });
    expect(await launched("m4", { model: "opus", effort: "high" }, defaults)).toMatchObject({
      model: "opus",
      effort: "high",
    });
    // A default for another CLI does not apply.
    const other = { workerModels: () => ({ codex: { model: "gpt" } }) };
    expect(await launched("m5", {}, other)).not.toHaveProperty("model");
  });

  it("gives a window the CLI's launch flags and refuses a value that looks like a flag", async () => {
    const d = deps({
      env: { TMUX: "1" },
      which: (n) => (n === "claude" || n === "tmux" ? `/bin/${n}` : undefined),
    });
    await spawnSession(d, req({ name: "w1", window: true, model: "opus", effort: "high" }));
    const args = (
      JSON.parse(readFileSync(join(root, "launch", "w1.json"), "utf8")) as { args: string[] }
    ).args;
    expect(args).toEqual(["--model", "opus", "--effort", "high"]);
    const err = await spawnSession(
      d,
      req({ name: "w2", window: true, model: "--dangerous" }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpawnError);
  });
});
