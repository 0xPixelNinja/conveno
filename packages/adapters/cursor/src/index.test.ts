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
import cursorDefault, { cursorAdapter, MCP_PERMISSION } from "./index.js";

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

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: "2026.11.22-e9042b2\n" }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});

const mcpPath = () => join(home, ".cursor", "mcp.json");
const hooksPath = () => join(home, ".cursor", "hooks.json");
const cfgPath = () => join(home, ".cursor", "cli-config.json");

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function apply(changes: ConfigChange[]) {
  for (const c of changes) {
    await mkdir(dirname(c.path), { recursive: true });
    await writeFile(c.path, c.after);
  }
}

const readJson = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const at = (changes: ConfigChange[], path: string) => changes.find((c) => c.path === path);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-cursor-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("metadata", () => {
  it("is exported by name and as default", () => {
    expect(cursorDefault).toBe(cursorAdapter);
    expect(cursorAdapter.cli).toBe("cursor");
    expect(cursorAdapter.displayName).toBe("Cursor CLI");
    expect(cursorAdapter.deliveryTier).toBe("next_turn");
  });
});

describe("detect", () => {
  it("reports the version when cursor-agent runs", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "2026.11.22-e9042b2\n" }));
    const d = await cursorAdapter.detect(env({ exec }));
    expect(exec).toHaveBeenCalledWith("cursor-agent", ["--version"]);
    expect(d).toMatchObject({
      installed: true,
      version: "2026.11.22-e9042b2",
      binary: "cursor-agent",
    });
    expect(d.configPaths).toEqual([mcpPath(), hooksPath(), cfgPath()]);
  });

  it("falls back to the short alias `agent` when its output is a Cursor version", async () => {
    const exec = vi.fn(async (cmd: string) => {
      if (cmd === "cursor-agent") throw new Error("ENOENT");
      return { code: 0, stdout: "2026.11.22-e9042b2\n" };
    });
    const d = await cursorAdapter.detect(env({ exec }));
    expect(d).toMatchObject({ installed: true, binary: "agent", version: "2026.11.22-e9042b2" });
  });

  it("does not take an unrelated `agent` program for Cursor", async () => {
    const exec = vi.fn(async (cmd: string) => {
      if (cmd === "cursor-agent") return { code: 127, stdout: "" };
      return { code: 0, stdout: "agent 3.2.1\n" };
    });
    expect((await cursorAdapter.detect(env({ exec }))).installed).toBe(false);
  });

  it("reports not installed when neither runs", async () => {
    const thrown = await cursorAdapter.detect(
      env({
        exec: async () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(thrown.installed).toBe(false);
    const nonZero = await cursorAdapter.detect(
      env({ exec: async () => ({ code: 1, stdout: "" }) }),
    );
    expect(nonZero.installed).toBe(false);
  });

  it("puts cli-config.json under CURSOR_CONFIG_DIR, and leaves mcp.json and hooks.json", async () => {
    const d = await cursorAdapter.detect(env({ env: { CURSOR_CONFIG_DIR: join(home, "alt") } }));
    expect(d.configPaths).toEqual([mcpPath(), hooksPath(), join(home, "alt", "cli-config.json")]);
  });

  it("follows XDG_CONFIG_HOME for cli-config.json on Linux only, and CURSOR_CONFIG_DIR wins", async () => {
    const xdg = join(home, "xdg");
    const linux = await cursorAdapter.detect(env({ env: { XDG_CONFIG_HOME: xdg } }));
    expect(linux.configPaths[2]).toBe(join(xdg, "cursor", "cli-config.json"));
    for (const platform of ["darwin", "win32"] as const) {
      const d = await cursorAdapter.detect(env({ platform, env: { XDG_CONFIG_HOME: xdg } }));
      expect(d.configPaths[2]).toBe(cfgPath());
    }
    const both = await cursorAdapter.detect(
      env({ env: { XDG_CONFIG_HOME: xdg, CURSOR_CONFIG_DIR: join(home, "alt") } }),
    );
    expect(both.configPaths[2]).toBe(join(home, "alt", "cli-config.json"));
  });
});

describe("plan", () => {
  it("creates all three files from nothing", async () => {
    const changes = await cursorAdapter.plan(env());
    expect(changes.map((c) => c.path)).toEqual([mcpPath(), cfgPath(), hooksPath()]);
    const [mcp, cfg, hooks] = changes as [ConfigChange, ConfigChange, ConfigChange];
    expect(mcp.before).toBeNull();
    expect(mcp.viaCommand).toBeUndefined();
    expect(JSON.parse(mcp.after)).toEqual({
      mcpServers: {
        conveno: { type: "stdio", command: "conveno", args: ["mcp", "--cli", "cursor"] },
      },
    });
    expect(cfg.before).toBeNull();
    expect(JSON.parse(cfg.after)).toEqual({
      version: 1,
      editor: { vimMode: false },
      permissions: { allow: ["Mcp(conveno:*)"], deny: [] },
    });
    expect(hooks.before).toBeNull();
    expect(JSON.parse(hooks.after)).toEqual({
      version: 1,
      hooks: {
        sessionStart: [{ command: "conveno hook cursor sessionStart", timeout: 5 }],
        postToolUse: [{ command: "conveno hook cursor postToolUse", timeout: 5 }],
        stop: [{ command: "conveno hook cursor stop", timeout: 5, loop_limit: null }],
      },
    });
    expect(hooks.after.startsWith('{\n  "version": 1')).toBe(true);
  });

  it("treats a blank existing file as empty", async () => {
    await put(mcpPath(), "  \n");
    const changes = await cursorAdapter.plan(env());
    expect(at(changes, mcpPath())?.before).toBe("  \n");
  });

  it("keeps other servers, hooks and keys; preserves indent and a missing final newline", async () => {
    await put(
      mcpPath(),
      `{\n    "mcpServers": {\n        "other": {"command": "x"}\n    },\n    "extra": 1\n}\n`,
    );
    await put(
      hooksPath(),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [{ command: "./hooks/init.sh" }],
            afterFileEdit: [{ command: "./hooks/format.sh" }],
          },
        },
        null,
        "\t",
      ),
    );
    const changes = await cursorAdapter.plan(env());
    const mcp = at(changes, mcpPath()) as ConfigChange;
    expect(mcp.after.startsWith('{\n    "mcpServers"')).toBe(true);
    expect(mcp.after.endsWith("}\n")).toBe(true);
    const m = JSON.parse(mcp.after);
    expect(m.extra).toBe(1);
    expect(m.mcpServers.other).toEqual({ command: "x" });
    expect(m.mcpServers.conveno).toBeDefined();

    const hk = at(changes, hooksPath()) as ConfigChange;
    expect(hk.after).toContain('\n\t"hooks"');
    expect(hk.after.endsWith("\n")).toBe(false);
    const j = JSON.parse(hk.after);
    expect(j.hooks.afterFileEdit).toEqual([{ command: "./hooks/format.sh" }]);
    expect(j.hooks.sessionStart).toEqual([
      { command: "./hooks/init.sh" },
      { command: "conveno hook cursor sessionStart", timeout: 5 },
    ]);
  });

  it("adds a version to a hooks file that has none", async () => {
    await put(hooksPath(), '{"hooks": {}}');
    const hk = at(await cursorAdapter.plan(env()), hooksPath()) as ConfigChange;
    expect(JSON.parse(hk.after).version).toBe(1);
  });

  it("reads comments and trailing commas, as Cursor does, and keeps them", async () => {
    const text = `{\n  // my servers\n  "mcpServers": {\n    "other": { "command": "x", },\n  },\n}\n`;
    await put(mcpPath(), text);
    const mcp = at(await cursorAdapter.plan(env()), mcpPath()) as ConfigChange;
    expect(mcp.after).toContain("// my servers");
    expect(mcp.after).toContain('"other"');
    expect(mcp.after).toContain('"conveno"');
  });

  it("is empty once installed", async () => {
    await apply(await cursorAdapter.plan(env()));
    expect(await cursorAdapter.plan(env())).toEqual([]);
  });

  it("repairs a missing hook only for that event", async () => {
    await apply(await cursorAdapter.plan(env()));
    const j = await readJson(hooksPath());
    delete j.hooks.postToolUse;
    await put(hooksPath(), JSON.stringify(j));
    const changes = await cursorAdapter.plan(env());
    expect(changes).toHaveLength(1);
    expect(changes[0]?.description).toMatch(/postToolUse/);
    expect(changes[0]?.description).not.toMatch(/sessionStart/);
  });

  it("replaces a stale conveno command instead of duplicating it", async () => {
    await apply(await cursorAdapter.plan(env({ conveno: { command: ["/old/conveno"] } })));
    await apply(await cursorAdapter.plan(env({ conveno: { command: ["/new/conveno"] } })));
    const j = await readJson(hooksPath());
    expect(j.hooks.sessionStart).toEqual([
      { command: "/new/conveno hook cursor sessionStart", timeout: 5 },
    ]);
    expect(j.hooks.postToolUse).toHaveLength(1);
    expect((await readJson(mcpPath())).mcpServers.conveno.command).toBe("/new/conveno");
  });

  it("quotes commands with spaces for a POSIX shell and splits node entry points", async () => {
    const e = env({ conveno: { command: ["/opt/my tools/node", "/srv/c li/cli.js"] } });
    const changes = await cursorAdapter.plan(e);
    const hk = JSON.parse((at(changes, hooksPath()) as ConfigChange).after);
    expect(hk.hooks.sessionStart[0].command).toBe(
      "'/opt/my tools/node' '/srv/c li/cli.js' hook cursor sessionStart",
    );
    const srv = JSON.parse((at(changes, mcpPath()) as ConfigChange).after).mcpServers.conveno;
    expect(srv.command).toBe("/opt/my tools/node");
    expect(srv.args).toEqual(["/srv/c li/cli.js", "mcp", "--cli", "cursor"]);
  });

  it("writes Windows hook commands for Git Bash: POSIX single quotes, forward slashes, no call operator", async () => {
    const e = env({
      platform: "win32",
      conveno: {
        command: [
          "C:\\Program Files\\nodejs\\node.exe",
          "C:\\Users\\Dev User\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js",
        ],
      },
    });
    const changes = await cursorAdapter.plan(e);
    const hooks = at(changes, hooksPath()) as ConfigChange;
    const command = JSON.parse(hooks.after).hooks.postToolUse[0].command;
    expect(command).toBe(
      "'C:/Program Files/nodejs/node.exe' 'C:/Users/Dev User/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js' hook cursor postToolUse",
    );
    expect(command).not.toContain("\\");
    // The MCP entry is not run through a shell and keeps native paths.
    const srv = JSON.parse((at(changes, mcpPath()) as ConfigChange).after).mcpServers.conveno;
    expect(srv.command).toBe("C:\\Program Files\\nodejs\\node.exe");
    // Installing again finds the same command and plans nothing.
    await apply(changes);
    expect(await cursorAdapter.plan(e)).toEqual([]);
  });

  it("leaves a Windows command without spaces unquoted, with no call operator", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\nodejs\\node.exe", "D:\\c\\bin.js"] },
    });
    const hk = JSON.parse((at(await cursorAdapter.plan(e), hooksPath()) as ConfigChange).after);
    expect(hk.hooks.sessionStart[0].command).toBe(
      "C:/nodejs/node.exe D:/c/bin.js hook cursor sessionStart",
    );
  });

  it("escapes a single quote in a Windows path", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\Users\\O'Neil\\node.exe", "C:\\c\\bin.js"] },
    });
    const hk = JSON.parse((at(await cursorAdapter.plan(e), hooksPath()) as ConfigChange).after);
    expect(hk.hooks.sessionStart[0].command).toBe(
      "'C:/Users/O'\\''Neil/node.exe' C:/c/bin.js hook cursor sessionStart",
    );
  });

  it("refuses malformed JSON with a clear error and leaves the file alone", async () => {
    await put(hooksPath(), '{ "hooks": { oops }');
    await expect(cursorAdapter.plan(env())).rejects.toThrow(
      /hooks\.json is not valid JSON.*Nothing was changed/s,
    );
    expect(await readFile(hooksPath(), "utf8")).toBe('{ "hooks": { oops }');
    await put(hooksPath(), "{}");
    await put(mcpPath(), "[]");
    await expect(cursorAdapter.plan(env())).rejects.toThrow(/must contain a JSON object/);
  });

  it("refuses wrongly shaped hooks, mcpServers or permissions", async () => {
    await put(hooksPath(), '{"hooks": []}');
    await expect(cursorAdapter.plan(env())).rejects.toThrow(/"hooks".*must be an object/);
    await put(hooksPath(), "{}");
    await put(mcpPath(), '{"mcpServers": 1}');
    await expect(cursorAdapter.plan(env())).rejects.toThrow(/"mcpServers".*must be an object/);
    await put(mcpPath(), "{}");
    await put(cfgPath(), '{"permissions": []}');
    await expect(cursorAdapter.plan(env())).rejects.toThrow(/"permissions".*must be an object/);
    await put(cfgPath(), '{"permissions": {"allow": "x"}}');
    await expect(cursorAdapter.plan(env())).rejects.toThrow(
      /"permissions.allow".*must be an array/,
    );
  });
});

