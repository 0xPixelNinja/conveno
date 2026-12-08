import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import claudeAdapter from "@conveno/adapter-claude";
import codexWithApproval from "@conveno/adapter-codex";
import grokAdapter from "@conveno/adapter-grok";
import { connect } from "@conveno/client";
import { dataPaths } from "@conveno/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { usesCommand } from "./apply.js";
import { levenshtein } from "./fmt.js";
import { main } from "./main.js";
import {
  ancestryOf,
  type FakeProcs,
  fakeAdapter,
  seed,
  startTestDaemon,
  type TestCtx,
  testCtx,
} from "./test-utils.js";

beforeAll(() => {
  process.env.TZ = "UTC";
});

const ctxs: TestCtx[] = [];
const make = async (over: Parameters<typeof testCtx>[0] = {}) => {
  const c = await testCtx({ exec: async () => ({ code: 1, stdout: "2.1.4\n" }), ...over });
  ctxs.push(c);
  return c;
};
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const claudeJson = (c: TestCtx) => join(c.home, ".claude.json");
const claudeSettings = (c: TestCtx) => join(c.home, ".claude", "settings.json");
const detect =
  (version = "2.1.4") =>
  async (cmd: string, args: string[]) =>
    cmd === "claude" && args[0] === "--version"
      ? { code: 0, stdout: `${version}\n` }
      : { code: 1, stdout: "" };

describe("uninstall keeps what changed since init", () => {
  it("restores byte for byte while the file is untouched", async () => {
    const c = await make({ exec: detect() });
    const original = '{\r\n\t"a": 1,\r\n  "a": 2\r\n}';
    await seed(claudeJson(c), original);
    await main(["init", "--yes"], c);
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    expect(await readFile(claudeJson(c), "utf8")).toBe(original);
    expect(c.outText()).toContain("Restored 2 files");
  });

  it("removes only Conveno's keys from a file the user or Claude Code edited later", async () => {
    const c = await make({ exec: detect() });
    await seed(claudeJson(c), '{\n  "theme": "dark"\n}\n');
    await main(["init", "--yes"], c);
    const edited = JSON.parse(await readFile(claudeJson(c), "utf8"));
    edited.newSetting = { later: true };
    await writeFile(claudeJson(c), `${JSON.stringify(edited, null, 2)}\n`);

    c.stdout.length = 0;
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    const after = JSON.parse(await readFile(claudeJson(c), "utf8"));
    expect(after.theme).toBe("dark");
    expect(after.newSetting).toEqual({ later: true });
    // Ours was the only server and `mcpServers` was not there before: no empty one is left.
    expect(after).not.toHaveProperty("mcpServers");
    expect(c.outText()).toContain("Edited, not restored");
    expect(c.outText()).toContain("~/.claude.json");
    // The untouched file was still restored (it did not exist before init).
    expect(existsSync(claudeSettings(c))).toBe(false);
  });

  it("keeps an empty mcpServers that was there before Conveno", async () => {
    const c = await make({ exec: detect() });
    await seed(claudeJson(c), '{\n  "mcpServers": {}\n}\n');
    await main(["init", "--yes"], c);
    const edited = JSON.parse(await readFile(claudeJson(c), "utf8"));
    edited.later = 1;
    await writeFile(claudeJson(c), `${JSON.stringify(edited, null, 2)}\n`);
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    expect(JSON.parse(await readFile(claudeJson(c), "utf8"))).toEqual({
      mcpServers: {},
      later: 1,
    });
  });

  it("removes the .claude folder it created, and only when it is empty", async () => {
    const c = await make({ exec: detect() });
    const dir = join(c.home, ".claude");
    expect(existsSync(dir)).toBe(false);
    await main(["init", "--yes"], c);
    expect(existsSync(claudeSettings(c))).toBe(true);
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    expect(existsSync(claudeSettings(c))).toBe(false);
    expect(existsSync(dir)).toBe(false);
  });

  it("removes the .codex folder it created", async () => {
    const codex = { ...codexWithApproval, optional: [] };
    const c = await make({
      adapters: [codex],
      exec: async (cmd: string, args: string[]) =>
        cmd === "codex" && args[0] === "--version"
          ? { code: 0, stdout: "0.130.0\n" }
          : { code: 1, stdout: "" },
    });
    expect(existsSync(join(c.home, ".codex"))).toBe(false);
    await main(["init", "--yes"], c);
    expect(existsSync(join(c.home, ".codex", "config.toml"))).toBe(true);
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    expect(existsSync(join(c.home, ".codex"))).toBe(false);
  });

  it("leaves a .claude folder that was there already, and one with other files", async () => {
    const empty = await make({ exec: detect() });
    await mkdir(join(empty.home, ".claude"));
    await main(["init", "--yes"], empty);
    await main(["uninstall", "--yes"], empty);
    expect(existsSync(join(empty.home, ".claude"))).toBe(true);

    const busy = await make({ exec: detect() });
    await main(["init", "--yes"], busy);
    await writeFile(join(busy.home, ".claude", "notes.txt"), "mine");
    await main(["uninstall", "--yes"], busy);
    expect(existsSync(join(busy.home, ".claude", "notes.txt"))).toBe(true);
  });

  it("restores every manifest, newest to oldest", async () => {
    const c = await make();
    const file = join(c.home, "tool.cfg");
    await seed(file, "orig\n");
    const adapter = fakeAdapter({
      cli: "claude",
      plan: async () => {
        const before = existsSync(file) ? await readFile(file, "utf8") : null;
        return [
          {
            component: "mcp",
            kind: "add",
            path: file,
            before,
            after: `${before ?? ""}x\n`,
            description: "Add x.",
          },
        ];
      },
    });
    const ctx = { ...c, adapters: [adapter] };
    await main(["init", "--yes"], ctx);
    await main(["init", "--yes"], ctx);
    expect(await readFile(file, "utf8")).toBe("orig\nx\nx\n");
    expect((await readdir(dataPaths(c.platform, c.dataDir).backups)).length).toBe(2);

    expect(await main(["uninstall", "--yes"], ctx)).toBe(0);
    expect(await readFile(file, "utf8")).toBe("orig\n");
    // Everything is marked restored, so a second run finds nothing to undo.
    c.stdout.length = 0;
    expect(await main(["uninstall", "--yes"], { ...ctx, adapters: [fakeAdapter()] })).toBe(0);
    expect(c.outText()).toContain("Nothing to remove");
  });

  it("shows manifest times in local time", async () => {
    const c = await make({ exec: detect() });
    await main(["init", "--yes"], c);
    c.stdout.length = 0;
    await main(["uninstall"], c);
    expect(c.outText()).toMatch(/Conveno will undo the setup from 27 Nov \d\d:\d\d\./);
    expect(c.outText()).not.toContain("T14:02:11.000Z");
  });
});

