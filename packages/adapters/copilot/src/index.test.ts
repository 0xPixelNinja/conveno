import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AdapterEnv,
  type ConfigChange,
  type ConvenoClient,
  formatHookContext,
} from "@conveno/core";
import { type Message, newMessageId, newSessionId } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import copilotDefault, { copilotAdapter } from "./index.js";

let home: string;

const textMessage = (text: string, over: { urgent?: boolean } = {}): Message =>
  ({
    kind: "text",
    body: { text },
    id: newMessageId(),
    from: newSessionId(),
    to: "orchestrator",
    urgent: over.urgent ?? false,
    createdAt: "2026-11-27T14:02:11.000Z",
    fromName: "codex@api-2",
    fromCli: "codex",
  }) as Message;

const sess = (name: string) => ({ id: newSessionId(), name });

// What `copilot --version` prints, with its full stop after the number.
const VERSION_OUTPUT = "GitHub Copilot CLI 1.0.117.\nRun 'copilot update' to check for updates.\n";

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: VERSION_OUTPUT }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});

const mcpPath = () => join(home, ".copilot", "mcp-config.json");
const hooksPath = () => join(home, ".copilot", "hooks", "conveno.json");
const settingsPath = () => join(home, ".copilot", "settings.json");
const extensionPath = () => join(home, ".copilot", "extensions", "conveno", "extension.mjs");
const markerPath = () => join(home, ".copilot", "extensions", "conveno", "set-experimental");

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function apply(changes: ConfigChange[]) {
  for (const c of changes) {
    if (c.deleteFile) {
      await rm(c.path, { force: true });
      continue;
    }
    await mkdir(dirname(c.path), { recursive: true });
    await writeFile(c.path, c.after);
  }
}

const readJson = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const at = (changes: ConfigChange[], path: string) => changes.find((c) => c.path === path);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-copilot-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("metadata", () => {
  it("is exported by name and as default", () => {
    expect(copilotDefault).toBe(copilotAdapter);
    expect(copilotAdapter.cli).toBe("copilot");
    expect(copilotAdapter.displayName).toBe("GitHub Copilot CLI");
    expect(copilotAdapter.deliveryTier).toBe("next_turn");
  });
});