describe("tool permission in cli-config.json", () => {
  it("appends to an existing allow list and keeps every other setting", async () => {
    const text = `{\n  "version": 1,\n  "editor": { "vimMode": true },\n  "permissions": {\n    "allow": [\n      "Shell(ls)"\n    ],\n    "deny": []\n  },\n  "model": { "modelId": "auto" }\n}\n`;
    await put(cfgPath(), text);
    const cfg = at(await cursorAdapter.plan(env()), cfgPath()) as ConfigChange;
    expect(cfg.kind).toBe("add");
    expect(cfg.component).toBe("mcp");
    expect(JSON.parse(cfg.after)).toEqual({
      version: 1,
      editor: { vimMode: true },
      permissions: { allow: ["Shell(ls)", MCP_PERMISSION], deny: [] },
      model: { modelId: "auto" },
    });
    expect(cfg.after).toContain('"model": { "modelId": "auto" }');
  });

  it("adds an allow list when permissions has none, and permissions when the file has none", async () => {
    await put(cfgPath(), '{"version": 1, "permissions": {"deny": ["Shell(rm)"]}}');
    const a = at(await cursorAdapter.plan(env()), cfgPath()) as ConfigChange;
    expect(JSON.parse(a.after).permissions).toEqual({
      deny: ["Shell(rm)"],
      allow: [MCP_PERMISSION],
    });
    await put(cfgPath(), '{"version": 1}');
    const b = at(await cursorAdapter.plan(env()), cfgPath()) as ConfigChange;
    expect(JSON.parse(b.after).permissions).toEqual({ allow: [MCP_PERMISSION], deny: [] });
  });

  it("plans nothing when the rule is there, and does not add it twice", async () => {
    await put(cfgPath(), `{"permissions": {"allow": ["${MCP_PERMISSION}"], "deny": []}}`);
    const changes = await cursorAdapter.plan(env());
    expect(at(changes, cfgPath())).toBeUndefined();
  });

  it("writes to CURSOR_CONFIG_DIR when it is set", async () => {
    const dir = join(home, "alt");
    const changes = await cursorAdapter.plan(env({ env: { CURSOR_CONFIG_DIR: dir } }));
    expect(changes.map((c) => c.path)).toEqual([
      mcpPath(),
      join(dir, "cli-config.json"),
      hooksPath(),
    ]);
  });
});

