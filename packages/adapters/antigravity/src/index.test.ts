import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AdapterEnv,
  type ConfigChange,
  type ConvenoClient,
  formatHookContext,
} from "@conveno/core";
import { newSessionId } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adapterContract, apply, put, textMessage } from "../../claude/src/contract-kit.js";
import agyDefault, {
  antigravityAdapter as agy,
  answerFromTranscript,
  START_RELAY_TEXT,
} from "./index.js";

/** Command lines `readCommandLine` reports, by pid. Any other pid reads as unknown. */
const commandLines = vi.hoisted(() => new Map<number, string>());
vi.mock("@conveno/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@conveno/core")>()),
  readCommandLine: async (pid: number) => commandLines.get(pid) ?? null,
}));

let home: string;

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: "1.5.20\n" }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});

const mcpPath = () => join(home, ".gemini", "config", "mcp_config.json");
const hooksPath = () => join(home, ".gemini", "config", "hooks.json");
const pluginDir = () => join(home, ".gemini", "config", "plugins", "conveno");
const pluginPath = () => join(pluginDir(), "plugin.json");
const rulesPath = () => join(pluginDir(), "rules", "conveno.md");
const sidecarPath = () => join(pluginDir(), "sidecars", "conveno", "sidecar.json");
const legacySidecarPath = () =>
  join(home, ".gemini", "config", "sidecars", "conveno", "sidecar.json");
const configPath = () => join(home, ".gemini", "config", "config.json");
const settingsPath = () => join(home, ".gemini", "antigravity-cli", "settings.json");

const read = (p: string) => readFile(p, "utf8");
const readJson = async (p: string) => JSON.parse(await read(p));
const at = (changes: ConfigChange[], path: string) =>
  changes.find((c) => c.path === path) as ConfigChange;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-agy-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

adapterContract({
  name: "antigravity",
  adapter: agy,
  defaultExport: agyDefault,
  binary: "agy",
  versionOutput: "1.5.20\n",
  version: "1.5.20",
  env: (h, over = {}) => env({ ...over, home: h, cwd: h }),
  configPaths: (h) => [
    join(h, ".gemini", "config", "mcp_config.json"),
    join(h, ".gemini", "antigravity-cli", "settings.json"),
    join(h, ".gemini", "config", "hooks.json"),
  ],
  components: ["mcp", "mcp", "hooks", "hooks", "hooks"],
  existing: [
    {
      ".gemini/config/mcp_config.json":
        '{\r\n  // keep\r\n  "a": 1,\r\n  "a": 2,\r\n  "mcpServers": {"other": {"command": "x"}}\r\n}\r\n',
      ".gemini/antigravity-cli/settings.json":
        '{\n\t"theme": "dark",\n\t"permissions": {\n\t\t"deny": ["x"]\n\t}\n}\n',
      ".gemini/config/hooks.json": '{\n  "lint": {"Stop": [{"command": "x"}]}\n}',
    },
    {
      ".gemini/config/mcp_config.json": JSON.stringify(
        { mcpServers: { other: { command: "x" } } },
        null,
        2,
      ),
      ".gemini/antigravity-cli/settings.json": JSON.stringify(
        { permissions: { allow: ["command(ls)"] } },
        null,
        2,
      ),
      ".gemini/config/hooks.json": JSON.stringify({ lint: { Stop: [{ command: "x" }] } }, null, 2),
    },
  ],
  malformed: [
    { ".gemini/config/hooks.json": '{ "conveno": oops' },
    { ".gemini/config/mcp_config.json": "[]" },
    { ".gemini/config/mcp_config.json": '{"mcpServers": 1}' },
    { ".gemini/antigravity-cli/settings.json": '{"permissions": []}' },
    { ".gemini/antigravity-cli/settings.json": '{"permissions": {"allow": "x"}}' },
  ],
});