describe("detect", () => {
  it("reports the version without the full stop Copilot prints after it", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: VERSION_OUTPUT }));
    const d = await copilotAdapter.detect(env({ exec }));
    expect(exec).toHaveBeenCalledWith("copilot", ["--version"]);
    expect(d).toMatchObject({ installed: true, version: "1.0.117", binary: "copilot" });
    expect(d.configPaths).toEqual([mcpPath(), hooksPath(), settingsPath(), extensionPath()]);
  });

  it("keeps a pre-release suffix", async () => {
    const d = await copilotAdapter.detect(
      env({ exec: async () => ({ code: 0, stdout: "GitHub Copilot CLI 1.1.0-rc.2\n" }) }),
    );
    expect(d.version).toBe("1.1.0-rc.2");
  });

  it("reports not installed when exec fails or exits non-zero", async () => {
    const thrown = await copilotAdapter.detect(
      env({
        exec: async () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(thrown.installed).toBe(false);
    const nonZero = await copilotAdapter.detect(
      env({ exec: async () => ({ code: 1, stdout: "" }) }),
    );
    expect(nonZero.installed).toBe(false);
  });

  it("honors COPILOT_HOME", async () => {
    const d = await copilotAdapter.detect(env({ env: { COPILOT_HOME: join(home, "alt") } }));
    expect(d.configPaths).toEqual([
      join(home, "alt", "mcp-config.json"),
      join(home, "alt", "hooks", "conveno.json"),
      join(home, "alt", "settings.json"),
      join(home, "alt", "extensions", "conveno", "extension.mjs"),
    ]);
  });
});

describe("plan", () => {
  it("creates both files from nothing, in the shape `copilot mcp add` writes", async () => {
    const changes = await copilotAdapter.plan(env());
    expect(changes.map((c) => c.path)).toEqual([
      mcpPath(),
      hooksPath(),
      extensionPath(),
      settingsPath(),
      markerPath(),
    ]);
    const [mcp, hooks] = changes as [ConfigChange, ConfigChange];
    expect(mcp.before).toBeNull();
    expect(mcp.viaCommand).toEqual([
      "copilot",
      "mcp",
      "add",
      "conveno",
      "--",
      "conveno",
      "mcp",
      "--cli",
      "copilot",
    ]);
    expect(JSON.parse(mcp.after)).toEqual({
      mcpServers: {
        conveno: {
          tools: ["*"],
          type: "local",
          command: "conveno",
          args: ["mcp", "--cli", "copilot"],
        },
      },
    });
    expect(hooks.before).toBeNull();
    const entry = (event: string) => ({
      type: "command",
      bash: `conveno hook copilot ${event}`,
      powershell: `conveno hook copilot ${event}`,
      timeoutSec: 5,
    });
    expect(JSON.parse(hooks.after)).toEqual({
      version: 1,
      hooks: {
        sessionStart: [entry("sessionStart")],
        userPromptSubmitted: [entry("userPromptSubmitted")],
        preToolUse: [entry("preToolUse")],
        postToolUse: [entry("postToolUse")],
        agentStop: [entry("agentStop")],
      },
    });
  });

  it("treats a blank existing file as empty", async () => {
    await put(mcpPath(), "  \n");
    expect(at(await copilotAdapter.plan(env()), mcpPath())?.before).toBe("  \n");
  });

  it("reads mcp-config.json as JSONC and keeps its comments, servers and layout", async () => {
    const text = `{\n  // my servers\n  "mcpServers": {\n    "context7": { "type": "local", "command": "npx", "args": ["-y", "c7"], "tools": ["*"], },\n  },\n}\n`;
    await put(mcpPath(), text);
    const mcp = at(await copilotAdapter.plan(env()), mcpPath()) as ConfigChange;
    expect(mcp.after).toContain("// my servers");
    expect(mcp.after).toContain(
      '"context7": { "type": "local", "command": "npx", "args": ["-y", "c7"], "tools": ["*"], },',
    );
    expect(mcp.after).toContain('"conveno"');
  });

  it("keeps other hooks in our file, and other events", async () => {
    await put(
      hooksPath(),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [{ type: "command", bash: "./mine.sh" }],
            sessionEnd: [{ type: "command", bash: "./check.sh", matcher: "bash" }],
          },
        },
        null,
        "\t",
      ),
    );
    const hk = at(await copilotAdapter.plan(env()), hooksPath()) as ConfigChange;
    expect(hk.after).toContain('\n\t"hooks"');
    const j = JSON.parse(hk.after);
    expect(j.hooks.sessionEnd).toHaveLength(1);
    expect(j.hooks.sessionStart).toHaveLength(2);
    expect(j.hooks.sessionStart[0]).toEqual({ type: "command", bash: "./mine.sh" });
    expect(j.hooks.sessionStart[1].bash).toBe("conveno hook copilot sessionStart");
  });

  it("adds a version to a hooks file that has none", async () => {
    await put(hooksPath(), '{"hooks": {}}');
    const hk = at(await copilotAdapter.plan(env()), hooksPath()) as ConfigChange;
    expect(JSON.parse(hk.after).version).toBe(1);
  });

  it("is empty once installed", async () => {
    await apply(await copilotAdapter.plan(env()));
    expect(await copilotAdapter.plan(env())).toEqual([]);
  });

  it("accepts a server entry that has the same fields in another order", async () => {
    await put(
      mcpPath(),
      '{"mcpServers":{"conveno":{"args":["mcp","--cli","copilot"],"command":"conveno","type":"local","tools":["*"]}}}',
    );
    expect(at(await copilotAdapter.plan(env()), mcpPath())).toBeUndefined();
  });

  it("repairs a missing hook only for that event", async () => {
    await apply(await copilotAdapter.plan(env()));
    const j = await readJson(hooksPath());
    delete j.hooks.userPromptSubmitted;
    await put(hooksPath(), JSON.stringify(j));
    const changes = await copilotAdapter.plan(env());
    expect(changes).toHaveLength(1);
    expect(changes[0]?.description).toMatch(/userPromptSubmitted/);
    expect(changes[0]?.description).not.toMatch(/sessionStart/);
  });

  it("replaces a stale conveno command instead of duplicating it", async () => {
    await apply(await copilotAdapter.plan(env({ conveno: { command: ["/old/conveno"] } })));
    await apply(await copilotAdapter.plan(env({ conveno: { command: ["/new/conveno"] } })));
    const j = await readJson(hooksPath());
    expect(j.hooks.sessionStart).toHaveLength(1);
    expect(j.hooks.sessionStart[0].bash).toBe("/new/conveno hook copilot sessionStart");
    expect(j.hooks.userPromptSubmitted).toHaveLength(1);
    expect((await readJson(mcpPath())).mcpServers.conveno.command).toBe("/new/conveno");
  });

  it("quotes for bash and PowerShell separately, and splits node entry points", async () => {
    const e = env({ conveno: { command: ["/opt/my tools/node", "/srv/it's/cli.js"] } });
    const changes = await copilotAdapter.plan(e);
    const entry = JSON.parse((at(changes, hooksPath()) as ConfigChange).after).hooks
      .userPromptSubmitted[0];
    expect(entry.bash).toBe(
      "'/opt/my tools/node' '/srv/it'\\''s/cli.js' hook copilot userPromptSubmitted",
    );
    expect(entry.powershell).toBe(
      "& '/opt/my tools/node' '/srv/it''s/cli.js' hook copilot userPromptSubmitted",
    );
    const srv = JSON.parse((at(changes, mcpPath()) as ConfigChange).after).mcpServers.conveno;
    expect(srv.command).toBe("/opt/my tools/node");
    expect(srv.args).toEqual(["/srv/it's/cli.js", "mcp", "--cli", "copilot"]);
  });

  it("writes Windows paths with forward slashes in the hook and native paths in the MCP entry", async () => {
    const e = env({
      platform: "win32",
      conveno: {
        command: [
          "C:\\Program Files\\nodejs\\node.exe",
          "C:\\Users\\Dev User\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js",
        ],
      },
    });
    const changes = await copilotAdapter.plan(e);
    const entry = JSON.parse((at(changes, hooksPath()) as ConfigChange).after).hooks
      .sessionStart[0];
    expect(entry.powershell).toBe(
      "& 'C:/Program Files/nodejs/node.exe' 'C:/Users/Dev User/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js' hook copilot sessionStart",
    );
    expect(entry.bash).toBe(
      "'C:/Program Files/nodejs/node.exe' 'C:/Users/Dev User/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js' hook copilot sessionStart",
    );
    expect(entry.powershell).not.toContain("\\");
    const srv = JSON.parse((at(changes, mcpPath()) as ConfigChange).after).mcpServers.conveno;
    expect(srv.command).toBe("C:\\Program Files\\nodejs\\node.exe");
    await apply(changes);
    expect(await copilotAdapter.plan(e)).toEqual([]);
  });

  it("leaves a Windows command without spaces unquoted, with no call operator", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\nodejs\\node.exe", "D:\\c\\bin.js"] },
    });
    const entry = JSON.parse((at(await copilotAdapter.plan(e), hooksPath()) as ConfigChange).after)
      .hooks.sessionStart[0];
    expect(entry.powershell).toBe("C:/nodejs/node.exe D:/c/bin.js hook copilot sessionStart");
    expect(entry.bash).toBe(entry.powershell);
  });

  it("refuses malformed JSON with a clear error and leaves the file alone", async () => {
    await put(hooksPath(), '{ "hooks": { oops }');
    await expect(copilotAdapter.plan(env())).rejects.toThrow(
      /conveno\.json is not valid JSON.*Nothing was changed/s,
    );
    expect(await readFile(hooksPath(), "utf8")).toBe('{ "hooks": { oops }');
    await put(hooksPath(), "{}");
    await put(mcpPath(), "[]");
    await expect(copilotAdapter.plan(env())).rejects.toThrow(/must contain a JSON object/);
  });

  it("refuses wrongly shaped hooks or mcpServers", async () => {
    await put(hooksPath(), '{"hooks": []}');
    await expect(copilotAdapter.plan(env())).rejects.toThrow(/"hooks".*must be an object/);
    await put(hooksPath(), "{}");
    await put(mcpPath(), '{"mcpServers": 1}');
    await expect(copilotAdapter.plan(env())).rejects.toThrow(/"mcpServers".*must be an object/);
  });

  it("writes under COPILOT_HOME when it is set", async () => {
    const dir = join(home, "alt");
    const changes = await copilotAdapter.plan(env({ env: { COPILOT_HOME: dir } }));
    expect(changes.map((c) => c.path)).toEqual([
      join(dir, "mcp-config.json"),
      join(dir, "hooks", "conveno.json"),
      join(dir, "extensions", "conveno", "extension.mjs"),
      join(dir, "settings.json"),
      join(dir, "extensions", "conveno", "set-experimental"),
    ]);
  });
});