describe("byte-exact edits", () => {
  const original =
    '{\r\n  "a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y",\r\n  "mcpServers": {"other": {"command": "x"}}\r\n}\r\n';

  it("keeps duplicate keys, escapes and line endings outside our key", async () => {
    await put(mcpPath(), original);
    const c = at(await cursorAdapter.plan(env()), mcpPath());
    const after = c?.after ?? "";
    expect(after).toContain('"a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y"');
    expect(after).not.toMatch(/[^\r]\n/);
    expect(JSON.parse(after).mcpServers.conveno.command).toBe("conveno");
    await writeFile(mcpPath(), after);
    const u = at(await cursorAdapter.uninstallPlan(env()), mcpPath());
    expect(JSON.parse(u?.after ?? "").mcpServers).toEqual({ other: { command: "x" } });
    expect(u?.after).toContain('"a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y"');
  });

  const fixtures: Record<string, { mcp: string; cfg: string; hooks: string }> = {
    "two-space with a final newline": {
      mcp: '{\n  "mcpServers": {\n    "other": {\n      "command": "x"\n    }\n  }\n}\n',
      cfg: '{\n  "version": 1,\n  "permissions": {\n    "allow": [\n      "Shell(ls)"\n    ],\n    "deny": []\n  }\n}\n',
      hooks:
        '{\n  "version": 1,\n  "hooks": {\n    "afterFileEdit": [\n      {\n        "command": "./f.sh"\n      }\n    ]\n  }\n}\n',
    },
    "tabs, no final newline": {
      mcp: '{\n\t"mcpServers": {\n\t\t"other": {\n\t\t\t"command": "x"\n\t\t}\n\t}\n}',
      cfg: '{\n\t"version": 1,\n\t"permissions": { "allow": ["Shell(ls)", "Read(src/**)"], "deny": [] }\n}',
      hooks: '{\n\t"version": 1,\n\t"hooks": {\n\t\t"stop": [{ "command": "./s.sh" }]\n\t}\n}',
    },
    "everything on one line": {
      mcp: '{"mcpServers":{"other":{"command":"x"}},"k":[1,2]}',
      cfg: '{"version":1,"permissions":{"allow":["Shell(ls)"],"deny":[]}}',
      hooks: '{"version":1,"hooks":{"sessionStart":[{"command":"./i.sh"}],"stop":[]}}',
    },
    "empty containers and no hooks key": {
      mcp: '{\n  "mcpServers": {}\n}\n',
      cfg: '{\n  "version": 1,\n  "permissions": {\n    "allow": [],\n    "deny": []\n  }\n}\n',
      hooks: '{\n  "version": 1\n}\n',
    },
    "an empty hooks object": {
      mcp: '{\n  "mcpServers": {}\n}\n',
      cfg: '{\n  "version": 1,\n  "permissions": {\n    "allow": [],\n    "deny": []\n  }\n}\n',
      hooks: '{\n  "version": 1,\n  "hooks": {}\n}\n',
    },
    "empty lists of ours next to the user's own events": {
      mcp: '{\n  "mcpServers": {}\n}\n',
      cfg: '{\n  "version": 1,\n  "permissions": {\n    "allow": [],\n    "deny": []\n  }\n}\n',
      hooks:
        '{\n  "version": 1,\n  "hooks": {\n    "sessionStart": [],\n    "postToolUse": [],\n    "stop": [],\n    "afterFileEdit": [{ "command": "./f.sh" }]\n  }\n}\n',
    },
    "CRLF with comments": {
      mcp: '{\r\n  // keep me\r\n  "mcpServers": {\r\n    "other": {\r\n      "command": "x"\r\n    }\r\n  }\r\n}\r\n',
      cfg: '{\r\n  "version": 1,\r\n  // my rules\r\n  "permissions": {\r\n    "allow": ["Shell(ls)"],\r\n    "deny": []\r\n  }\r\n}\r\n',
      hooks:
        '{\r\n  "version": 1,\r\n  // formatters\r\n  "hooks": {\r\n    "afterFileEdit": [{ "command": "./f.sh" }]\r\n  }\r\n}\r\n',
    },
  };

  for (const [name, f] of Object.entries(fixtures)) {
    it(`uninstall puts back every byte it did not write: ${name}`, async () => {
      await put(mcpPath(), f.mcp);
      await put(cfgPath(), f.cfg);
      await put(hooksPath(), f.hooks);
      await apply(await cursorAdapter.plan(env()));
      expect(await readFile(mcpPath(), "utf8")).not.toBe(f.mcp);
      // The backup `conveno uninstall` keeps tells the adapter which lists were already there.
      const baseline = new Map([
        [mcpPath(), f.mcp],
        [cfgPath(), f.cfg],
        [hooksPath(), f.hooks],
      ]);
      await apply(await cursorAdapter.uninstallPlan(env(), baseline));
      expect(await readFile(mcpPath(), "utf8")).toBe(f.mcp);
      expect(await readFile(cfgPath(), "utf8")).toBe(f.cfg);
      expect(await readFile(hooksPath(), "utf8")).toBe(f.hooks);
      expect(await cursorAdapter.uninstallPlan(env())).toEqual([]);
    });
  }
});