describe("apply safety", () => {
  it("does not overwrite a file that changed after the plan was shown", async () => {
    const c = await make({
      exec: detect(),
      interactive: true,
      confirm: async () => {
        await seed(claudeJson(c), '{"changedMeanwhile": true}\n');
        return true;
      },
    });
    await seed(claudeJson(c), '{"theme": "dark"}\n');
    expect(await main(["init"], c)).toBe(1);
    expect(c.errText()).toContain("changed while Conveno was waiting");
    expect(c.errText()).toContain("ref e_stale");
    expect(await readFile(claudeJson(c), "utf8")).toBe('{"changedMeanwhile": true}\n');
  });

  it.skipIf(process.platform === "win32")(
    "writes atomically, keeps the file mode and leaves no temp files",
    async () => {
      const c = await make({ exec: detect() });
      await seed(claudeJson(c), '{"theme": "dark"}\n');
      await chmod(claudeJson(c), 0o600);
      await main(["init", "--yes"], c);
      expect((await stat(claudeJson(c))).mode & 0o777).toBe(0o600);
      expect((await readdir(c.home)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "creates and tightens data and backup directories to 0700",
    async () => {
      const c = await make({ exec: detect() });
      const { backups } = dataPaths(c.platform, c.dataDir);
      await mkdir(backups, { recursive: true });
      await chmod(c.dataDir, 0o755);
      await chmod(backups, 0o755);
      await seed(claudeJson(c), '{"theme": "dark"}\n');
      await main(["init", "--yes"], c);
      const mode = async (p: string) => (await stat(p)).mode & 0o777;
      expect(await mode(c.dataDir)).toBe(0o700);
      expect(await mode(backups)).toBe(0o700);
      const [stamp] = await readdir(backups);
      expect(await mode(join(backups, stamp as string))).toBe(0o700);
      expect(await mode(join(backups, stamp as string, "manifest.json"))).toBe(0o600);
    },
  );

  it("records the hash of what init wrote", async () => {
    const c = await make({ exec: detect() });
    await main(["init", "--yes"], c);
    const { backups } = dataPaths(c.platform, c.dataDir);
    const [stamp] = await readdir(backups);
    const manifest = JSON.parse(
      await readFile(join(backups, stamp as string, "manifest.json"), "utf8"),
    );
    for (const e of manifest.entries) expect(e.afterSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("labels the command and the expected result on the confirm screen and in dry runs", async () => {
    const c = await make({ exec: detect() });
    await main(["init", "--dry-run"], c);
    expect(c.outText()).toContain("will run  claude mcp add --scope user conveno");
    expect(c.outText()).toContain("expected result");
  });

  it("uses a CLI's own command on every platform, when the CLI is installed", () => {
    const change = {
      component: "mcp" as const,
      kind: "add" as const,
      path: "x",
      before: null,
      after: "",
      description: "",
      viaCommand: ["claude", "x"],
    };
    expect(usesCommand({ cli: "claude", installed: true, change })).toBe(true);
    expect(usesCommand({ cli: "claude", installed: false, change })).toBe(false);
    const { viaCommand: _v, ...plain } = change;
    expect(usesCommand({ cli: "claude", installed: true, change: plain })).toBe(false);
  });
});

describe("hook finds the CLI above a shell", () => {
  // dash does not exec the last command when something follows it, so under `/bin/sh -c` the
  // hook's parent is the shell. A symlinked bin shows up as `node /usr/local/bin/conveno`.
  const procs: FakeProcs = {
    100: [1, "-bash"],
    300: [100, "/usr/local/bin/claude"],
    310: [300, "/usr/bin/node /usr/local/bin/conveno mcp --cli claude"],
    320: [300, "/bin/sh -c conveno hook claude UserPromptSubmit; true"],
    330: [320, "/usr/bin/node /usr/local/bin/conveno hook claude UserPromptSubmit"],
    301: [100, "/usr/local/bin/claude"],
    321: [301, "/bin/sh -c conveno hook claude UserPromptSubmit; true"],
    331: [321, "/usr/bin/node /usr/local/bin/conveno hook claude UserPromptSubmit"],
  };

  async function run(hook: { pid: number; ppid: number }, expected: string) {
    const c = await make({
      platform: "linux",
      ancestry: ancestryOf(procs, hook, { platform: "darwin" }),
      readStdin: async () => "{}",
    });
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      // The MCP server (310) registers the CLI above it, 300.
      const mcp = await ancestryOf(procs, { pid: 310, ppid: 300 }, { platform: "darwin" })(1_000);
      expect(mcp.hostPid).toBe(300);
      const me = await client["session.register"]({
        cli: "claude",
        cwd: "/work/api",
        pid: 310,
        hostPid: mcp.hostPid as number,
        hostPids: mcp.pids,
      });
      const other = await client["session.register"]({ cli: "codex", cwd: "/work/api" });
      await client["message.send"]({
        sessionId: other.session.id,
        to: me.session.name,
        kind: "text",
        body: { text: "found through the shell" },
      } as never);
      expect(await main(["hook", "claude", "UserPromptSubmit"], c)).toBe(0);
      expect(c.outText().includes("found through the shell")).toBe(expected === "delivered");
      expect(c.errText()).toBe("");
    } finally {
      await client.close();
      await d.stop();
    }
  }

  it("delivers through the CLI above the dash sh -c and a symlinked bin", async () => {
    await run({ pid: 330, ppid: 320 }, "delivered");
  });

  it("delivers nothing to a CLI in the same terminal that has no session", async () => {
    await run({ pid: 331, ppid: 321 }, "nothing");
  });

  it("sends one exact host pid to the daemon, not a chain", async () => {
    const lookups: unknown[] = [];
    const c = await make({
      ancestry: ancestryOf(procs, { pid: 330, ppid: 320 }, { platform: "darwin" }),
      connect: (async () => ({
        close: async () => undefined,
        "session.byHost": async (p: unknown) => {
          lookups.push(p);
          return { session: null };
        },
      })) as never,
    });
    expect(await main(["hook", "claude", "UserPromptSubmit"], c)).toBe(0);
    expect(lookups).toEqual([{ pid: 300 }]);
    expect(c.outText()).toBe("");
  });
});

describe("usage errors", () => {
  it("rejects an unknown flag with a suggestion, exit 2 and a ref", async () => {
    const c = await make();
    expect(await main(["init", "--ye"], c)).toBe(2);
    expect(c.errText()).toContain("Unknown option --ye for conveno init");
    expect(c.errText()).toContain("Did you mean --yes?");
    expect(c.errText()).toContain("exit 2 · ref e_usage");
  });

  it("rejects an unknown command with a suggestion", async () => {
    const c = await make();
    expect(await main(["statu"], c)).toBe(2);
    expect(c.errText()).toContain("Did you mean status?");
    c.stderr.length = 0;
    expect(await main(["zzzzzz"], c)).toBe(2);
    expect(c.errText()).not.toContain("Did you mean");
  });

  it("rejects stray arguments", async () => {
    const c = await make();
    expect(await main(["status", "now"], c)).toBe(2);
    expect(c.errText()).toContain('Unexpected argument "now"');
  });

  it("prints help per command", async () => {
    const c = await make();
    expect(await main(["init", "--help"], c)).toBe(0);
    expect(c.outText()).toContain("Usage: conveno init");
    expect(c.outText()).toContain("--dry-run");
  });

  it("starts the main help with a one-line description", async () => {
    const c = await make();
    await main(["--help"], c);
    expect(c.outText().split("\n")[0]).toMatch(/^Conveno lets AI coding sessions/);
  });

  it("measures edit distance", () => {
    expect(levenshtein("init", "inti")).toBe(2);
    expect(levenshtein("a", "a")).toBe(0);
  });

  it("turns a thrown Node error into a plain message with exit 1", async () => {
    const c = await make({
      exec: detect(),
      adapters: [
        fakeAdapter({
          cli: "claude",
          plan: async () => {
            throw Object.assign(new Error("EACCES: permission denied, open '/x'"), {
              code: "EACCES",
              path: "/x",
            });
          },
        }),
      ],
    });
    c.exec = async () => ({ code: 0, stdout: "1" });
    expect(await main(["init", "--yes"], c)).toBe(1);
    expect(c.errText()).not.toContain("EACCES");
    expect(c.errText()).toContain("no permission");
    expect(claudeAdapter.cli).toBe("claude");
  });
});

describe("uninstall finds the config setup edited", () => {
  const grokExec = async (cmd: string, args: string[]) =>
    cmd === "grok" && args[0] === "--version"
      ? { code: 0, stdout: "grok 2.0.13\n" }
      : { code: 1, stdout: "" };

  it("uses the Grok folder recorded at setup when GROK_HOME changed since", async () => {
    const first = join(await realpath(tmpdir()), `grok-home-a-${process.pid}`);
    const c = await make({
      adapters: [grokAdapter],
      exec: grokExec,
      env: { GROK_HOME: first },
    });
    await seed(join(first, "config.toml"), 'theme = "dark"\n');
    await main(["setup", "--yes", "--cli", "grok"], c);
    expect(await readFile(join(first, "config.toml"), "utf8")).toContain("conveno");
    // The file is edited after setup, and GROK_HOME points somewhere else now.
    await writeFile(
      join(first, "config.toml"),
      `later = 1\n${await readFile(join(first, "config.toml"), "utf8")}`,
    );
    (c.env as Record<string, string | undefined>).GROK_HOME = join(c.home, "elsewhere");
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    const text = await readFile(join(first, "config.toml"), "utf8");
    expect(text).not.toContain("conveno");
    expect(text).toContain("later = 1");
    expect(text).toContain('theme = "dark"');
    await rm(first, { recursive: true, force: true });
  });
});