describe("byte-exact edits", () => {
  const fixtures: Record<string, { mcp: string; hooks: string }> = {
    "two-space with a final newline": {
      mcp: '{\n  "mcpServers": {\n    "other": {\n      "type": "local",\n      "command": "x"\n    }\n  }\n}\n',
      hooks:
        '{\n  "version": 1,\n  "hooks": {\n    "sessionStart": [\n      {\n        "type": "command",\n        "bash": "./a.sh"\n      }\n    ]\n  }\n}\n',
    },
    "tabs, no final newline": {
      mcp: '{\n\t"mcpServers": {\n\t\t"other": { "command": "x" }\n\t}\n}',
      hooks:
        '{\n\t"version": 1,\n\t"hooks": {\n\t\t"sessionEnd": [{ "type": "command", "bash": "./c.sh" }]\n\t}\n}',
    },
    "CRLF with comments": {
      mcp: '{\r\n  // keep me\r\n  "mcpServers": {\r\n    "other": { "command": "x" },\r\n    "second": { "command": "y" }\r\n  }\r\n}\r\n',
      hooks:
        '{\r\n  "version": 1,\r\n  // formatters\r\n  "hooks": {\r\n    "sessionStart": [{ "type": "command", "bash": "./a.sh" }]\r\n  }\r\n}\r\n',
    },
    "everything on one line": {
      mcp: '{"mcpServers":{"other":{"command":"x"}},"k":[1,2]}',
      hooks: '{"version":1,"hooks":{"userPromptSubmitted":[{"bash":"./i.sh"}],"stop":[]}}',
    },
    "empty containers": {
      mcp: '{\n  "mcpServers": {}\n}\n',
      hooks: '{\n  "version": 1\n}\n',
    },
    "an empty hooks object": {
      mcp: '{\n  "mcpServers": {}\n}\n',
      hooks: '{\n  "version": 1,\n  "hooks": {}\n}\n',
    },
    "empty lists of ours next to the user's own events": {
      mcp: '{\n  "mcpServers": {}\n}\n',
      hooks:
        '{\n  "version": 1,\n  "hooks": {\n    "sessionStart": [],\n    "userPromptSubmitted": [],\n    "agentStop": [],\n    "sessionEnd": [{ "type": "command", "bash": "./c.sh" }]\n  }\n}\n',
    },
  };

  for (const [name, f] of Object.entries(fixtures)) {
    it(`uninstall puts back every byte it did not write: ${name}`, async () => {
      await put(mcpPath(), f.mcp);
      await put(hooksPath(), f.hooks);
      await apply(await copilotAdapter.plan(env()));
      expect(await readFile(mcpPath(), "utf8")).not.toBe(f.mcp);
      expect(await readFile(hooksPath(), "utf8")).not.toBe(f.hooks);
      // The backup `conveno uninstall` keeps tells the adapter which lists were already there.
      const baseline = new Map([
        [mcpPath(), f.mcp],
        [hooksPath(), f.hooks],
        [settingsPath(), null],
      ]);
      await apply(await copilotAdapter.uninstallPlan(env(), baseline));
      expect(await readFile(mcpPath(), "utf8")).toBe(f.mcp);
      expect(await readFile(hooksPath(), "utf8")).toBe(f.hooks);
      expect(await copilotAdapter.uninstallPlan(env())).toEqual([]);
    });
  }

  it("keeps duplicate keys, escapes and line endings outside our key", async () => {
    const original =
      '{\r\n  "a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y",\r\n  "mcpServers": {"other": {"command": "x"}}\r\n}\r\n';
    await put(mcpPath(), original);
    const after = at(await copilotAdapter.plan(env()), mcpPath())?.after ?? "";
    expect(after).toContain('"a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y"');
    expect(after).not.toMatch(/[^\r]\n/);
    await writeFile(mcpPath(), after);
    const u = at(await copilotAdapter.uninstallPlan(env()), mcpPath());
    expect(u?.after).toBe(original);
  });
});