describe("uninstallPlan with a list that was there before", () => {
  const hooksText = '{\n  "version": 1,\n  "hooks": {\n    "stop": []\n  }\n}\n';

  it("keeps the empty list when the baseline had it, and drops the lists Conveno made", async () => {
    await put(hooksPath(), hooksText);
    await apply(await cursorAdapter.plan(env()));
    const base = new Map([[hooksPath(), hooksText]]);
    await apply(await cursorAdapter.uninstallPlan(env(), base));
    expect(await readFile(hooksPath(), "utf8")).toBe(hooksText);
  });

  it("takes an emptied list for Conveno's own without a baseline", async () => {
    await put(hooksPath(), hooksText);
    await apply(await cursorAdapter.plan(env()));
    await apply(await cursorAdapter.uninstallPlan(env()));
    expect(await readJson(hooksPath())).toEqual({ version: 1 });
  });

  it("treats a baseline that says the file did not exist as no list", async () => {
    await apply(await cursorAdapter.plan(env()));
    await apply(await cursorAdapter.uninstallPlan(env(), new Map([[hooksPath(), null]])));
    expect(await readJson(hooksPath())).toEqual({ version: 1 });
  });
});

describe("uninstallPlan", () => {
  it("is empty when nothing is installed", async () => {
    expect(await cursorAdapter.uninstallPlan(env())).toEqual([]);
  });

  it("removes only what we added", async () => {
    await put(
      mcpPath(),
      JSON.stringify({ mcpServers: { other: { command: "x" } }, keep: true }, null, 2),
    );
    await put(
      cfgPath(),
      JSON.stringify({ version: 1, permissions: { allow: ["Shell(ls)"], deny: [] } }, null, 2),
    );
    await put(
      hooksPath(),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [{ command: "./init.sh" }],
            stop: [{ command: "./notify.sh" }],
          },
        },
        null,
        2,
      ),
    );
    await apply(await cursorAdapter.plan(env()));
    const un = await cursorAdapter.uninstallPlan(env());
    expect(un.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "remove"],
      ["mcp", "remove"],
      ["hooks", "remove"],
    ]);
    await apply(un);
    expect(await readJson(mcpPath())).toEqual({
      mcpServers: { other: { command: "x" } },
      keep: true,
    });
    expect(await readJson(cfgPath())).toEqual({
      version: 1,
      permissions: { allow: ["Shell(ls)"], deny: [] },
    });
    expect(await readJson(hooksPath())).toEqual({
      version: 1,
      hooks: { sessionStart: [{ command: "./init.sh" }], stop: [{ command: "./notify.sh" }] },
    });
    expect(await cursorAdapter.uninstallPlan(env())).toEqual([]);
  });

  it("removes a hook whose path points at an older conveno", async () => {
    await put(
      hooksPath(),
      JSON.stringify({
        version: 1,
        hooks: {
          postToolUse: [{ command: "'/old dir/node' '/old dir/bin.js' hook cursor postToolUse" }],
        },
      }),
    );
    const [c] = await cursorAdapter.uninstallPlan(env());
    expect(JSON.parse(c?.after ?? "").hooks).toBeUndefined();
  });

  it("drops an empty hooks key after install-only then uninstall", async () => {
    await apply(await cursorAdapter.plan(env()));
    await apply(await cursorAdapter.uninstallPlan(env()));
    expect(await readJson(hooksPath())).toEqual({ version: 1 });
    expect(await readJson(mcpPath())).toEqual({ mcpServers: {} });
    expect(await readJson(cfgPath())).toEqual({
      version: 1,
      editor: { vimMode: false },
      permissions: { allow: [], deny: [] },
    });
  });
});