describe("plan", () => {
  it("creates the files from nothing", async () => {
    const changes = await agy.plan(env());
    expect(changes.map((c) => c.path)).toEqual([
      mcpPath(),
      settingsPath(),
      hooksPath(),
      pluginPath(),
      rulesPath(),
    ]);
    expect(JSON.parse(at(changes, pluginPath()).after)).toEqual({
      name: "conveno",
      version: "1.0.0",
      displayName: "Conveno",
      description: expect.any(String),
    });
    const rule = at(changes, rulesPath()).after;
    expect(rule.startsWith("---\ntrigger: always_on\n---\n")).toBe(true);
    expect(rule).toContain("run `conveno agy-relay`");
    expect(rule).toContain("call_mcp_tool");
    expect(rule).toContain('"to": "<session name>"');
    expect(changes.every((c) => c.before === null)).toBe(true);
    expect(JSON.parse(at(changes, mcpPath()).after)).toEqual({
      mcpServers: { conveno: { command: "conveno", args: ["mcp", "--cli", "antigravity"] } },
    });
    expect(JSON.parse(at(changes, settingsPath()).after)).toEqual({
      permissions: { allow: ["mcp(conveno/*)", "command(conveno agy-relay)"] },
    });
    expect(JSON.parse(at(changes, hooksPath()).after)).toEqual({
      conveno: {
        SessionStart: [
          { type: "command", command: "conveno hook antigravity SessionStart", timeout: 5 },
        ],
        PreInvocation: [
          { type: "command", command: "conveno hook antigravity PreInvocation", timeout: 5 },
        ],
        Stop: [{ type: "command", command: "conveno hook antigravity Stop", timeout: 5 }],
        PreToolUse: [
          {
            matcher: "ask_question",
            hooks: [
              { type: "command", command: "conveno hook antigravity PreToolUse", timeout: 150 },
            ],
          },
        ],
        PostToolUse: [
          {
            matcher: "ask_question",
            hooks: [
              { type: "command", command: "conveno hook antigravity PostToolUse", timeout: 5 },
            ],
          },
        ],
      },
    });
    // Run when Conveno asks, in the foreground, then end the turn without more text.
    expect(rule).not.toContain("IsDaemon");
    expect(rule).toContain("only when a message that begins `[conveno] Start Conveno's relay now`");
    expect(START_RELAY_TEXT.startsWith("[conveno] Start Conveno's relay now")).toBe(true);
    expect(rule).toContain("in the foreground, not as a background command");
    // Conveno ends the turn after the relay starts: the model is never asked for a reply.
    for (const text of [rule, START_RELAY_TEXT]) {
      expect(text).not.toContain('"Done"');
      expect(text).toContain("Conveno then ends your turn");
    }
    expect(rule).not.toContain("prints nothing");
    expect(START_RELAY_TEXT).not.toContain("prints nothing");
    expect(START_RELAY_TEXT).not.toContain("IsDaemon");
    expect(START_RELAY_TEXT).toContain("in the foreground");
  });

  it("removes the tool hook groups on uninstall, and installs again from nothing to nothing", async () => {
    await apply(await agy.plan(env()));
    expect(await agy.plan(env())).toEqual([]);
    await apply(await agy.uninstallPlan(env()));
    const left = await readFile(hooksPath(), "utf8").catch(() => "{}");
    expect(left).not.toContain("antigravity");
  });

  it("keeps other servers, other hooks, other permissions and comments", async () => {
    await put(
      mcpPath(),
      '{\n  // my servers\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n',
    );
    await put(
      settingsPath(),
      '{\n    "theme": "dark",\n    "permissions": {\n        "allow": ["command(ls)"],\n        "deny": ["command(rm)"]\n    }\n}',
    );
    await put(
      hooksPath(),
      '{\n  "lint": { "PostToolUse": [{ "matcher": "*", "hooks": [] }] }\n}\n',
    );
    const changes = await agy.plan(env());
    const mcp = at(changes, mcpPath());
    expect(mcp.after).toContain("// my servers");
    expect(mcp.after).toContain('"other": { "command": "x" }');
    expect(JSON.parse(mcp.after.replace("// my servers", "")).mcpServers.conveno.command).toBe(
      "conveno",
    );
    const st = at(changes, settingsPath());
    expect(st.after.endsWith("}")).toBe(true);
    expect(JSON.parse(st.after).theme).toBe("dark");
    expect(JSON.parse(st.after).permissions).toEqual({
      allow: ["command(ls)", "mcp(conveno/*)", "command(conveno agy-relay)"],
      deny: ["command(rm)"],
    });
    const hooks = at(changes, hooksPath());
    expect(JSON.parse(hooks.after).lint).toBeDefined();
    expect(JSON.parse(hooks.after).conveno.PreInvocation).toHaveLength(1);
  });

  it("treats a blank existing file as empty", async () => {
    await put(hooksPath(), "  \n");
    const changes = await agy.plan(env());
    expect(at(changes, hooksPath()).before).toBe("  \n");
  });

  it("repairs one missing event only, and leaves `enabled` alone", async () => {
    await apply(await agy.plan(env()));
    const j = await readJson(hooksPath());
    delete j.conveno.PreInvocation;
    j.conveno.enabled = false;
    await put(hooksPath(), JSON.stringify(j, null, 2));
    const changes = await agy.plan(env());
    expect(changes).toHaveLength(1);
    await apply(changes);
    const after = await readJson(hooksPath());
    expect(after.conveno.enabled).toBe(false);
    expect(after.conveno.PreInvocation[0].command).toBe("conveno hook antigravity PreInvocation");
  });

  it("splits a node entry point into command and args, and quotes spaces", async () => {
    const e = env({ conveno: { command: ["/opt/my node/node", "/c/cli.js"] } });
    const changes = await agy.plan(e);
    expect(JSON.parse(at(changes, mcpPath()).after).mcpServers.conveno).toEqual({
      command: "/opt/my node/node",
      args: ["/c/cli.js", "mcp", "--cli", "antigravity"],
    });
    expect(JSON.parse(at(changes, hooksPath()).after).conveno.SessionStart[0].command).toBe(
      '"/opt/my node/node" /c/cli.js hook antigravity SessionStart',
    );
  });

  it("names a short command in the relay rule: conveno, conveno.cmd, or the launcher", async () => {
    const bin = "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js";
    const ruleOf = async (e: AdapterEnv) => at(await agy.plan(e), rulesPath()).after;
    const launcher = (platform: "win32" | "linux", onPath: boolean, cmdShim = false) => ({
      path:
        platform === "win32"
          ? "C:\\Users\\me\\AppData\\Local\\conveno\\bin\\conveno.cmd"
          : "/data/conveno/bin/conveno",
      text: "x",
      onPath,
      cmdShim,
    });
    // Not this install: the launcher, never node and bin.js.
    const win = env({
      platform: "win32",
      conveno: { command: ["C:\\node.exe", bin], bin, launcher: launcher("win32", false) },
    });
    expect(await ruleOf(win)).toContain(
      "run `C:/Users/me/AppData/Local/conveno/bin/conveno.cmd agy-relay`",
    );
    expect(await ruleOf(win)).not.toContain("node.exe");
    // This install on PATH, with a conveno.cmd beside the shim.
    expect(
      await ruleOf(
        env({
          platform: "win32",
          conveno: { command: ["conveno"], launcher: launcher("win32", true, true) },
        }),
      ),
    ).toContain("run `conveno.cmd agy-relay`");
    // This install on PATH, no .cmd: the launcher, which is not subject to the execution policy.
    expect(
      await ruleOf(
        env({
          platform: "win32",
          conveno: { command: ["conveno"], launcher: launcher("win32", true) },
        }),
      ),
    ).toContain("run `C:/Users/me/AppData/Local/conveno/bin/conveno.cmd agy-relay`");
    // POSIX.
    expect(
      await ruleOf(env({ conveno: { command: ["conveno"], launcher: launcher("linux", true) } })),
    ).toContain("run `conveno agy-relay`");
    expect(
      await ruleOf(
        env({ conveno: { command: ["/n", "/b.js"], launcher: launcher("linux", false) } }),
      ),
    ).toContain("run `/data/conveno/bin/conveno agy-relay`");
  });

  it("writes the launcher when it is used, updates it, and removes it on uninstall", async () => {
    const path = join(home, "data", "bin", "conveno");
    const e = (text: string) =>
      env({
        conveno: {
          command: ["/n", "/b.js"],
          launcher: { path, text, onPath: false, cmdShim: false },
        },
      });
    const first = at(await agy.plan(e("#!/bin/sh\n# Written by Conveno.\nexec a\n")), path);
    expect(first.kind).toBe("add");
    await apply([first]);
    expect(await agy.plan(e("#!/bin/sh\n# Written by Conveno.\nexec a\n"))).not.toContainEqual(
      expect.objectContaining({ path }),
    );
    expect(at(await agy.plan(e("#!/bin/sh\n# Written by Conveno.\nexec b\n")), path).kind).toBe(
      "update",
    );
    const gone = at(await agy.uninstallPlan(e("x")), path);
    expect(gone.deleteFile).toBe(true);
    await put(path, "#!/bin/sh\necho mine\n");
    expect(await agy.uninstallPlan(e("x"))).not.toContainEqual(expect.objectContaining({ path }));
  });

  // agy splits a POSIX command line into statements and matches each by prefix; only since 1.5.8
  // does it require an exact match on Windows (agy.strings changelog). So the rule is the exact
  // command, and only on 1.5.8 or newer.
  it("allows the exact relay command by default on agy 1.5.8 or newer, with no question", async () => {
    expect(agy.optional ?? []).toEqual([]);
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const changes = await agy.plan(env({ platform }));
      expect(JSON.parse(at(changes, settingsPath()).after).permissions.allow).toEqual([
        "mcp(conveno/*)",
        "command(conveno agy-relay)",
      ]);
      expect(at(changes, rulesPath()).after).toMatch(/refused or fails, carry on/);
    }
  });

  it("replaces the relay rule an earlier version wrote, where it stood, and keeps the user's", async () => {
    await put(
      settingsPath(),
      JSON.stringify({
        permissions: {
          allow: [
            "command(ls)",
            "mcp(conveno/*)",
            "command(/old/conveno agy-relay)",
            "command(git)",
          ],
        },
      }),
    );
    const changes = await agy.plan(env());
    expect(at(changes, settingsPath())).toMatchObject({ component: "mcp", kind: "update" });
    await apply(changes);
    expect((await readJson(settingsPath())).permissions.allow).toEqual([
      "command(ls)",
      "mcp(conveno/*)",
      "command(conveno agy-relay)",
      "command(git)",
    ]);
    expect(await agy.plan(env())).toEqual([]);

    // Without the tools rule, it takes the old relay rule's place.
    await put(
      settingsPath(),
      JSON.stringify({
        permissions: { allow: ["command(/old/conveno agy-relay)", "command(ls)"] },
      }),
    );
    await apply(await agy.plan(env()));
    expect((await readJson(settingsPath())).permissions.allow).toEqual([
      "command(ls)",
      "mcp(conveno/*)",
      "command(conveno agy-relay)",
    ]);
  });

  it("marks the plugin files for pruning, so a manifest uninstall leaves no empty folders", async () => {
    // Neither config/ nor plugins/ is there yet: setup makes them, so uninstall takes them too.
    const changes = await agy.plan(env());
    expect(at(changes, pluginPath()).pruneEmptyDir).toBe(3);
    expect(at(changes, rulesPath()).pruneEmptyDir).toBe(4);
  });

  it("also takes the antigravity-cli folder a new settings.json made, and only then", async () => {
    const settings = join(home, ".gemini", "antigravity-cli", "settings.json");
    expect(at(await agy.plan(env()), settings).pruneEmptyDir).toBe(1);
    await put(settings, "{}\n");
    expect(at(await agy.plan(env()), settings).pruneEmptyDir).toBeUndefined();
  });

  it("keeps a plugins folder that was there before setup", async () => {
    await mkdir(join(home, ".gemini", "config", "plugins"), { recursive: true });
    const changes = await agy.plan(env());
    expect(at(changes, pluginPath()).pruneEmptyDir).toBe(1);
    expect(at(changes, rulesPath()).pruneEmptyDir).toBe(2);
  });

  it("marks the plugins.conveno entry Antigravity writes as one to remove at uninstall", async () => {
    await apply(await agy.plan(env()));
    const raw =
      '{\n  "model": "m",\n  "plugins": {\n    "conveno": {\n      "enabled": true\n    }\n  }\n}\n';
    await put(join(home, ".gemini", "config", "config.json"), raw);
    const drop = at(await agy.uninstallPlan(env()), join(home, ".gemini", "config", "config.json"));
    expect(drop.strayEntry).toBe(true);
    expect(drop.after).toBe('{\n  "model": "m"\n}\n');
  });

  describe("relay allow rule", () => {
    const rule = "command(conveno agy-relay)";
    const oldAgy = { exec: async () => ({ code: 0, stdout: "1.5.7\n" }) };
    const allowOf = (changes: ConfigChange[]) =>
      JSON.parse(at(changes, settingsPath()).after).permissions.allow;

    it("is written from agy 1.5.8 on, and not below it or on a pre-release of 1.5.8", async () => {
      expect(
        allowOf(await agy.plan(env({ exec: async () => ({ code: 0, stdout: "1.5.8\n" }) }))),
      ).toEqual(["mcp(conveno/*)", rule]);
      expect(allowOf(await agy.plan(env(oldAgy)))).toEqual(["mcp(conveno/*)"]);
      const beta = { exec: async () => ({ code: 0, stdout: "1.5.8-beta.2\n" }) };
      expect(allowOf(await agy.plan(env(beta)))).toEqual(["mcp(conveno/*)"]);
      expect(
        allowOf(await agy.plan(env({ exec: async () => ({ code: 0, stdout: "1.5.9-beta\n" }) }))),
      ).toEqual(["mcp(conveno/*)", rule]);
    });

    it("a re-install keeps the rule, and replaces a rule for another path", async () => {
      await apply(await agy.plan(env()));
      expect(await agy.plan(env())).toEqual([]);
      await put(
        settingsPath(),
        JSON.stringify({
          permissions: { allow: ["mcp(conveno/*)", "command(/old/conveno agy-relay)"] },
        }),
      );
      await apply(await agy.plan(env()));
      expect((await readJson(settingsPath())).permissions.allow).toEqual(["mcp(conveno/*)", rule]);
    });

    it("drops the rule when agy is older than 1.5.8", async () => {
      await apply(await agy.plan(env()));
      await apply(await agy.plan(env(oldAgy)));
      expect((await readJson(settingsPath())).permissions.allow).toEqual(["mcp(conveno/*)"]);
    });

    it("keeps the rule when the agy version cannot be read, and adds none on a guess", async () => {
      await apply(await agy.plan(env()));
      for (const exec of [
        async () => ({ code: 1, stdout: "" }),
        async () => ({ code: 0, stdout: "garbage" }),
        async () => {
          throw new Error("spawn agy ENOENT");
        },
      ]) {
        expect(await agy.plan(env({ exec }))).toEqual([]);
      }
      await rm(settingsPath());
      const changes = await agy.plan(env({ exec: async () => ({ code: 1, stdout: "" }) }));
      expect(allowOf(changes)).toEqual(["mcp(conveno/*)"]);
    });

    it("follows the command when it changes", async () => {
      await apply(await agy.plan(env()));
      const launcher = { path: "/d/bin/conveno", text: "", onPath: false, cmdShim: false };
      const moved = env({ conveno: { command: ["node", "/x/bin.js"], launcher } });
      // Only the settings change: the launcher file itself is not under test here.
      await apply((await agy.plan(moved)).filter((c) => c.path === settingsPath()));
      expect((await readJson(settingsPath())).permissions.allow).toEqual([
        "mcp(conveno/*)",
        "command(/d/bin/conveno agy-relay)",
      ]);
    });

    it("uninstall removes exactly the rules Conveno wrote", async () => {
      await put(
        settingsPath(),
        JSON.stringify({ permissions: { allow: ["command(ls)", "command(agy-relay)"] } }),
      );
      await apply(await agy.plan(env()));
      await apply(await agy.uninstallPlan(env()));
      expect((await readJson(settingsPath())).permissions.allow).toEqual([
        "command(ls)",
        "command(agy-relay)",
      ]);
    });
  });

  it("uninstall removes a relay rule an earlier version wrote", async () => {
    await put(
      settingsPath(),
      JSON.stringify({
        permissions: { allow: ["mcp(conveno/*)", "command(conveno agy-relay)", "command(ls)"] },
      }),
    );
    await apply(await agy.uninstallPlan(env()));
    expect((await readJson(settingsPath())).permissions.allow).toEqual(["command(ls)"]);
  });

  it("removes the conversation records 0.2.0-rc.6 left in Conveno's data folder, on install and uninstall", async () => {
    const dir = join(home, ".local", "share", "conveno", "antigravity", "conversations");
    const old = [join(dir, "01JDEF0123456789ABCDEFGHJK.json"), join(dir, "01JDEF.json.4242.tmp")];
    const mine = join(dir, "notes.txt");
    const fill = async () => {
      for (const f of old) await put(f, '{"conversationId":"x"}\n');
    };
    await fill();
    await put(mine, "keep");
    const changes = await agy.plan(env());
    for (const f of old) {
      expect(at(changes, f)).toMatchObject({ kind: "remove", deleteFile: true, pruneEmptyDir: 2 });
    }
    expect(changes.find((c) => c.path === mine)).toBeUndefined();
    await apply(changes);
    for (const f of old) await expect(read(f)).rejects.toThrow();
    expect(await read(mine)).toBe("keep");
    expect(await agy.plan(env())).toEqual([]);

    await fill();
    const un = await agy.uninstallPlan(env());
    for (const f of old) expect(at(un, f)).toMatchObject({ deleteFile: true });
  });

  it("removes the wake sidecar the plugin build wrote, on install", async () => {
    await put(sidecarPath(), '{"command":"conveno"}\n');
    const changes = await agy.plan(env());
    expect(at(changes, sidecarPath())).toMatchObject({
      kind: "remove",
      deleteFile: true,
      pruneEmptyDir: 2,
    });
    await apply(changes);
    expect(await agy.plan(env())).toEqual([]);
  });

  it("writes Windows hook paths with forward slashes and no backslash", async () => {
    const e = env({
      platform: "win32",
      conveno: {
        command: [
          "C:\\Program Files\\nodejs\\node.exe",
          "C:\\Users\\Dev User\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js",
        ],
      },
    });
    const hooks = at(await agy.plan(e), hooksPath());
    const command = JSON.parse(hooks.after).conveno.PreInvocation[0].command;
    expect(command).toBe(
      '"C:/Program Files/nodejs/node.exe" "C:/Users/Dev User/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook antigravity PreInvocation',
    );
    // Only the JSON escapes of the quotes remain; no path backslash.
    expect(hooks.after).not.toContain("\\\\");
    expect(command).not.toContain("\\");
    // The MCP server keeps native paths: Antigravity starts it without a shell.
    const mcp = JSON.parse(at(await agy.plan(e), mcpPath()).after).mcpServers.conveno;
    expect(mcp.command).toBe("C:\\Program Files\\nodejs\\node.exe");
    await apply(await agy.plan(e));
    expect(await agy.plan(e)).toEqual([]);
  });

  it("keeps a Windows path without spaces unquoted", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\nodejs\\node.exe", "D:\\c\\bin.js"] },
    });
    const h = JSON.parse(at(await agy.plan(e), hooksPath()).after);
    expect(h.conveno.SessionStart[0].command).toBe(
      "C:/nodejs/node.exe D:/c/bin.js hook antigravity SessionStart",
    );
  });

  it("refuses a hook named conveno that is not ours", async () => {
    await put(hooksPath(), '{"conveno": {"Stop": [{"command": "mine"}]}}');
    await expect(agy.plan(env())).rejects.toThrow(/hook named "conveno" that is not Conveno's/);
    await expect(agy.uninstallPlan(env())).rejects.toThrow(/not Conveno's/);
  });
});