describe("uninstallPlan", () => {
  it("is empty when nothing is installed", async () => {
    expect(await copilotAdapter.uninstallPlan(env())).toEqual([]);
  });

  it("removes only what we added", async () => {
    await put(
      mcpPath(),
      JSON.stringify({ mcpServers: { other: { type: "local", command: "x" } } }, null, 2),
    );
    await put(
      hooksPath(),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [{ type: "command", bash: "./init.sh" }],
            agentStop: [{ type: "command", bash: "./notify.sh" }],
          },
        },
        null,
        2,
      ),
    );
    await apply(await copilotAdapter.plan(env()));
    const un = await copilotAdapter.uninstallPlan(env());
    expect(un.find((c) => c.path === mcpPath())?.viaCommand).toEqual([
      "copilot",
      "mcp",
      "remove",
      "conveno",
    ]);
    await apply(un);
    expect(await readJson(mcpPath())).toEqual({
      mcpServers: { other: { type: "local", command: "x" } },
    });
    expect(await readJson(hooksPath())).toEqual({
      version: 1,
      hooks: {
        sessionStart: [{ type: "command", bash: "./init.sh" }],
        agentStop: [{ type: "command", bash: "./notify.sh" }],
      },
    });
    expect(await copilotAdapter.uninstallPlan(env())).toEqual([]);
  });

  it("removes a hook whose path points at an older conveno, found by any command field", async () => {
    await put(
      hooksPath(),
      JSON.stringify({
        version: 1,
        hooks: {
          sessionStart: [
            { type: "command", command: "/old/node /old/bin.js hook copilot sessionStart" },
          ],
        },
      }),
    );
    const [c] = await copilotAdapter.uninstallPlan(env());
    expect(JSON.parse(c?.after ?? "").hooks).toBeUndefined();
  });

  it("leaves a file with only the version after install-only then uninstall", async () => {
    await apply(await copilotAdapter.plan(env()));
    await apply(await copilotAdapter.uninstallPlan(env()));
    expect(await readJson(hooksPath())).toEqual({ version: 1 });
    expect(await readJson(mcpPath())).toEqual({ mcpServers: {} });
  });
});