describe("hook", () => {
  // Input examples copied from https://cursor.com/docs/hooks (common schema, sessionStart, postToolUse)
  const base = {
    conversation_id: "conv-1",
    generation_id: "gen-1",
    model: "claude-opus-4-7-thinking-max",
    hook_event_name: "sessionStart",
    cursor_version: "1.7.2",
    workspace_roots: ["/project"],
    user_email: null,
    transcript_path: null,
  };
  const sessionStartInput = {
    ...base,
    session_id: "conv-1",
    is_background_agent: false,
    composer_mode: "agent",
  };
  const postToolInput = {
    ...base,
    hook_event_name: "postToolUse",
    tool_name: "Shell",
    tool_input: { command: "npm test" },
    tool_output: '{"exitCode":0,"stdout":"All tests passed"}',
    tool_use_id: "abc123",
    cwd: "/project",
    duration: 5432,
  };

  const clientWith = (over: Record<string, unknown>) =>
    ({
      "session.byHost": vi.fn(async () => ({ session: null })),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      ...over,
    }) as unknown as ConvenoClient;

  it("answers with additional_context for both events when messages exist", async () => {
    const me = sess("cursor@web");
    const messages = [textMessage("ship it"), textMessage("also this", { urgent: true })];
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "message.deliver": vi.fn(async () => ({ messages, remaining: 0 })),
    });
    for (const [event, input] of [
      ["sessionStart", sessionStartInput],
      ["postToolUse", postToolInput],
    ] as const) {
      const out = await cursorAdapter.hook(event, input, { client, hostPid: 4242 });
      expect(out.exitCode).toBe(0);
      expect(JSON.parse(out.stdout)).toEqual({ additional_context: formatHookContext(messages) });
    }
    expect(client["session.byHost"]).toHaveBeenCalledWith({ pid: 4242 });
    expect(client["message.deliver"]).toHaveBeenCalledWith({ sessionId: me.id });
  });

  it("records the hook's conversation_id as the session's native id, once", async () => {
    const me = sess("cursor@web");
    const setNative = vi.fn(async () => ({ session: me }));
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "session.setNative": setNative,
    });
    await cursorAdapter.hook("postToolUse", postToolInput, { client, hostPid: 4242 });
    expect(setNative).toHaveBeenCalledWith({ sessionId: me.id, nativeId: "conv-1" });
    // The lookup stays by process: a new chat's first hook holds an id the daemon has not seen.
    expect(client["session.byHost"]).toHaveBeenCalledWith({ pid: 4242 });

    // Already recorded: no second call.
    setNative.mockClear();
    const known = clientWith({
      "session.byHost": vi.fn(async () => ({ session: { ...me, nativeId: "conv-1" } })),
      "session.setNative": setNative,
    });
    await cursorAdapter.hook("postToolUse", postToolInput, { client: known, hostPid: 4242 });
    expect(setNative).not.toHaveBeenCalled();

    // A failing daemon call never breaks the hook.
    const broken = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "session.setNative": async () => {
        throw new Error("old daemon");
      },
    });
    expect(
      await cursorAdapter.hook("postToolUse", postToolInput, { client: broken, hostPid: 4242 }),
    ).toEqual({ stdout: "", exitCode: 0 });
  });

  it("prints nothing without a session, without messages, or on other events", async () => {
    const none = await cursorAdapter.hook("postToolUse", postToolInput, {
      client: clientWith({}),
      hostPid: 1,
    });
    expect(none).toEqual({ stdout: "", exitCode: 0 });

    const me = sess("cursor@web");
    const empty = await cursorAdapter.hook("sessionStart", sessionStartInput, {
      client: clientWith({ "session.byHost": async () => ({ session: me }) }),
      hostPid: 1,
    });
    expect(empty).toEqual({ stdout: "", exitCode: 0 });

    for (const other of ["beforeSubmitPrompt", "afterFileEdit", "SessionStart"]) {
      const out = await cursorAdapter.hook(other, {}, { client: clientWith({}), hostPid: 1 });
      expect(out).toEqual({ stdout: "", exitCode: 0 });
    }
  });

  it("stop: continues with followup_message only after a completed turn", async () => {
    const me = sess("cursor@web");
    const messages = [textMessage("next task")];
    const turnEnd = vi.fn(async (p: { allowContinue: boolean }) => ({
      messages: p.allowContinue ? messages : [],
      remaining: 0,
      orchestrator: null,
    }));
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "turn.end": turnEnd,
    });
    const out = await cursorAdapter.hook(
      "stop",
      { ...base, hook_event_name: "stop", status: "completed", loop_count: 3 },
      { client, hostPid: 1 },
    );
    const followup = JSON.parse(out.stdout).followup_message as string;
    expect(followup).toContain("next task");
    expect(turnEnd).toHaveBeenLastCalledWith({ sessionId: me.id, allowContinue: true });

    for (const status of ["aborted", "error"]) {
      const stopped = await cursorAdapter.hook(
        "stop",
        { ...base, hook_event_name: "stop", status, loop_count: 0 },
        { client, hostPid: 1 },
      );
      expect(stopped).toEqual({ stdout: "", exitCode: 0 });
      expect(turnEnd).toHaveBeenLastCalledWith({ sessionId: me.id, allowContinue: false });
    }
  });

  it("stop: prints nothing when nothing is handed over or the daemon is down", async () => {
    const me = sess("cursor@web");
    const idle = await cursorAdapter.hook(
      "stop",
      { status: "completed" },
      {
        client: clientWith({
          "session.byHost": async () => ({ session: me }),
          "turn.end": async () => ({
            messages: [],
            remaining: 2,
            orchestrator: null,
          }),
        }),
        hostPid: 1,
      },
    );
    expect(idle).toEqual({ stdout: "", exitCode: 0 });
    const down = await cursorAdapter.hook(
      "stop",
      { status: "completed" },
      { client: clientWith({}), hostPid: 1 },
    );
    expect(down).toEqual({ stdout: "", exitCode: 0 });
  });

  it("reports end-of-turn delivery but no idle wake", () => {
    expect(cursorAdapter.delivery?.({ installed: true, configPaths: [] })).toEqual({
      nextTurn: true,
      endOfTurn: true,
      idleWake: false,
    });
  });

  it("swallows client errors", async () => {
    const client = clientWith({
      "session.byHost": async () => {
        throw new Error("daemon down");
      },
    });
    const err = vi.spyOn(process.stderr, "write");
    const out = await cursorAdapter.hook("postToolUse", postToolInput, { client, hostPid: 1 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("change component and kind", () => {
  it("marks a first install as an addition of both parts", async () => {
    const changes = await cursorAdapter.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "add"],
      ["mcp", "add"],
      ["hooks", "add"],
    ]);
  });
  it("marks a moved conveno command as an update of the server and the hooks", async () => {
    await apply(await cursorAdapter.plan(env()));
    const changes = await cursorAdapter.plan(env({ conveno: { command: ["/new/conveno"] } }));
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "update"],
      ["hooks", "update"],
    ]);
  });
  it("marks one missing hook event of an installed pair as an update", async () => {
    await apply(await cursorAdapter.plan(env()));
    const hooks = await readJson(hooksPath());
    delete hooks.hooks.sessionStart;
    await put(hooksPath(), JSON.stringify(hooks));
    const changes = await cursorAdapter.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["hooks", "update"]]);
  });
  it("marks uninstall changes as removals", async () => {
    await apply(await cursorAdapter.plan(env()));
    const changes = await cursorAdapter.uninstallPlan(env());
    expect(changes.every((c) => c.kind === "remove")).toBe(true);
  });
});