describe("byte-exact edits", () => {
  it("removes an empty permissions object it created", async () => {
    await put(settingsPath(), '{\n  "theme": "dark"\n}\n');
    await apply(await agy.plan(env()));
    await apply(await agy.uninstallPlan(env()));
    expect(await read(settingsPath())).toBe('{\n  "theme": "dark"\n}\n');
  });
});

describe("uninstall keeps what was there before", () => {
  const cases: [string, string][] = [
    ["an empty allow list", '{\n  "permissions": {\n    "allow": []\n  }\n}\n'],
    ["an empty permissions object", '{\n  "permissions": {}\n}\n'],
    ["an empty allow list next to a deny list", '{"permissions":{"allow":[],"deny":["x"]}}'],
  ];
  for (const [name, text] of cases) {
    it(`gives back ${name} with the backup, and takes it for Conveno's without one`, async () => {
      await put(settingsPath(), text);
      await apply(await agy.plan(env()));
      const base = new Map([[settingsPath(), text]]);
      await apply(await agy.uninstallPlan(env(), base));
      expect(await read(settingsPath())).toBe(text);
      // No backup: the emptied list is taken to be Conveno's own, and goes.
      await put(settingsPath(), text);
      await apply(await agy.plan(env()));
      await apply(await agy.uninstallPlan(env()));
      expect(await read(settingsPath())).not.toBe(text);
      expect(await agy.uninstallPlan(env())).toEqual([]);
    });
  }
});