describe("hook preToolUse, postToolUse and Listen", () => {
  const clientWith = (over: Record<string, unknown>) =>
    ({
      "session.byHost": vi.fn(async () => ({ session: null })),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      ...over,
    }) as unknown as ConvenoClient;

  it("allows Conveno's own MCP tools and nothing else", async () => {
    const client = clientWith({});
    for (const toolName of ["conveno-send", "conveno/spawn_session"]) {
      const out = await copilotAdapter.hook("preToolUse", { toolName }, { client, hostPid: 1 });
      expect(JSON.parse(out.stdout)).toEqual({ permissionDecision: "allow" });
    }
    for (const toolName of [
      "bash",
      "other-conveno-x",
      "conveno-evil-send",
      "conveno_send",
      "mcp__conveno__send",
      undefined,
    ]) {
      const out = await copilotAdapter.hook("preToolUse", { toolName }, { client, hostPid: 1 });
      expect(out.stdout).toBe("");
    }
  });

  it("adds waiting messages after a tool without starting a turn", async () => {
    const me = sess("copilot@web");
    const messages = [textMessage("mid turn")];
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "message.deliver": vi.fn(async () => ({ messages, remaining: 0 })),
      "turn.start": vi.fn(async () => ({})),
    });
    const out = await copilotAdapter.hook("postToolUse", {}, { client, hostPid: 1 });
    expect(JSON.parse(out.stdout)).toEqual({ additionalContext: formatHookContext(messages) });
    expect(client["turn.start" as keyof ConvenoClient]).not.toHaveBeenCalled();
  });

  it("does nothing inside a nested Copilot run", async () => {
    vi.stubEnv("COPILOT_HOOK_DEPTH", "2");
    const client = clientWith({});
    const out = await copilotAdapter.hook(
      "preToolUse",
      { toolName: "conveno-x" },
      { client, hostPid: 1 },
    );
    expect(out.stdout).toBe("");
    expect(client["session.byHost"]).not.toHaveBeenCalled();
  });

  it("Listen prints the message ids on a first line, then the prompt", async () => {
    const me = sess("copilot@web");
    const m = textMessage("wake up");
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "events.subscribe": async () => ({ subscribed: [] }),
      onEvent: () => () => undefined,
      "turn.wake": async () => ({
        messages: [m],
        remaining: 0,
        orchestrator: null,
        superseded: false,
      }),
    });
    const out = await copilotAdapter.hook("Listen", {}, { client, hostPid: 1 });
    expect(out.stdout.startsWith(`#conveno-ids ${m.id}\n`)).toBe(true);
    expect(out.stdout).toContain("wake up");
  });

  it("Requeue hands the ids back to the daemon", async () => {
    const me = sess("copilot@web");
    const requeue = vi.fn(async () => ({}));
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "message.requeue": requeue,
    });
    const out = await copilotAdapter.hook("Requeue", { ids: ["a", "b"] }, { client, hostPid: 1 });
    expect(out.stdout).toBe("");
    expect(requeue).toHaveBeenCalledWith({ sessionId: me.id, ids: ["a", "b"] });
  });

  it("registers Listen as a listener event that prints nothing without a session", async () => {
    expect(copilotAdapter.listenEvents).toEqual(["Listen"]);
    const out = await copilotAdapter.hook("Listen", {}, { client: clientWith({}), hostPid: 1 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
  });
});