describe("uninstallPlan", () => {
  it("removes the plugin folder it created, and keeps the user's plugins", async () => {
    await put(join(home, ".gemini", "config", "plugins", "mine", "plugin.json"), "{}");
    await apply(await agy.plan(env()));
    await put(sidecarPath(), '{"command":"conveno"}\n');
    const changes = await agy.uninstallPlan(env());
    expect(at(changes, rulesPath())).toMatchObject({ deleteFile: true, pruneEmptyDir: 1 });
    expect(at(changes, sidecarPath())).toMatchObject({ deleteFile: true, pruneEmptyDir: 2 });
    expect(at(changes, pluginPath())).toMatchObject({ deleteFile: true, pruneEmptyDir: 1 });
    // The plugin's contents go first, so its folder is empty when plugin.json goes.
    expect(changes.indexOf(at(changes, rulesPath()))).toBeLessThan(
      changes.indexOf(at(changes, pluginPath())),
    );
    expect(changes.indexOf(at(changes, sidecarPath()))).toBeLessThan(
      changes.indexOf(at(changes, pluginPath())),
    );
    await apply(changes);
    await expect(read(pluginPath())).rejects.toThrow();
    expect(await read(join(home, ".gemini", "config", "plugins", "mine", "plugin.json"))).toBe(
      "{}",
    );
  });

  it("drops the plugins entry `agy plugin enable` writes, and keeps the others", async () => {
    await put(
      configPath(),
      JSON.stringify({ plugins: { swarm: { enabled: true }, conveno: { enabled: false } } }),
    );
    await apply(await agy.plan(env()));
    await apply(await agy.uninstallPlan(env()));
    expect(await readJson(configPath())).toEqual({ plugins: { swarm: { enabled: true } } });
  });

  it("removes an rc.6 sidecar and its config.json entry, on install and on uninstall", async () => {
    const rc6 = () => put(legacySidecarPath(), '{"command":"conveno"}\n');
    await rc6();
    await put(
      configPath(),
      JSON.stringify({ sidecars: { mine: { enabled: true }, conveno: { enabled: true } } }),
    );
    const changes = await agy.plan(env());
    expect(at(changes, legacySidecarPath())).toMatchObject({ kind: "remove", deleteFile: true });
    expect(JSON.parse(at(changes, configPath()).after)).toEqual({
      sidecars: { mine: { enabled: true } },
    });
    await apply(changes);
    expect(await agy.plan(env())).toEqual([]);

    await rc6();
    await put(configPath(), JSON.stringify({ sidecars: { conveno: { enabled: true } } }));
    await apply(await agy.uninstallPlan(env()));
    await expect(read(legacySidecarPath())).rejects.toThrow();
    expect(await readJson(configPath())).toEqual({});
  });

  it("removes a stale-path install too", async () => {
    await apply(await agy.plan(env({ conveno: { command: ["/old/conveno"] } })));
    await apply(await agy.uninstallPlan(env()));
    expect(await readJson(hooksPath())).toEqual({});
    await expect(read(rulesPath())).rejects.toThrow();
    expect(await readJson(mcpPath())).toEqual({ mcpServers: {} });
    expect(await readJson(settingsPath())).toEqual({});
  });
});

describe("hook", () => {
  // The relay ask marker lives in the data dir; macOS keeps it under $HOME and ignores XDG.
  const saved = {
    xdg: process.env.XDG_DATA_HOME,
    local: process.env.LOCALAPPDATA,
    home: process.env.HOME,
  };
  beforeEach(() => {
    process.env.XDG_DATA_HOME = join(home, "data");
    process.env.LOCALAPPDATA = join(home, "data");
    process.env.HOME = home;
  });
  afterEach(() => {
    for (const [k, v] of [
      ["XDG_DATA_HOME", saved.xdg],
      ["LOCALAPPDATA", saved.local],
      ["HOME", saved.home],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  // Payload fields from https://antigravity.google/docs/hooks
  const input = {
    conversationId: "c1",
    workspacePaths: ["/w"],
    transcriptPath: "/t",
    artifactDirectoryPath: "/a",
    modelName: "m",
    lastUserInput: "hi",
    invocationNum: 0,
    initialNumSteps: 0,
  };
  // `session.bind` answers like the `session.byHost` the test sets, unless it sets its own.
  const clientWith = (over: Record<string, unknown>) => {
    const base: Record<string, unknown> = {
      "session.byHost": vi.fn(async () => ({ session: null })),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      ...over,
    };
    const byHost = base["session.byHost"] as () => Promise<unknown>;
    return { "session.bind": vi.fn(async () => byHost()), ...base } as unknown as ConvenoClient;
  };

  describe("the desktop app's workspace", () => {
    const app = { id: newSessionId(), name: "a@x-1", cli: "antigravity", cwd: "/opt/Antigravity" };
    const setCwd = vi.fn(async () => ({}));
    const run = async (session: Record<string, unknown>, payload: Record<string, unknown>) => {
      setCwd.mockClear();
      const client = clientWith({
        "session.byHost": vi.fn(async () => ({ session })),
        "session.setCwd": setCwd,
      });
      await agy.hook("PreInvocation", { ...input, ...payload }, { client, hostPid: 1 });
    };

    it("moves an app row to the first workspace path", async () => {
      await run({ ...app, variant: "app" }, { workspacePaths: ["/work/arp", "/other"] });
      expect(setCwd).toHaveBeenCalledWith({ sessionId: app.id, cwd: "/work/arp" });
    });

    it("falls back to cwd, and does nothing when the row is already there", async () => {
      await run({ ...app, variant: "app" }, { workspacePaths: [], cwd: "/work/b" });
      expect(setCwd).toHaveBeenCalledWith({ sessionId: app.id, cwd: "/work/b" });
      await run({ ...app, variant: "app" }, { workspacePaths: ["/opt/Antigravity"] });
      expect(setCwd).not.toHaveBeenCalled();
    });

    it("marks a row the app's by its transcript folder", async () => {
      await run(app, { transcriptPath: "/h/.gemini/antigravity/brain/c1/t.json" });
      expect(setCwd).toHaveBeenCalledWith({ sessionId: app.id, cwd: "/w", variant: "app" });
    });

    it("leaves a chat row of the app's multi-chat host alone", async () => {
      await run(
        { ...app, variant: "app", serve: true, nativeId: "c1" },
        {
          workspacePaths: ["/work/elsewhere"],
          transcriptPath: "/h/.gemini/antigravity/brain/c1/t.json",
        },
      );
      expect(setCwd).not.toHaveBeenCalled();
    });

    it("leaves a CLI row alone", async () => {
      await run(app, { cwd: "/elsewhere", transcriptPath: "/h/.gemini/antigravity-cli/t.json" });
      expect(setCwd).not.toHaveBeenCalled();
    });
  });

  it("injects a system message step for both events", async () => {
    const me = { id: newSessionId(), name: "agy@web", cli: "antigravity" };
    const messages = [textMessage("ship it")];
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "message.deliver": vi.fn(async () => ({ messages, remaining: 0 })),
    });
    for (const event of ["SessionStart", "PreInvocation"]) {
      const out = await agy.hook(event, input, { client, hostPid: 4242 });
      expect(out.exitCode).toBe(0);
      expect(JSON.parse(out.stdout)).toEqual({
        injectSteps: [{ systemMessage: { systemMessage: formatHookContext(messages) } }],
      });
    }
    expect(client["session.byHost"]).toHaveBeenCalledWith({ pid: 4242 });
    expect(client["message.deliver"]).toHaveBeenCalledWith({ sessionId: me.id });
  });

  it("marks the session busy when a model call starts a turn nobody handed over", async () => {
    const turnStart = vi.fn(async () => ({}));
    const deliver = vi.fn(async () => ({ messages: [], remaining: 0 }));
    for (const [status, starts] of [
      ["idle", true],
      ["busy", false],
    ] as const) {
      turnStart.mockClear();
      const me = { id: newSessionId(), name: "agy@web", cli: "antigravity", status };
      const client = clientWith({
        "session.byHost": vi.fn(async () => ({ session: me })),
        "message.deliver": deliver,
        "turn.start": turnStart,
      });
      await agy.hook("PreInvocation", input, { client, hostPid: 1 });
      if (starts) expect(turnStart).toHaveBeenCalledWith({ sessionId: me.id });
      else expect(turnStart).not.toHaveBeenCalled();
      // SessionStart is not a model call: it never marks busy.
      turnStart.mockClear();
      await agy.hook("SessionStart", input, { client, hostPid: 1 });
      expect(turnStart).not.toHaveBeenCalled();
    }
  });

  it("keeps a window idle while agy's folder-trust screen waits", async () => {
    const turnStart = vi.fn(async () => ({}));
    const me = { id: newSessionId(), name: "agy@web", cli: "antigravity", status: "idle" };
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "turn.start": turnStart,
    });
    const waiting = { ...input, cwd: "", workspacePaths: [] };
    await agy.hook("SessionStart", waiting, { client, hostPid: 1 });
    await agy.hook("PreInvocation", waiting, { client, hostPid: 1 });
    expect(turnStart).not.toHaveBeenCalled();
    await agy.hook("PreInvocation", { ...input, cwd: "/w" }, { client, hostPid: 1 });
    expect(turnStart).toHaveBeenCalledWith({ sessionId: me.id });
  });

  it("binds the conversation id to the window's session, for the relay", async () => {
    const id = "ec33ebf9-0cba-4100-8142-c61503f6c587";
    const me = { id: newSessionId(), name: "agy@web", cli: "antigravity" };
    const bind = vi.fn(async () => ({ session: { ...me, nativeId: id } }));
    const client = clientWith({ "session.bind": bind });
    await agy.hook("PreInvocation", { ...input, conversationId: id }, { client, hostPid: 1 });
    expect(bind).toHaveBeenCalledWith({
      cli: "antigravity",
      nativeId: id,
      hostPid: 1,
      turnStart: true,
      // The hook's folder: only a serve host (many chats) uses it.
      workspace: "/w",
    });
    await agy.hook("SessionStart", { ...input, conversationId: id }, { client, hostPid: 1 });
    expect(bind).toHaveBeenLastCalledWith({
      cli: "antigravity",
      nativeId: id,
      hostPid: 1,
      turnStart: true,
      // The hook's folder: only a serve host (many chats) uses it.
      workspace: "/w",
    });
    // A Stop only reaches the conversation the window is in.
    await agy.hook(
      "Stop",
      { ...input, terminationReason: "NO_TOOL_CALL", conversationId: id },
      { client, hostPid: 1 },
    );
    expect(bind).toHaveBeenLastCalledWith({
      cli: "antigravity",
      nativeId: id,
      hostPid: 1,
      turnStart: false,
      workspace: "/w",
    });
    // An id that is not a UUID is never sent: the host pid alone finds the session.
    bind.mockClear();
    await agy.hook("PreInvocation", { ...input, conversationId: "--x" }, { client, hostPid: 1 });
    expect(bind).not.toHaveBeenCalled();
  });

  it("a Stop of a conversation the window left delivers nothing", async () => {
    const end = vi.fn(async () => ({ messages: [], remaining: 0 }));
    const client = clientWith({ "session.bind": async () => ({ session: null }), "turn.end": end });
    const out = await agy.hook(
      "Stop",
      {
        ...input,
        terminationReason: "NO_TOOL_CALL",
        conversationId: "ec33ebf9-0cba-4100-8142-c61503f6c587",
      },
      { client, hostPid: 1 },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(end).not.toHaveBeenCalled();
  });

  it("prints nothing without a session, without messages, or on other events", async () => {
    const none = await agy.hook("PreInvocation", input, { client: clientWith({}), hostPid: 1 });
    expect(none).toEqual({ stdout: "", exitCode: 0 });
    const me = { id: newSessionId(), name: "agy@web", cli: "antigravity" };
    const empty = await agy.hook("SessionStart", input, {
      client: clientWith({ "session.byHost": async () => ({ session: me }) }),
      hostPid: 1,
    });
    expect(empty).toEqual({ stdout: "", exitCode: 0 });
    const other = await agy.hook("PostInvocation", input, { client: clientWith({}), hostPid: 1 });
    expect(other).toEqual({ stdout: "", exitCode: 0 });
  });

  describe("Stop", () => {
    const me = { id: newSessionId(), name: "agy@web", cli: "antigravity" };
    const stopInput = {
      ...input,
      executionNum: 1,
      terminationReason: "NO_TOOL_CALL",
      error: "",
      fullyIdle: true,
      continuationActive: false,
    };
    const setup = () => {
      const turnEnd = vi.fn(async (p: { allowContinue: boolean }) => ({
        messages: p.allowContinue ? [textMessage("next task")] : [],
        remaining: 0,
      }));
      const client = clientWith({
        "session.byHost": vi.fn(async () => ({ session: me })),
        "turn.end": turnEnd,
      });
      return { client, turnEnd };
    };

    it("continues with the waiting messages after a completed turn", async () => {
      const { client, turnEnd } = setup();
      const out = await agy.hook("Stop", stopInput, { client, hostPid: 1 });
      expect(out.exitCode).toBe(0);
      const printed = JSON.parse(out.stdout);
      expect(Object.keys(printed).sort()).toEqual(["decision", "reason"]);
      expect(printed.decision).toBe("continue");
      expect(printed.reason).toContain("next task");
      expect(turnEnd).toHaveBeenLastCalledWith({
        sessionId: me.id,
        allowContinue: true,
        outcome: "completed",
      });
    });

    it("continues without a payload field it does not know, as Antigravity may add or drop them", async () => {
      const out = await agy.hook("Stop", {}, { client: setup().client, hostPid: 1 });
      expect(JSON.parse(out.stdout).decision).toBe("continue");
    });

    it("only records the end of a turn that stopped for another reason", async () => {
      const { client, turnEnd } = setup();
      for (const over of [
        { terminationReason: "MAX_INVOCATIONS" },
        { terminationReason: "USER_CANCELED" },
        { terminationReason: "ERROR", error: "model unavailable" },
        { error: "boom" },
      ]) {
        const out = await agy.hook("Stop", { ...stopInput, ...over }, { client, hostPid: 1 });
        expect(out).toEqual({ stdout: "", exitCode: 0 });
        expect(turnEnd).toHaveBeenLastCalledWith({
          sessionId: me.id,
          allowContinue: false,
          outcome: over.terminationReason === "USER_CANCELED" ? "interrupted" : "failed",
        });
      }
    });

    it("delivers while background tasks run: the relay is one and never ends", async () => {
      const { client, turnEnd } = setup();
      const out = await agy.hook(
        "Stop",
        { ...stopInput, fullyIdle: false },
        { client, hostPid: 1 },
      );
      expect(JSON.parse(out.stdout).decision).toBe("continue");
      expect(turnEnd).toHaveBeenLastCalledWith({
        sessionId: me.id,
        allowContinue: true,
        outcome: "completed",
      });
    });

    it("asks once per turn to start the relay while none is connected", async () => {
      const withTier = (deliveryTier: string) =>
        clientWith({
          "session.byHost": async () => ({ session: { ...me, deliveryTier } }),
          "turn.end": async () => ({ messages: [], remaining: 0 }),
        });
      const ask = await agy.hook("Stop", stopInput, { client: withTier("next_turn"), hostPid: 1 });
      expect(JSON.parse(ask.stdout)).toEqual({ decision: "continue", reason: START_RELAY_TEXT });
      expect(START_RELAY_TEXT).toContain("agy-relay");
      for (const [tier, over] of [
        ["live", {}],
        ["acp", {}],
        ["next_turn", { continuationActive: true }],
        ["next_turn", { terminationReason: "USER_CANCELED" }],
      ] as const) {
        const out = await agy.hook(
          "Stop",
          { ...stopInput, ...over },
          {
            client: withTier(tier),
            hostPid: 1,
          },
        );
        expect(out).toEqual({ stdout: "", exitCode: 0 });
      }
    });

    it("adds no relay request to a one-shot agy -p run, so its output stays the answer", async () => {
      const client = clientWith({
        "session.byHost": async () => ({
          session: { ...me, deliveryTier: "next_turn", hostPid: 7001 },
        }),
        "turn.end": async () => ({ messages: [], remaining: 0 }),
      });
      commandLines.set(7001, 'agy -p "Reply with exactly: hello"');
      expect(await agy.hook("Stop", stopInput, { client, hostPid: 7001 })).toEqual({
        stdout: "",
        exitCode: 0,
      });
      // The same session in a window that stays open is still asked.
      commandLines.set(7001, "agy");
      const ask = await agy.hook("Stop", stopInput, { client, hostPid: 7001 });
      expect(JSON.parse(ask.stdout).reason).toBe(START_RELAY_TEXT);
    });

    it("asks to start the relay only once per session", async () => {
      const client = clientWith({
        "session.byHost": async () => ({ session: { ...me, deliveryTier: "next_turn" } }),
        "turn.end": async () => ({ messages: [], remaining: 0 }),
      });
      const first = await agy.hook("Stop", stopInput, { client, hostPid: 1 });
      expect(JSON.parse(first.stdout).reason).toBe(START_RELAY_TEXT);
      // In `agy -p` every retry is a new turn and the relay ends at once: no second ask.
      expect(await agy.hook("Stop", stopInput, { client, hostPid: 1 })).toEqual({
        stdout: "",
        exitCode: 0,
      });
    });

    it("marks the relay ask per conversation, marks the session busy, and drops a late ask", async () => {
      const conv = (n: number) => `ec33ebf9-0cba-4100-8142-c61503f6c58${n}`;
      const turnStart = vi.fn(async () => ({}));
      const client = clientWith({
        "session.byHost": async () => ({ session: { ...me, deliveryTier: "next_turn" } }),
        "session.setNative": async () => ({ session: { ...me, deliveryTier: "next_turn" } }),
        "turn.end": async () => ({ messages: [], remaining: 0 }),
        "turn.start": turnStart,
      });
      const stop = (n: number, extra: Record<string, unknown> = {}) =>
        agy.hook(
          "Stop",
          { ...stopInput, conversationId: conv(n), ...extra },
          { client, hostPid: 1, ...extra },
        );
      expect(JSON.parse((await stop(1)).stdout).reason).toBe(START_RELAY_TEXT);
      expect(turnStart).toHaveBeenCalledWith({ sessionId: me.id, continuation: true });
      // The same session in another conversation has no relay yet: it is asked again.
      expect(JSON.parse((await stop(2)).stdout).reason).toBe(START_RELAY_TEXT);
      expect(await stop(1)).toEqual({ stdout: "", exitCode: 0 });
      // Past the hook's deadline the output is dropped: not marked asked, not marked busy.
      turnStart.mockClear();
      expect(await stop(3, { deadline: Date.now() - 1 })).toEqual({ stdout: "", exitCode: 0 });
      expect(turnStart).not.toHaveBeenCalled();
      expect(JSON.parse((await stop(3)).stdout).reason).toBe(START_RELAY_TEXT);
    });

    it("asks again after the daemon restarted, which lost the relays it ran", async () => {
      const conv = "ec33ebf9-0cba-4100-8142-c61503f6c599";
      const clientOf = (instance: string) =>
        Object.assign(
          clientWith({
            "session.byHost": async () => ({ session: { ...me, deliveryTier: "next_turn" } }),
            "session.setNative": async () => ({ session: { ...me, deliveryTier: "next_turn" } }),
            "turn.end": async () => ({ messages: [], remaining: 0 }),
          }),
          { daemonInstance: instance },
        );
      const stop = (instance: string) =>
        agy.hook(
          "Stop",
          { ...stopInput, conversationId: conv },
          { client: clientOf(instance), hostPid: 1 },
        );
      expect(JSON.parse((await stop("aaaa1111")).stdout).reason).toBe(START_RELAY_TEXT);
      expect(await stop("aaaa1111")).toEqual({ stdout: "", exitCode: 0 });
      expect(JSON.parse((await stop("bbbb2222")).stdout).reason).toBe(START_RELAY_TEXT);
      expect(await stop("bbbb2222")).toEqual({ stdout: "", exitCode: 0 });
    });

    it("asks again for a conversation resumed in another window", async () => {
      const conv = "ec33ebf9-0cba-4100-8142-c61503f6c598";
      const clientOf = (hostPid: number) =>
        clientWith({
          "session.byHost": async () => ({
            session: { ...me, hostPid, deliveryTier: "next_turn" },
          }),
          "session.setNative": async () => ({
            session: { ...me, hostPid, deliveryTier: "next_turn" },
          }),
          "turn.end": async () => ({ messages: [], remaining: 0 }),
        });
      const stop = (hostPid: number) =>
        agy.hook(
          "Stop",
          { ...stopInput, conversationId: conv },
          { client: clientOf(hostPid), hostPid },
        );
      expect(JSON.parse((await stop(501)).stdout).reason).toBe(START_RELAY_TEXT);
      expect(await stop(501)).toEqual({ stdout: "", exitCode: 0 });
      expect(JSON.parse((await stop(502)).stdout).reason).toBe(START_RELAY_TEXT);
    });

    it("continues again on the next Stop: only Conveno's own limit ends the chain", async () => {
      const { client } = setup();
      for (const executionNum of [1, 2, 9]) {
        const out = await agy.hook("Stop", { ...stopInput, executionNum }, { client, hostPid: 1 });
        expect(JSON.parse(out.stdout).decision).toBe("continue");
      }
    });

    it("prints nothing when nothing is handed over, there is no session, or the daemon is down", async () => {
      const idle = clientWith({
        "session.byHost": async () => ({ session: me }),
        "turn.end": async () => ({
          messages: [],
          remaining: 2,
        }),
      });
      expect(await agy.hook("Stop", stopInput, { client: idle, hostPid: 1 })).toEqual({
        stdout: "",
        exitCode: 0,
      });
      expect(await agy.hook("Stop", stopInput, { client: clientWith({}), hostPid: 1 })).toEqual({
        stdout: "",
        exitCode: 0,
      });
    });

    it("leaves a session of another CLI alone", async () => {
      const { turnEnd } = setup();
      const other = clientWith({
        "session.byHost": async () => ({ session: { ...me, cli: "claude" } }),
        "turn.end": turnEnd,
      });
      const out = await agy.hook("Stop", stopInput, {
        client: other,
        hostPid: 1,
        cli: "antigravity",
      });
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(turnEnd).not.toHaveBeenCalled();
    });
  });

  it("reports next-turn, end-of-turn and idle-wake delivery", () => {
    expect(agy.delivery?.({ installed: true, configPaths: [] })).toEqual({
      nextTurn: true,
      endOfTurn: true,
      idleWake: true,
    });
  });

  it("swallows client errors without writing to stderr", async () => {
    const client = clientWith({
      "session.byHost": async () => {
        throw new Error("daemon down");
      },
    });
    const err = vi.spyOn(process.stderr, "write");
    expect(await agy.hook("PreInvocation", input, { client, hostPid: 1 })).toEqual({
      stdout: "",
      exitCode: 0,
    });
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("ask_question", () => {
  const id = "ec33ebf9-0cba-4100-8142-c61503f6c587";
  const input = {
    toolCall: {
      id: "call_1",
      name: "ask_question",
      args: {
        questions: [
          {
            question: "Which color do you prefer?",
            options: ["Red", "Blue"],
            is_multi_select: false,
          },
        ],
      },
    },
    stepIdx: 3,
    conversationId: id,
    hookEventName: "PreToolUse",
  };
  const helper = {
    id: newSessionId(),
    name: "agy@web",
    cli: "antigravity",
    startedBy: newSessionId(),
  };
  const plain = { id: newSessionId(), name: "agy@web", cli: "antigravity" };
  const ALLOW = { stdout: '{"decision":"allow"}', exitCode: 0 };
  const methodNotFound = Object.assign(new Error("method not found"), { code: -32601 });
  const clientFor = (session: unknown, over: Record<string, unknown> = {}) => {
    const set = vi.fn(async () => ({}));
    const clear = vi.fn(async () => ({ cleared: 1 }));
    const wait = vi.fn(async () => ({ outcome: "timeout" }));
    const client = {
      "session.bind": async () => ({ session }),
      "session.setCwd": async () => ({}),
      "needs.set": set,
      "needs.clear": clear,
      "needs.wait": wait,
      ...over,
    } as unknown as ConvenoClient;
    return { client, set, clear, wait };
  };
  const run = (client: ConvenoClient, event = "PreToolUse", payload: unknown = input) =>
    agy.hook(event, payload, { client, hostPid: 1 });

  it("a helper's question is answered from Conveno: deny with the answer", async () => {
    const { client, set, wait } = clientFor(helper, {
      "needs.wait": vi.fn(async () => ({ outcome: "answered", answer: { optionId: "0" } })),
    });
    const out = await run(client);
    expect(JSON.parse(out.stdout)).toEqual({
      decision: "deny",
      reason:
        "The user already answered this question through Conveno. Which color do you prefer? Answer: Red",
    });
    expect(set).toHaveBeenCalledTimes(1);
    const need = (set.mock.calls[0] as unknown as [{ need: Record<string, unknown> }])[0].need;
    expect(need).toMatchObject({
      id: "agy-question",
      kind: "question",
      answerable: "here",
      allowText: true,
      text: "Which color do you prefer?",
      options: [
        { id: "0", label: "Red", effect: "other" },
        { id: "1", label: "Blue", effect: "other" },
      ],
    });
    expect(typeof need.expiresAt).toBe("string");
    expect(wait).not.toHaveBeenCalled();
  });

  it("includes a typed answer, and both when both are given", async () => {
    for (const [answer, tail] of [
      [{ text: "Green" }, "typed: Green"],
      [{ optionId: "1", text: "dark" }, "Blue, typed: dark"],
    ] as const) {
      const { client } = clientFor(helper, {
        "needs.wait": async () => ({ outcome: "answered", answer }),
      });
      expect(JSON.parse((await run(client)).stdout).reason).toMatch(new RegExp(`Answer: ${tail}$`));
    }
  });

  it("a cleared need lets the card show", async () => {
    const { client, clear } = clientFor(helper, {
      "needs.wait": async () => ({ outcome: "cleared" }),
    });
    expect(await run(client)).toEqual(ALLOW);
    expect(clear).not.toHaveBeenCalled();
  });

  it("when the wait is used up, the need turns in-window and the card shows", async () => {
    vi.useFakeTimers();
    try {
      let now = Date.now();
      const wait = vi.fn(async (p: { timeoutMs: number }) => {
        now += p.timeoutMs;
        vi.setSystemTime(now);
        return { outcome: "timeout" };
      });
      const { client, set, clear } = clientFor(helper, { "needs.wait": wait });
      expect(await run(client)).toEqual(ALLOW);
      expect(wait.mock.calls.length).toBeGreaterThan(0);
      expect(clear).toHaveBeenCalledWith({
        sessionId: helper.id,
        id: "agy-question",
        reason: "expired",
      });
      const last = (set.mock.calls.at(-1) as unknown as [{ need: Record<string, unknown> }])[0]
        .need;
      expect(last).toMatchObject({ id: "agy-question", answerable: "in-window" });
      expect(last.expiresAt).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failing wait falls back to the window", async () => {
    const { client, set, clear } = clientFor(helper, {
      "needs.wait": async () => {
        throw new Error("down");
      },
    });
    expect(await run(client)).toEqual(ALLOW);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(
      (set.mock.calls.at(-1) as unknown as [{ need: { answerable: string } }])[0].need.answerable,
    ).toBe("in-window");
  });

  it("a session that is not a helper shows in-window and allows at once", async () => {
    const { client, set, wait } = clientFor(plain);
    expect(await run(client)).toEqual(ALLOW);
    expect(wait).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith({
      sessionId: plain.id,
      need: {
        id: "agy-question",
        kind: "question",
        text: "Which color do you prefer?",
        allowText: false,
        answerable: "in-window",
      },
    });
  });

  it("allows on any failure: an old daemon, no session, a bad payload", async () => {
    const gone = async () => {
      throw methodNotFound;
    };
    const old = clientFor(plain, { "needs.set": gone, "needs.clear": gone, "needs.wait": gone });
    expect(await run(old.client)).toEqual(ALLOW);
    const oldHelper = clientFor(helper, {
      "needs.set": gone,
      "needs.clear": gone,
      "needs.wait": gone,
    });
    expect(await run(oldHelper.client)).toEqual(ALLOW);
    expect(await run(clientFor(null).client)).toEqual(ALLOW);
    expect(await run(clientFor(helper).client, "PreToolUse", { conversationId: id })).toEqual(
      ALLOW,
    );
    const down = {
      "session.bind": async () => {
        throw new Error("down");
      },
      "session.byHost": async () => {
        throw new Error("down");
      },
    } as unknown as ConvenoClient;
    expect(await run(down)).toEqual(ALLOW);
  });

  it("PostToolUse clears the need as answered elsewhere", async () => {
    const { client, clear } = clientFor(plain);
    expect(await run(client, "PostToolUse")).toEqual({ stdout: "", exitCode: 0 });
    expect(clear).toHaveBeenCalledWith({
      sessionId: plain.id,
      id: "agy-question",
      reason: "answered_elsewhere",
    });
    const gone = clientFor(plain, {
      "needs.clear": async () => {
        throw methodNotFound;
      },
    });
    expect(await run(gone.client, "PostToolUse")).toEqual({ stdout: "", exitCode: 0 });
  });

  it("Stop clears an open question need and still records the turn end", async () => {
    const open = { ...plain, needsYou: [{ id: "agy-question" }] };
    const turnEnd = vi.fn(async () => ({ messages: [], remaining: 0 }));
    const { client, clear } = clientFor(open, { "turn.end": turnEnd });
    const out = await run(client, "Stop", {
      conversationId: id,
      terminationReason: "NO_TOOL_CALL",
    });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(turnEnd).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith({
      sessionId: plain.id,
      id: "agy-question",
      reason: "cancelled",
    });
  });

  it("asks for a long hook budget for PreToolUse only", () => {
    expect(agy.hookBudgetMs?.("PreToolUse")).toBeGreaterThan(120_000);
    expect(agy.hookBudgetMs?.("Stop")).toBeUndefined();
  });
});

describe("conversations and permission prompts", () => {
  const root = "ec33ebf9-0cba-4100-8142-c61503f6c587";
  const sub = "0b1f6a52-3d4e-4f60-9a71-8c2d5e7f9a10";
  const me = { id: newSessionId(), name: "agy@web", cli: "antigravity" };
  const withPrompt = {
    ...me,
    needsYou: [
      {
        id: "agy-permission",
        kind: "permission",
        text: "Antigravity wants to run: ls",
        allowText: false,
        answerable: "in-window",
        since: "2026-12-08T00:00:00.000Z",
      },
    ],
  };
  const make = (session: unknown) => {
    const bind = vi.fn(async (_p: unknown) => ({ session }));
    const clear = vi.fn(async () => ({ cleared: 1 }));
    const turnEnd = vi.fn(async () => ({ messages: [], remaining: 0 }));
    const turnStart = vi.fn(async () => ({ session }));
    const client = {
      "session.bind": bind,
      "session.setCwd": async () => ({}),
      "needs.clear": clear,
      "turn.end": turnEnd,
      "turn.start": turnStart,
      "message.deliver": async () => ({ messages: [], remaining: 0 }),
    } as unknown as ConvenoClient;
    return { client, bind, clear, turnEnd, turnStart };
  };
  const run = (client: ConvenoClient, event: string, payload: Record<string, unknown>) =>
    agy.hook(event, payload, { client, hostPid: 1 });

  it("a subagent's model calls and stops are not the agent's turn", async () => {
    const { client, bind, turnEnd, turnStart } = make(me);
    for (const event of ["SessionStart", "PreInvocation", "Stop"]) {
      const out = await run(client, event, { conversationId: sub, rootConversationId: root });
      expect(out).toEqual({ stdout: "", exitCode: 0 });
    }
    expect(bind).not.toHaveBeenCalled();
    expect(turnEnd).not.toHaveBeenCalled();
    expect(turnStart).not.toHaveBeenCalled();
  });

  it("the root conversation's own hooks bind the session to its id", async () => {
    const { client, bind } = make(me);
    await run(client, "PreInvocation", { conversationId: root, rootConversationId: root });
    expect(bind).toHaveBeenCalledWith(expect.objectContaining({ nativeId: root, turnStart: true }));
  });

  it("a tool hook inside a subagent binds to the root conversation, not the subagent's", async () => {
    const { client, bind } = make(me);
    await run(client, "PostToolUse", { conversationId: sub, rootConversationId: root });
    expect(bind).toHaveBeenCalledWith(expect.objectContaining({ nativeId: root }));
  });

  it("tells the daemon the chat's workspace, for a host that serves many chats", async () => {
    const { client, bind } = make(me);
    await run(client, "PreInvocation", {
      conversationId: root,
      rootConversationId: root,
      cwd: "/root",
      workspacePaths: ["/root/personal/hopnyx"],
    });
    expect(bind).toHaveBeenCalledWith(
      expect.objectContaining({ nativeId: root, workspace: "/root/personal/hopnyx" }),
    );
    // A subagent of the chat makes no call of its own for the turn (see above), and a model call
    // before the folder is trusted names no workspace.
    const again = make(me);
    await run(again.client, "PreInvocation", {
      conversationId: root,
      rootConversationId: root,
      cwd: "",
      workspacePaths: [],
    });
    expect(again.bind.mock.calls[0]?.[0]).not.toHaveProperty("workspace");
  });

  it("a hook without a root id still binds by the conversation id", async () => {
    const { client, bind } = make(me);
    await run(client, "PreInvocation", { conversationId: root });
    expect(bind).toHaveBeenCalledWith(expect.objectContaining({ nativeId: root }));
  });

  it("Stop clears an open permission prompt", async () => {
    const { client, clear, turnEnd } = make(withPrompt);
    await run(client, "Stop", { conversationId: root, terminationReason: "NO_TOOL_CALL" });
    expect(turnEnd).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith({
      sessionId: me.id,
      id: "agy-permission",
      reason: "cancelled",
    });
  });

  it("a model call after the prompt means it was answered, and clears it", async () => {
    const { client, clear } = make(withPrompt);
    await run(client, "PreInvocation", { conversationId: root, rootConversationId: root });
    expect(clear).toHaveBeenCalledWith({
      sessionId: me.id,
      id: "agy-permission",
      reason: "answered_elsewhere",
    });
  });

  it("clears nothing when no prompt is open, and survives a daemon without needs.clear", async () => {
    const quiet = make(me);
    await run(quiet.client, "PreInvocation", { conversationId: root });
    await run(quiet.client, "Stop", { conversationId: root });
    expect(quiet.clear).not.toHaveBeenCalled();
    const old = make(withPrompt);
    (old.client as unknown as Record<string, unknown>)["needs.clear"] = async () => {
      throw Object.assign(new Error("method not found"), { code: -32601 });
    };
    const out = await run(old.client, "Stop", { conversationId: root });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
  });
});

describe("quiet wake and the quiet relay", () => {
  const CONV = "ec33ebf9-0cba-4100-8142-c61503f6c5aa";
  const keys = [
    "XDG_DATA_HOME",
    "LOCALAPPDATA",
    "HOME",
    "USERPROFILE",
    "AGY_ENABLE_SHARED_SERVER",
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  beforeEach(() => {
    process.env.XDG_DATA_HOME = join(home, "data");
    process.env.LOCALAPPDATA = join(home, "data");
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const me = {
    id: newSessionId(),
    name: "agy@web",
    cli: "antigravity",
    hostPid: 8100,
    deliveryTier: "next_turn",
  };
  const stopOf = (over: Record<string, unknown> = {}) => ({
    conversationId: CONV,
    terminationReason: "NO_TOOL_CALL",
    continuationActive: false,
    ...over,
  });
  const make = (wake: (p: Record<string, unknown>) => unknown = () => ({ hosted: true })) => {
    const host = vi.fn(async (p: Record<string, unknown>) => wake(p));
    const bind = vi.fn(async (_p: Record<string, unknown>) => ({ session: me }));
    const turnEnd = vi.fn(async (_p: Record<string, unknown>) => ({ messages: [], remaining: 0 }));
    const client = {
      "session.bind": bind,
      "turn.end": turnEnd,
      "turn.start": vi.fn(async () => ({})),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      "wake.host": host,
    } as unknown as ConvenoClient;
    return { client, host, bind, turnEnd };
  };
  const writeServer = async (over: Record<string, unknown> = {}) => {
    const dir = join(home, ".gemini", "antigravity-cli", "daemon");
    await mkdir(dir, { recursive: true });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      join(dir, "cli-server.json"),
      JSON.stringify({ pid: 9100, port: 51234, csrfToken: "b".repeat(36), ...over }),
    );
  };

  it("hands the window to the daemon, which holds its token, instead of asking for the relay", async () => {
    commandLines.set(8100, "/opt/agy/agy");
    const { client, host } = make();
    const out = await agy.hook("Stop", stopOf(), { client, hostPid: 8100 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(host).toHaveBeenCalledWith({
      cli: "antigravity",
      nativeId: CONV,
      exe: "/opt/agy/agy",
      env: { ANTIGRAVITY_APP_DATA_DIR: join(home, ".gemini", "antigravity-cli") },
      hostPid: 8100,
    });
  });

  it("asks for the relay on the next turn end when that wake did not take", async () => {
    commandLines.set(8100, "/opt/agy/agy");
    const { client, host } = make();
    await agy.hook("Stop", stopOf(), { client, hostPid: 8100 });
    const next = await agy.hook("Stop", stopOf(), { client, hostPid: 8100 });
    expect(JSON.parse(next.stdout).reason).toBe(START_RELAY_TEXT);
    expect(host).toHaveBeenCalledTimes(1);
  });

  it("hands the window over again at a later turn end when its wake ended on a stale route", async () => {
    commandLines.set(8100, "/opt/agy/agy");
    const { client, host, bind } = make();
    await agy.hook("Stop", stopOf(), { client, hostPid: 8100 });
    expect(host).toHaveBeenCalledTimes(1);
    // agy restarted its server: the daemon's wake ended and the session says why.
    bind.mockImplementation(async () => ({
      session: { ...me, wakeable: false, wakeIssue: "port 43655 refused" },
    }));
    const next = await agy.hook("Stop", stopOf(), { client, hostPid: 8100 });
    expect(next.stdout).toBe("");
    expect(host).toHaveBeenCalledTimes(2);
  });

  it("asks for the relay at once when the daemon has no token for the window", async () => {
    commandLines.set(8100, "/opt/agy/agy");
    const { client } = make(() => ({ hosted: false }));
    const out = await agy.hook("Stop", stopOf(), { client, hostPid: 8100 });
    expect(JSON.parse(out.stdout).reason).toBe(START_RELAY_TEXT);
  });

  it("wakes a window attached to agy's shared server with the address and token it published", async () => {
    process.env.AGY_ENABLE_SHARED_SERVER = "1";
    commandLines.set(8100, "/opt/agy/agy --server");
    await writeServer({ exePath: "/opt/agy/agy" });
    const { client, host } = make();
    await agy.hook("Stop", stopOf(), { client, hostPid: 8100, isAlive: () => false });
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        exe: "/opt/agy/agy",
        env: expect.objectContaining({
          ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:51234",
          ANTIGRAVITY_CSRF_TOKEN: "b".repeat(36),
        }),
      }),
    );
  });

  it("maps a hook that runs under the shared server to the holder of its conversation", async () => {
    await writeServer();
    const { client, bind } = make();
    await agy.hook(
      "PreInvocation",
      { conversationId: CONV },
      { client, ppid: 9100, isAlive: () => true },
    );
    expect(bind.mock.calls[0]?.[0]).toMatchObject({ nativeId: CONV, holderOnly: true });
    // A hook under the window itself binds as before.
    bind.mockClear();
    await agy.hook("PreInvocation", { conversationId: CONV }, { client, hostPid: 8100 });
    expect(bind.mock.calls[0]?.[0]).not.toHaveProperty("holderOnly");
  });

  it("never tells a turn the daemon woke quietly to run the relay", async () => {
    commandLines.set(8100, "/opt/agy/agy");
    await apply(await agy.plan(env()));
    const rule = await read(rulesPath());
    expect(rule).not.toContain("wake this conversation");
    expect(rule).toContain("not in a turn Conveno started");
    const { client, host } = make();
    expect((await agy.hook("Stop", stopOf(), { client, hostPid: 8100 })).stdout).toBe("");
    expect(host).toHaveBeenCalledTimes(1);
    // The woken turn: the daemon's wake runs, so the session is live.
    const live = { ...me, deliveryTier: "live", status: "busy" };
    (client as unknown as Record<string, unknown>)["session.bind"] = async () => ({
      session: live,
    });
    for (const event of ["PreInvocation", "Stop"]) {
      const out = await agy.hook(event, stopOf(), { client, hostPid: 8100 });
      expect(out.stdout).not.toContain("agy-relay");
    }
  });

  it("ends the turn after the relay was handed over, once, and counts that turn as completed", async () => {
    const { askedMarker } = await import("@conveno/core");
    await askedMarker("agy-relay-handed").markAsked(CONV);
    const { client, turnEnd } = make();
    const pre = await agy.hook(
      "PreInvocation",
      { conversationId: CONV },
      { client, hostPid: 8100 },
    );
    expect(JSON.parse(pre.stdout)).toEqual({ terminationBehavior: "terminate" });
    const again = await agy.hook(
      "PreInvocation",
      { conversationId: CONV },
      { client, hostPid: 8100 },
    );
    expect(again.stdout).not.toContain("terminate");
    await agy.hook("Stop", stopOf({ terminationReason: "TERMINAL_CUSTOM_HOOK" }), {
      client,
      hostPid: 8100,
    });
    expect(turnEnd.mock.calls[0]?.[0]).toMatchObject({ outcome: "completed" });
    // Another hook's terminate is not Conveno's: the turn failed.
    await agy.hook("Stop", stopOf({ terminationReason: "TERMINAL_CUSTOM_HOOK" }), {
      client,
      hostPid: 8100,
    });
    expect(turnEnd.mock.calls[1]?.[0]).toMatchObject({ outcome: "failed" });
  });
});

describe("answerFromTranscript", () => {
  const row = (o: object) => JSON.stringify(o);
  it("takes the last model response with text and no tool call", () => {
    const t = [
      row({ source: "USER_EXPLICIT", type: "USER_INPUT", content: "build it" }),
      row({ source: "MODEL", type: "PLANNER_RESPONSE", tool_calls: [{ name: "x" }] }),
      row({ source: "MODEL", type: "GENERIC", content: "tool output" }),
      row({ source: "MODEL", type: "PLANNER_RESPONSE", content: "Built it." }),
    ].join("\n");
    expect(answerFromTranscript(t)).toBe("Built it.");
  });
  it("finds none while the turn's answer is not written yet", () => {
    const t = [
      row({ source: "MODEL", type: "PLANNER_RESPONSE", content: "old answer" }),
      row({ source: "USER_EXPLICIT", type: "USER_INPUT", content: "next" }),
    ].join("\n");
    expect(answerFromTranscript(t)).toBeNull();
    expect(answerFromTranscript("")).toBeNull();
  });
});

describe("antigravity doctor note", () => {
  it("says a new window wakes only after its first message", async () => {
    const note = await agy.wakeNote?.({} as never, {} as never);
    expect(note).toContain("first message");
  });
});