describe("hook", () => {
  // Input examples from `copilot help hooks` and https://docs.github.com/en/copilot/reference/hooks-configuration
  const sessionStartInput = {
    sessionId: "0e5eab60-2854-4260-b369-50bd8b50fc29",
    timestamp: 1796045870409,
    cwd: "/work",
    source: "new",
    initialPrompt: "say hi",
  };
  const promptInput = {
    sessionId: "0e5eab60-2854-4260-b369-50bd8b50fc29",
    timestamp: 1796045870417,
    cwd: "/work",
    prompt: "say hi",
  };

  const clientWith = (over: Record<string, unknown>) =>
    ({
      "session.byHost": vi.fn(async () => ({ session: null })),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      ...over,
    }) as unknown as ConvenoClient;

  it("answers with additionalContext for both events when messages exist", async () => {
    const me = sess("copilot@web");
    const messages = [textMessage("ship it"), textMessage("also this", { urgent: true })];
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "message.deliver": vi.fn(async () => ({ messages, remaining: 0 })),
    });
    for (const [event, input] of [
      ["sessionStart", sessionStartInput],
      ["userPromptSubmitted", promptInput],
    ] as const) {
      const out = await copilotAdapter.hook(event, input, { client, hostPid: 4242 });
      expect(out.exitCode).toBe(0);
      expect(JSON.parse(out.stdout)).toEqual({ additionalContext: formatHookContext(messages) });
    }
    expect(client["session.byHost"]).toHaveBeenCalledWith({ pid: 4242 });
    expect(client["message.deliver"]).toHaveBeenCalledWith({ sessionId: me.id });
  });

  it("prints nothing without a session, without messages, or on other events", async () => {
    const none = await copilotAdapter.hook("userPromptSubmitted", promptInput, {
      client: clientWith({}),
      hostPid: 1,
    });
    expect(none).toEqual({ stdout: "", exitCode: 0 });

    const me = sess("copilot@web");
    const empty = await copilotAdapter.hook("sessionStart", sessionStartInput, {
      client: clientWith({ "session.byHost": async () => ({ session: me }) }),
      hostPid: 1,
    });
    expect(empty).toEqual({ stdout: "", exitCode: 0 });

    for (const other of ["subagentStop", "postToolUse", "UserPromptSubmit", "SessionStart"]) {
      const out = await copilotAdapter.hook(other, {}, { client: clientWith({}), hostPid: 1 });
      expect(out).toEqual({ stdout: "", exitCode: 0 });
    }
  });

  it("userPromptSubmitted marks the turn started; sessionStart does not", async () => {
    const me = sess("copilot@web");
    const turnStart = vi.fn(async () => ({}));
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "turn.start": turnStart,
    });
    await copilotAdapter.hook("sessionStart", sessionStartInput, { client, hostPid: 1 });
    expect(turnStart).not.toHaveBeenCalled();
    await copilotAdapter.hook("userPromptSubmitted", promptInput, { client, hostPid: 1 });
    expect(turnStart).toHaveBeenCalledWith({ sessionId: me.id });
  });

  it("agentStop: blocks with the waiting messages, also after a block", async () => {
    const me = sess("copilot@web");
    const turnEnd = vi.fn(async () => ({
      messages: [textMessage("next task")],
      remaining: 0,
      orchestrator: null,
    }));
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "turn.end": turnEnd,
    });
    for (const active of [false, true]) {
      const out = await copilotAdapter.hook(
        "agentStop",
        { sessionId: "s", stopReason: "end_turn", stop_hook_active: active },
        { client, hostPid: 1 },
      );
      const parsed = JSON.parse(out.stdout) as { decision: string; reason: string };
      expect(parsed.decision).toBe("block");
      expect(parsed.reason).toContain("next task");
    }
    expect(turnEnd).toHaveBeenCalledWith({ sessionId: me.id, allowContinue: true });

    const nothing = await copilotAdapter.hook(
      "agentStop",
      {},
      { client: clientWith({}), hostPid: 1 },
    );
    expect(nothing).toEqual({ stdout: "", exitCode: 0 });
  });

  it("reports end-of-turn delivery but no idle wake", () => {
    expect(copilotAdapter.delivery?.({ installed: true, configPaths: [] })).toEqual({
      nextTurn: true,
      endOfTurn: true,
      idleWake: true,
    });
  });

  it("swallows client errors", async () => {
    const client = clientWith({
      "session.byHost": async () => {
        throw new Error("daemon down");
      },
    });
    const err = vi.spyOn(process.stderr, "write");
    const out = await copilotAdapter.hook("userPromptSubmitted", promptInput, {
      client,
      hostPid: 1,
    });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("change component and kind", () => {
  it("marks a first install as an addition of both parts", async () => {
    const changes = await copilotAdapter.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "add"],
      ["hooks", "add"],
      ["hooks", "add"],
      ["hooks", "update"],
      ["hooks", "add"],
    ]);
  });
  it("marks a moved conveno command as an update of both parts", async () => {
    await apply(await copilotAdapter.plan(env()));
    const changes = await copilotAdapter.plan(env({ conveno: { command: ["/new/conveno"] } }));
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "update"],
      ["hooks", "update"],
      ["hooks", "update"],
    ]);
  });
  it("marks one missing hook event of an installed pair as an update", async () => {
    await apply(await copilotAdapter.plan(env()));
    const hooks = await readJson(hooksPath());
    delete hooks.hooks.sessionStart;
    await put(hooksPath(), JSON.stringify(hooks));
    const changes = await copilotAdapter.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["hooks", "update"]]);
  });
  it("marks uninstall changes as removals", async () => {
    await apply(await copilotAdapter.plan(env()));
    const changes = await copilotAdapter.uninstallPlan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "remove"],
      ["hooks", "remove"],
      ["hooks", "remove"],
      ["hooks", "remove"],
      ["hooks", "remove"],
    ]);
  });
});

describe("extension and experimental setting", () => {
  it("installs an extension that sends idle wakes with session.send", async () => {
    const ext = at(await copilotAdapter.plan(env()), extensionPath()) as ConfigChange;
    expect(ext.after.startsWith("// conveno-extension:")).toBe(true);
    expect(ext.after).toContain("@github/copilot-sdk/extension");
    expect(ext.after).toContain('"hook", "copilot", "Listen"');
    expect(ext.after).toContain('mode: "enqueue"');
    expect(ext.after).toContain('"hook", "copilot", "Requeue"');
  });

  it("the extension strips the ids line before the prompt is sent", async () => {
    const ext = at(await copilotAdapter.plan(env()), extensionPath()) as ConfigChange;
    const fn = /const split = (\(out\) => \{[\s\S]*?\n\});/.exec(ext.after)?.[1];
    const split = new Function(`return ${fn}`)() as (o: string) => { ids: string[]; text: string };
    expect(split("#conveno-ids a,b\nhello\nthere\n")).toEqual({
      ids: ["a", "b"],
      text: "hello\nthere",
    });
    expect(split("plain")).toEqual({ ids: [], text: "plain" });
  });

  describe("extension runtime", () => {
    type Fake = {
      args: string[];
      opts: { shell?: boolean };
      stdout: { setEncoding(): void; on(e: string, f: (c: string) => void): void };
      stdin: { on(): void; end(d: string): void; written: string };
      killed: boolean;
      pid: number;
      kill(): void;
      once(e: string, f: (c?: number) => void): void;
      emit(e: string, c?: number): void;
      out(s: string): void;
    };

    const boot = async () => {
      const ext = at(await copilotAdapter.plan(env()), extensionPath()) as ConfigChange;
      const body = ext.after
        .split("\n")
        .filter((l) => !l.startsWith("import "))
        .join("\n");
      const children: Fake[] = [];
      const handlers = new Map<string, () => void>();
      const spawn = (_f: string, args: string[], opts: { shell?: boolean }) => {
        const dataH: ((c: string) => void)[] = [];
        const onceH = new Map<string, (c?: number) => void>();
        const c: Fake = {
          args,
          opts,
          pid: 100 + children.length,
          killed: false,
          stdout: { setEncoding() {}, on: (_e, f) => void dataH.push(f) },
          stdin: {
            on() {},
            written: "",
            end(d: string) {
              c.stdin.written = d;
            },
          },
          kill() {
            c.killed = true;
          },
          once: (e, f) => void onceH.set(e, f),
          emit: (e, code) => void onceH.get(e)?.(code),
          out: (s) => {
            for (const f of dataH) f(s);
          },
        };
        children.push(c);
        return c;
      };
      const send = vi.fn(async (_: unknown) => {});
      const session = {
        sessionId: "s1",
        send,
        on: (e: string, f: () => void) => void handlers.set(e, f),
      };
      const AsyncFn = Object.getPrototypeOf(async () => {}).constructor as new (
        ...a: string[]
      ) => (...a: unknown[]) => Promise<void>;
      const fn = new AsyncFn(
        "spawn",
        "existsSync",
        "readFileSync",
        "dirname",
        "join",
        "joinSession",
        "process",
        body,
      );
      const proc = { platform: "linux", env: {}, execPath: "node", once() {}, exit() {} };
      await fn(
        spawn,
        () => false,
        () => "",
        dirname,
        join,
        async () => session,
        proc,
      );
      return { children, handlers, send };
    };
    const listens = (c: Fake[]) => c.filter((x) => x.args.includes("Listen"));
    const requeues = (c: Fake[]) => c.filter((x) => x.args.includes("Requeue"));

    it("requeues the ids when a user message kills a listener that already printed them", async () => {
      const { children, handlers } = await boot();
      const l = listens(children)[0] as Fake;
      l.out("#conveno-ids a,b\nhello\n");
      handlers.get("user.message")?.();
      expect(l.killed).toBe(true);
      l.emit("close", null as unknown as number);
      await Promise.resolve();
      const r = requeues(children);
      expect(r).toHaveLength(1);
      expect(JSON.parse((r[0] as Fake).stdin.written).ids).toEqual(["a", "b"]);
    });

    it("sends the prompt when the listener finishes normally", async () => {
      const { children, send } = await boot();
      const l = listens(children)[0] as Fake;
      l.out("#conveno-ids a\nhello\n");
      l.emit("close", 0);
      await new Promise((r) => setTimeout(r, 0));
      expect(send).toHaveBeenCalledWith({ prompt: "hello", mode: "enqueue" });
      expect(requeues(children)).toHaveLength(0);
    });

    it("requeues when the listener exits non-zero after printing ids", async () => {
      const { children } = await boot();
      const l = listens(children)[0] as Fake;
      l.out("#conveno-ids z\nhi\n");
      l.emit("close", 1);
      await Promise.resolve();
      expect(JSON.parse((requeues(children)[0] as Fake).stdin.written).ids).toEqual(["z"]);
    });

    it("spawns without a shell on non-Windows", async () => {
      const { children } = await boot();
      expect(children[0]?.opts.shell).toBe(false);
    });
  });

  it("uninstall asks to remove the extensions/conveno folder once it is empty", async () => {
    await apply(await copilotAdapter.plan(env()));
    const changes = await copilotAdapter.uninstallPlan(env(), new Map([[settingsPath(), null]]));
    expect(at(changes, extensionPath())?.pruneEmptyDir).toBe(true);
    expect(at(changes, markerPath())?.pruneEmptyDir).toBe(true);
  });

  it("refuses to overwrite an extension it did not write", async () => {
    await put(extensionPath(), "export {};\n");
    await expect(copilotAdapter.plan(env())).rejects.toThrow(/not written by Conveno/);
  });

  it("sets experimental when off and notes it; install is idempotent", async () => {
    await put(settingsPath(), '{\n  "model": "x"\n}\n');
    await apply(await copilotAdapter.plan(env()));
    expect(await readJson(settingsPath())).toEqual({ model: "x", experimental: true });
    expect(await readFile(markerPath(), "utf8")).toContain("Conveno turned on");
    expect(await copilotAdapter.plan(env())).toEqual([]);
  });

  it("leaves experimental alone when the user already had it, also on uninstall", async () => {
    await put(settingsPath(), '{"experimental":true}');
    const changes = await copilotAdapter.plan(env());
    expect(at(changes, settingsPath())).toBeUndefined();
    expect(at(changes, markerPath())).toBeUndefined();
    await apply(changes);
    await apply(await copilotAdapter.uninstallPlan(env()));
    expect(await readFile(settingsPath(), "utf8")).toBe('{"experimental":true}');
    await expect(readFile(extensionPath(), "utf8")).rejects.toThrow();
  });

  it("uninstall turns experimental off only when Conveno set it, and removes both files", async () => {
    const original = '{\n  "model": "x"\n}\n';
    await put(settingsPath(), original);
    await apply(await copilotAdapter.plan(env()));
    await apply(await copilotAdapter.uninstallPlan(env(), new Map([[settingsPath(), original]])));
    expect(await readFile(settingsPath(), "utf8")).toBe(original);
    await expect(readFile(markerPath(), "utf8")).rejects.toThrow();
    await expect(readFile(extensionPath(), "utf8")).rejects.toThrow();
  });

  it("uninstall deletes a settings file that Conveno created", async () => {
    await apply(await copilotAdapter.plan(env()));
    await apply(await copilotAdapter.uninstallPlan(env(), new Map([[settingsPath(), null]])));
    await expect(readFile(settingsPath(), "utf8")).rejects.toThrow();
  });
});
