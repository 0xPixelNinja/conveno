import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AdapterEnv, ConfigChange, ConvenoClient } from "@conveno/core";
import { parse } from "@decimalturn/toml-patch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import grokDefault, {
  grokAdapter as grok,
  turnReport,
  usesAgentHost,
  WATCHER_REQUEST,
  watcherRequest,
} from "./index.js";

interface Doc {
  mcp_servers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
  permission: { rules: Record<string, unknown>[] };
}

let home: string;

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: "grok 1.0.92 (b06756fd6256)\n" }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});

const cfg = () => join(home, ".grok", "config.toml");
const hooksFile = () => join(home, ".grok", "hooks", "conveno.json");
const rulesFile = () => join(home, ".grok", "rules", "conveno.md");
const stopGroup = (command = "conveno hook grok Stop") => ({
  hooks: [{ type: "command", command, timeout: 5 }],
});
const toolGroup = (command = "conveno hook grok PostToolUse") => stopGroup(command);
/** Every group the install writes, with `conveno` replaced by `bin` when given. */
const allHooks = (bin = "conveno") => ({
  Stop: [stopGroup(`${bin} hook grok Stop`)],
  PostToolUse: [toolGroup(`${bin} hook grok PostToolUse`)],
  UserPromptSubmit: [stopGroup(`${bin} hook grok UserPromptSubmit`)],
  StopFailure: [stopGroup(`${bin} hook grok StopFailure`)],
  StopCancelled: [stopGroup(`${bin} hook grok StopCancelled`)],
  Notification: [{ matcher: IDLE_MATCHER, ...stopGroup(`${bin} hook grok Notification`) }],
  SessionStart: [stopGroup(`${bin} hook grok SessionStart`)],
  SessionEnd: [stopGroup(`${bin} hook grok SessionEnd`)],
  PreToolUse: [{ matcher: "ask_user_question", ...stopGroup(`${bin} hook grok PreToolUse`) }],
});
const IDLE_MATCHER = "idle_prompt|permission_prompt|elicitation_dialog";
const WATCH_RULE = { action: "allow", tool: "bash", pattern: "conveno watch *" };
const MCP_RULE = { action: "allow", tool: "mcp", pattern: "conveno__*" };
const at = (changes: ConfigChange[], path: string) =>
  changes.find((c) => c.path === path) as ConfigChange;
const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function apply(changes: ConfigChange[]) {
  for (const c of changes) {
    if (c.deleteFile) {
      await rm(c.path);
      continue;
    }
    await mkdir(dirname(c.path), { recursive: true });
    await writeFile(c.path, c.after);
  }
}

const read = (p: string) => readFile(p, "utf8");
const toml = async (p = cfg()) => parse(await read(p)) as Doc;
const readJson = async (p: string) => JSON.parse(await read(p));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-grok-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/** What Conveno passes to its MCP server outside Windows. */
const grokVar = (name: string): string => `\${${name}:-}`;
const SERVER_ENV = {
  XDG_RUNTIME_DIR: grokVar("XDG_RUNTIME_DIR"),
  XDG_DATA_HOME: grokVar("XDG_DATA_HOME"),
};

/** The need text of the first `set` call; the mock is typed with no arguments. */
const firstNeedText = (set: { mock: { calls: unknown[] } }): string | undefined =>
  (set.mock.calls[0] as unknown as [{ need: { text: string } }] | undefined)?.[0].need.text;

describe("metadata", () => {
  it("is exported by name and as default; the next turn is reached through the inbox", async () => {
    expect(grokDefault).toBe(grok);
    expect(grok.cli).toBe("grok");
    expect(grok.deliveryTier).toBe("inbox");
    for (const event of ["SessionStart", "PreToolUse"]) {
      expect(await grok.hook(event, {}, {} as never)).toEqual({ stdout: "", exitCode: 0 });
    }
  });

  it("reports end-of-turn delivery and the idle wake through the watcher: no next-turn hook", () => {
    expect(grok.delivery?.({ installed: true, configPaths: [] })).toEqual({
      nextTurn: false,
      endOfTurn: true,
      idleWake: true,
    });
  });
});

describe("detect", () => {
  it("reports the version when grok runs", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "grok 1.0.92 (b06756fd6256)\n" }));
    const d = await grok.detect(env({ exec }));
    expect(exec).toHaveBeenCalledWith("grok", ["--version"]);
    expect(d).toMatchObject({ installed: true, version: "1.0.92", binary: "grok" });
    expect(d.configPaths).toEqual([cfg()]);
  });

  it("reports Grok 2 with its own version, not the public one", async () => {
    const exec = vi.fn(async () => ({
      code: 0,
      stdout: "grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]\n",
    }));
    expect(await grok.detect(env({ exec }))).toMatchObject({
      installed: true,
      version: "2.0.13",
      binary: "grok",
    });
  });

  it("falls back to cursor-agent only when it prints [unified]", async () => {
    const withCursor = (out: string) =>
      vi.fn(async (bin: string) =>
        bin === "grok" ? { code: 127, stdout: "" } : { code: 0, stdout: out },
      );
    const ok = await grok.detect(
      env({ exec: withCursor("grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]\n") }),
    );
    expect(ok).toMatchObject({ installed: true, version: "2.0.13", binary: "cursor-agent" });
    const real = await grok.detect(env({ exec: withCursor("2026.01.02-abcdef\n") }));
    expect(real.installed).toBe(false);
  });

  it("looks at nothing else: the hook file is one Conveno writes", async () => {
    expect((await grok.detect(env())).configPaths).not.toContain(hooksFile());
  });

  it("reports not installed when exec fails or exits non-zero", async () => {
    const thrown = await grok.detect(
      env({
        exec: async () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(thrown.installed).toBe(false);
    expect(
      (await grok.detect(env({ exec: async () => ({ code: 2, stdout: "" }) }))).installed,
    ).toBe(false);
  });

  it("honors GROK_HOME", async () => {
    const d = await grok.detect(env({ env: { GROK_HOME: join(home, "alt") } }));
    expect(d.configPaths).toEqual([join(home, "alt", "config.toml")]);
    const changes = await grok.plan(env({ env: { GROK_HOME: join(home, "alt") } }));
    expect(changes.map((c) => c.path)).toEqual([
      join(home, "alt", "config.toml"),
      join(home, "alt", "hooks", "conveno.json"),
      join(home, "alt", "rules", "conveno.md"),
    ]);
  });
});

describe("plan", () => {
  it("creates the config and the hook file from nothing", async () => {
    const changes = await grok.plan(env());
    expect(changes.map((c) => c.path)).toEqual([cfg(), hooksFile(), rulesFile()]);
    const c = at(changes, cfg());
    expect(c).toMatchObject({ component: "mcp", kind: "add", path: cfg(), before: null });
    expect(c?.after).toBe(
      [
        "[mcp_servers.conveno]",
        'command = "conveno"',
        'args = ["mcp", "--cli", "grok"]',
        `env = { XDG_RUNTIME_DIR = "${grokVar("XDG_RUNTIME_DIR")}", XDG_DATA_HOME = "${grokVar("XDG_DATA_HOME")}" }`,
        "",
        "[[permission.rules]]",
        'action = "allow"',
        'tool = "mcp"',
        'pattern = "conveno__*"',
        "",
        "[[permission.rules]]",
        'action = "allow"',
        'tool = "bash"',
        'pattern = "conveno watch *"',
        "",
      ].join("\n"),
    );
    const h = at(changes, hooksFile());
    expect(h).toMatchObject({ component: "hooks", kind: "add", before: null });
    expect(h.deleteFile).toBeUndefined();
    expect(JSON.parse(h.after)).toEqual({ hooks: allHooks() });
    const r = at(changes, rulesFile());
    expect(r).toMatchObject({ component: "hooks", kind: "add", before: null });
    expect(r.after.startsWith("<!-- Written by Conveno.")).toBe(true);
    expect(r.after).toContain("`Shell` tool once");
    expect(r.after).toContain("`monitor` tool, call it with `persistent` true");
    expect(r.after).toContain("`block_until_ms` 0");
    expect(r.after).toContain("notify_on_output");
    expect(r.after).toContain(String.raw`"pattern": "^\\[conveno\\].*"`);
    expect(r.after).toContain("`conveno watch <your session name>`");
    expect(r.after).toContain("unless its last line says not to start it again");
    expect(r.after).toContain("The user's request always comes first");
    expect(r.after).toContain("A refusal is never a reason to stop");
  });

  it("appends to an existing file without touching a byte of it", async () => {
    const original =
      '# my grok\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "o"\n\n[[permission.rules]]\naction = "deny"\ntool = "bash"\npattern = "rm *"\n';
    await put(cfg(), original);
    const c = at(await grok.plan(env()), cfg());
    expect(c?.after.startsWith(original)).toBe(true);
    const t = parse(c?.after ?? "") as Doc;
    expect(t.mcp_servers.other?.command).toBe("o");
    expect(t.permission.rules).toHaveLength(3);
    expect(t.permission.rules[0]?.action).toBe("deny");
  });

  it("is empty once installed", async () => {
    await apply(await grok.plan(env()));
    expect(await grok.plan(env())).toEqual([]);
  });

  it("adds only the missing rule", async () => {
    await put(
      cfg(),
      '[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "grok"]\n',
    );
    const changes = await grok.plan(env());
    const c = at(changes, cfg());
    expect(c?.kind).toBe("update");
    const t = parse(c?.after ?? "") as Doc;
    expect(t.permission.rules).toEqual([MCP_RULE, WATCH_RULE]);
    expect((c?.after.match(/\[mcp_servers\.conveno\]/g) ?? []).length).toBe(1);
  });

  it("adds only the watch rule to a config from before the watcher", async () => {
    await put(
      cfg(),
      '[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "grok"]\n\n[[permission.rules]]\naction = "allow"\ntool = "mcp"\npattern = "conveno__*"\n',
    );
    const t = parse(at(await grok.plan(env()), cfg()).after) as Doc;
    expect(t.permission.rules).toEqual([MCP_RULE, WATCH_RULE]);
  });

  it("allows exactly this conveno's watch command, with Windows paths written with forward slashes", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\Dev\\bin.js"] },
    });
    await apply(await grok.plan(e));
    expect((await toml()).permission.rules).toContainEqual({
      action: "allow",
      tool: "bash",
      pattern: "C:/Program Files/nodejs/node.exe C:/Users/Dev/bin.js watch *",
    });
    expect(await read(rulesFile())).toContain(
      '"C:/Program Files/nodejs/node.exe" C:/Users/Dev/bin.js watch <your session name>',
    );
  });

  it("matches the exact monitor command a Windows npm install ran, and the plain form", async () => {
    // Grok matches the parsed words of each command joined by single spaces, quotes removed
    // (permission-rules policy/bash_commands.rs:73-82; shell_access.rs:910-939 dequotes).
    const grokWords = (cmd: string): string =>
      Array.from(cmd.matchAll(/"([^"]*)"|(\S+)/g))
        .map((m) => m[1] ?? m[2])
        .join(" ");
    const globRe = (p: string): RegExp =>
      new RegExp(`^${p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    const win = env({
      platform: "win32",
      conveno: {
        command: [
          "C:\\Program Files\\nodejs\\node.exe",
          "C:\\Users\\conveno\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist-grokfix\\bin.js",
        ],
      },
    });
    await apply(await grok.plan(win));
    const winRule = String((await toml()).permission.rules.find((r) => r.tool === "bash")?.pattern);
    const ran =
      '"C:/Program Files/nodejs/node.exe" C:/Users/conveno/AppData/Roaming/npm/node_modules/@conveno/cli/dist-grokfix/bin.js watch grok@conveno-real-gks-15d1156d-1';
    expect(globRe(winRule).test(grokWords(ran))).toBe(true);
    expect(globRe(winRule).test(grokWords(`${ran.split(" watch ")[0]} status`))).toBe(false);
    // The rules text tells the agent to run exactly this command shape.
    expect(await read(rulesFile())).toContain(
      `${ran.split(" watch ")[0]} watch <your session name>`,
    );

    await put(cfg(), "");
    await apply(await grok.plan(env()));
    const plain = String((await toml()).permission.rules.find((r) => r.tool === "bash")?.pattern);
    expect(globRe(plain).test(grokWords("conveno watch grok@web-1"))).toBe(true);
    expect(globRe(plain).test(grokWords("conveno hook grok Stop"))).toBe(false);
  });

  it("replaces the narrower rule of an earlier build, and uninstall removes it", async () => {
    const narrow = {
      action: "allow",
      tool: "bash",
      pattern: "/new/conveno watch [a-z0-9]*",
    };
    await put(
      cfg(),
      `[[permission.rules]]\naction = "allow"\ntool = "bash"\npattern = ${JSON.stringify(narrow.pattern)}\n`,
    );
    await apply(await grok.plan(env({ conveno: { command: ["/new/conveno"] } })));
    expect((await toml()).permission.rules).toEqual([
      MCP_RULE,
      { action: "allow", tool: "bash", pattern: "/new/conveno watch *" },
    ]);
    await put(
      cfg(),
      `[[permission.rules]]\naction = "allow"\ntool = "bash"\npattern = ${JSON.stringify(narrow.pattern)}\n`,
    );
    await apply(await grok.uninstallPlan(env({ conveno: { command: ["/new/conveno"] } })));
    expect((await toml()).permission).toBeUndefined();
  });

  it("replaces a stale conveno command instead of duplicating it", async () => {
    await apply(await grok.plan(env({ conveno: { command: ["/old/conveno"] } })));
    await apply(await grok.plan(env({ conveno: { command: ["/new/conveno"] } })));
    const t = await toml();
    expect(t.mcp_servers.conveno).toEqual({
      command: "/new/conveno",
      args: ["mcp", "--cli", "grok"],
      env: SERVER_ENV,
    });
    expect(t.permission.rules).toEqual([
      MCP_RULE,
      { action: "allow", tool: "bash", pattern: "/new/conveno watch *" },
    ]);
  });

  it("splits a node entry point into command and args", async () => {
    const e = env({ conveno: { command: ["/opt/my node/node", "/c/cli.js"] } });
    await apply(await grok.plan(e));
    expect((await toml()).mcp_servers.conveno).toEqual({
      command: "/opt/my node/node",
      args: ["/c/cli.js", "mcp", "--cli", "grok"],
      env: SERVER_ENV,
    });
    expect(await grok.plan(e)).toEqual([]);
  });

  it("passes the socket and data folder variables to the server, which Grok 2 starts without them", async () => {
    // An install from before this change has no env table: it is updated.
    await put(
      cfg(),
      '[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "grok"]\n',
    );
    const c = at(await grok.plan(env()), cfg());
    expect(c).toMatchObject({ component: "mcp", kind: "update" });
    await apply(await grok.plan(env()));
    expect((await toml()).mcp_servers.conveno?.env).toEqual(SERVER_ENV);
    expect(await grok.plan(env())).toEqual([]);
  });

  it("writes no env table on Windows", async () => {
    const e = env({ platform: "win32" });
    await apply(await grok.plan(e));
    expect((await toml()).mcp_servers.conveno?.env).toBeUndefined();
    expect(await grok.plan(e)).toEqual([]);
  });

  it("writes Windows paths as TOML escapes and keeps CRLF", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\Dev User\\bin.js"] },
    });
    await put(cfg(), 'model = "x"\r\n');
    const c = at(await grok.plan(e), cfg());
    expect(c?.after.startsWith('model = "x"\r\n\r\n[mcp_servers.conveno]\r\n')).toBe(true);
    expect(c?.after).not.toMatch(/[^\r]\n/);
    expect(c?.after).toContain('command = "C:\\\\Program Files\\\\nodejs\\\\node.exe"');
    await apply(await grok.plan(e));
    expect((await toml()).mcp_servers.conveno?.args[0]).toBe("C:\\Users\\Dev User\\bin.js");
    expect(await grok.plan(e)).toEqual([]);
  });

  it("falls back to a patch when permission rules are written inline", async () => {
    await put(cfg(), '[permission]\nrules = [\n  { action = "ask", tool = "edit" },\n]\n');
    const c = at(await grok.plan(env()), cfg());
    const t = parse(c?.after ?? "") as Doc;
    expect(t.permission.rules).toEqual([{ action: "ask", tool: "edit" }, MCP_RULE, WATCH_RULE]);
  });

  it("refuses malformed TOML and leaves the file alone", async () => {
    await put(cfg(), "model = = oops\n");
    await expect(grok.plan(env())).rejects.toThrow(/Cannot parse .*config\.toml as TOML/);
    expect(await read(cfg())).toBe("model = = oops\n");
    await expect(grok.uninstallPlan(env())).rejects.toThrow(/Cannot parse/);
  });
});

describe("launcher", () => {
  const path = () => join(home, "data", "bin", "conveno");
  const shown = "/data/conveno/bin/conveno";
  const withLauncher = (onPath: boolean, at = path()) =>
    env({
      conveno: {
        command: ["/n/node", "/b/bin.js"],
        launcher: {
          path: at,
          text: "#!/bin/sh\n# Written by Conveno.\nexec x\n",
          onPath,
          cmdShim: false,
        },
      },
    });

  it("tells a background helper never to start a watcher", async () => {
    const changes = await grok.plan(withLauncher(false, shown));
    const rules = at(changes, rulesFile()).after;
    expect(rules).toMatch(/background helper/);
    expect(rules).toMatch(/never start a watcher/);
    expect(rules).toContain("CONVENO_ACP_WORKER");
  });

  it("runs and allows the launcher, not node, and says to start it silently", async () => {
    const changes = await grok.plan(withLauncher(false, shown));
    expect(at(changes, shown).kind).toBe("add");
    const rules = at(changes, rulesFile()).after;
    expect(rules).toContain(`\`${shown} watch <your session name>\``);
    expect(rules).not.toContain("/n/node");
    expect(rules).toMatch(/silently/);
    const doc = parse(at(changes, cfg()).after) as Doc;
    expect(doc.permission.rules).toContainEqual({
      action: "allow",
      tool: "bash",
      pattern: `${shown} watch *`,
    });
  });

  it("keeps plain conveno when the PATH one is this install, and writes no launcher", async () => {
    const changes = await grok.plan(withLauncher(true));
    expect(changes.some((c) => c.path === path())).toBe(false);
    expect(at(changes, rulesFile()).after).toContain("`conveno watch <your session name>`");
  });

  it("uninstall removes the launcher and the rule an earlier version wrote for node", async () => {
    const e = withLauncher(false);
    await apply(await grok.plan(e));
    await put(
      cfg(),
      `${await read(cfg())}\n[[permission.rules]]\naction = "allow"\ntool = "bash"\npattern = "/n/node /b/bin.js watch *"\n`,
    );
    await apply(await grok.uninstallPlan(e));
    expect(await exists(path())).toBe(false);
    expect((await toml()).permission?.rules ?? []).toEqual([]);
  });
});

describe("uninstallPlan", () => {
  it("is empty when nothing is installed or the file is missing", async () => {
    expect(await grok.uninstallPlan(env())).toEqual([]);
    await put(cfg(), 'model = "x"\n');
    expect(await grok.uninstallPlan(env())).toEqual([]);
  });

  it("gives back every byte after install then uninstall", async () => {
    const originals = [
      '# my grok\nmodel = "x"\n',
      '[mcp_servers.other]\ncommand = "o"\n\n[permission]\nallow = ["Read"]\n',
      '[[permission.rules]]\naction = "deny"\ntool = "bash"\npattern = "rm *"\n',
      'model = "x"\r\n',
    ];
    for (const original of originals) {
      await put(cfg(), original);
      await apply(await grok.plan(env()));
      await apply(await grok.uninstallPlan(env()));
      expect(await read(cfg())).toBe(original);
    }
  });

  it("leaves an empty file when only our entries were there", async () => {
    await apply(await grok.plan(env()));
    await apply(await grok.uninstallPlan(env()));
    expect(await read(cfg())).toBe("");
    expect(await exists(hooksFile())).toBe(false);
    expect(await grok.uninstallPlan(env())).toEqual([]);
  });

  it("keeps a permission rule that only looks like ours", async () => {
    await put(
      cfg(),
      '[[permission.rules]]\naction = "allow"\ntool = "mcp"\npattern = "conveno__*"\nnote = "mine"\n',
    );
    await apply([at(await grok.plan(env()), cfg())]);
    await apply(await grok.uninstallPlan(env()));
    expect((await toml()).permission.rules).toEqual([
      { action: "allow", tool: "mcp", pattern: "conveno__*", note: "mine" },
    ]);
  });

  it("keeps a user's own bash rule that ends in ' watch *' when uninstalling", async () => {
    const mine = { action: "allow", tool: "bash", pattern: "/home/me/conveno-tools watch *" };
    await put(
      cfg(),
      `[[permission.rules]]\naction = "allow"\ntool = "bash"\npattern = ${JSON.stringify(mine.pattern)}\n`,
    );
    await apply([at(await grok.plan(env()), cfg())]);
    await apply(await grok.uninstallPlan(env()));
    expect((await toml()).permission.rules).toEqual([mine]);
  });

  it("keeps a user's rule for another conveno path, and removes this one's narrower rule", async () => {
    const other = { action: "allow", tool: "bash", pattern: "/other/conveno watch *" };
    const legacy = { action: "allow", tool: "bash", pattern: "conveno watch [a-z0-9]*" };
    await put(
      cfg(),
      `[[permission.rules]]\naction = "allow"\ntool = "bash"\npattern = ${JSON.stringify(other.pattern)}\n\n[[permission.rules]]\naction = "allow"\ntool = "bash"\npattern = ${JSON.stringify(legacy.pattern)}\n`,
    );
    await apply(await grok.uninstallPlan(env()));
    expect((await toml()).permission.rules).toEqual([other]);
  });

  it("removes only our table, with its subtables, when the user added keys", async () => {
    await put(
      cfg(),
      '[mcp_servers.conveno]\ncommand = "x"\n\n[mcp_servers.conveno.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "o"\n',
    );
    await apply(await grok.uninstallPlan(env()));
    expect(await toml()).toEqual({ mcp_servers: { other: { command: "o" } } });
  });
});

describe("change component and kind", () => {
  it("marks install, move and uninstall", async () => {
    expect((await grok.plan(env())).map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "add"],
      ["hooks", "add"],
      ["hooks", "add"],
    ]);
    await apply(await grok.plan(env()));
    expect(
      (await grok.plan(env({ conveno: { command: ["/new"] } }))).map((c) => [c.component, c.kind]),
    ).toEqual([
      ["mcp", "update"],
      ["hooks", "update"],
      ["hooks", "update"],
    ]);
    expect((await grok.uninstallPlan(env())).map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "remove"],
      ["hooks", "remove"],
      ["hooks", "remove"],
    ]);
  });
});

describe("the Stop hook file", () => {
  it("is installed once, in the file Grok loads from $GROK_HOME/hooks", async () => {
    await apply(await grok.plan(env()));
    expect(await readJson(hooksFile())).toEqual({ hooks: allHooks() });
    expect(await grok.plan(env())).toEqual([]);
  });

  it("has a matcher only on Notification and the question hook, because Grok ignores one on Stop and UserPromptSubmit", async () => {
    await apply(await grok.plan(env()));
    const { hooks } = await readJson(hooksFile());
    const want: Record<string, string> = {
      Notification: IDLE_MATCHER,
      PreToolUse: "ask_user_question",
    };
    for (const event of Object.keys(hooks)) {
      expect(hooks[event][0].matcher).toBe(want[event]);
    }
  });

  it("registers the busy and idle events of the Grok hooks guide, the conversation start and end, and the tool hook", async () => {
    await apply(await grok.plan(env()));
    expect(Object.keys((await readJson(hooksFile())).hooks).sort()).toEqual(
      [
        "Notification",
        "PostToolUse",
        "PreToolUse",
        "SessionEnd",
        "SessionStart",
        "Stop",
        "StopCancelled",
        "StopFailure",
        "UserPromptSubmit",
      ].sort(),
    );
  });

  it("installs the hook alone when the config is already done, and the reverse", async () => {
    await apply(await grok.plan(env()));
    await rm(hooksFile());
    expect((await grok.plan(env())).map((c) => c.path)).toEqual([hooksFile()]);
    await apply(await grok.plan(env()));
    await put(cfg(), "");
    expect((await grok.plan(env())).map((c) => c.path)).toEqual([cfg()]);
  });

  it("replaces a stale conveno path instead of adding a second group", async () => {
    await apply(await grok.plan(env({ conveno: { command: ["/old/conveno"] } })));
    await apply(await grok.plan(env({ conveno: { command: ["/new/conveno"] } })));
    expect(await readJson(hooksFile())).toEqual({ hooks: allHooks("/new/conveno") });
  });

  it("quotes a command with spaces, and writes Windows paths with forward slashes", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\dev\\bin.js"] },
    });
    await apply(await grok.plan(e));
    expect((await readJson(hooksFile())).hooks.Stop[0].hooks[0].command).toBe(
      '"C:/Program Files/nodejs/node.exe" C:/Users/dev/bin.js hook grok Stop',
    );
    expect(await grok.plan(e)).toEqual([]);
  });

  it("keeps the user's other hooks in the same file", async () => {
    const mine =
      '{\n  "hooks": {\n    "PreToolUse": [{ "hooks": [{ "type": "command", "command": "x.sh" }] }],\n    "Stop": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }]\n  }\n}\n';
    await put(hooksFile(), mine);
    await apply(await grok.plan(env()));
    const j = await readJson(hooksFile());
    expect(j.hooks.PreToolUse).toHaveLength(2);
    expect(j.hooks.PreToolUse[0].hooks[0].command).toBe("x.sh");
    expect(j.hooks.Stop).toHaveLength(2);
    expect(j.hooks.Stop[0].hooks[0].command).toBe("mine.sh");
    await apply(await grok.uninstallPlan(env(), new Map([[hooksFile(), mine]])));
    expect(await read(hooksFile())).toBe(mine);
  });

  it("refuses a file of the wrong shape and leaves it alone", async () => {
    await put(hooksFile(), '{"hooks": []}');
    await expect(grok.plan(env())).rejects.toThrow(/"hooks" in .*conveno\.json must be an object/);
    await put(hooksFile(), '{"hooks": {"Stop": {}}}');
    await expect(grok.plan(env())).rejects.toThrow(/"hooks.Stop" .* must be a list/);
    await put(hooksFile(), "{oops");
    await expect(grok.plan(env())).rejects.toThrow(/not valid JSON/);
    expect(await read(hooksFile())).toBe("{oops");
  });

  it("is deleted on uninstall when it only held our hook and did not exist before", async () => {
    await apply(await grok.plan(env()));
    const un = at(await grok.uninstallPlan(env()), hooksFile());
    expect(un).toMatchObject({ component: "hooks", kind: "remove", deleteFile: true, after: "" });
    await apply(await grok.uninstallPlan(env()));
    expect(await exists(hooksFile())).toBe(false);
    expect(await grok.uninstallPlan(env())).toEqual([]);
    // A baseline that says it did not exist gives the same.
    await apply(await grok.plan(env()));
    expect(
      at(await grok.uninstallPlan(env(), new Map([[hooksFile(), null]])), hooksFile()).deleteFile,
    ).toBe(true);
  });

  it("is kept when it existed before: our group goes, an empty list that was there stays", async () => {
    const before = '{\n  "hooks": {\n    "Stop": []\n  }\n}\n';
    await put(hooksFile(), before);
    await apply(await grok.plan(env()));
    expect((await readJson(hooksFile())).hooks.Stop).toHaveLength(1);
    await apply(await grok.uninstallPlan(env(), new Map([[hooksFile(), before]])));
    expect(await read(hooksFile())).toBe(before);
  });

  it("without a baseline an emptied list in a file with more in it is taken as ours", async () => {
    await put(hooksFile(), '{\n  "hooks": {\n    "Stop": []\n  },\n  "note": 1\n}\n');
    await apply(await grok.plan(env()));
    await apply(await grok.uninstallPlan(env()));
    expect(await readJson(hooksFile())).toEqual({ hooks: {}, note: 1 });
  });

  it("leaves the user's own group in the list alone on uninstall", async () => {
    await put(
      hooksFile(),
      '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"mine.sh"}]}]}}',
    );
    await apply(await grok.plan(env()));
    await apply(await grok.uninstallPlan(env()));
    expect(await read(hooksFile())).toBe(
      '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"mine.sh"}]}]}}',
    );
  });

  it("gives every file back byte for byte, with and without a hook file before", async () => {
    const original = 'model = "x"\r\n';
    await put(cfg(), original);
    await apply(await grok.plan(env()));
    await apply(await grok.uninstallPlan(env()));
    expect(await read(cfg())).toBe(original);
    expect(await exists(hooksFile())).toBe(false);
  });
});

// Windows reads a command line through WSH or PowerShell, which is slow on CI runners.
describe("Stop hook", { timeout: 30_000 }, () => {
  const sessionId = "ses_grok1";
  const me = { id: sessionId, name: "grok@web", cli: "grok" };
  const message = (text: string) => ({
    kind: "text",
    body: { text },
    id: "msg_1",
    from: "ses_other",
    to: sessionId,
    urgent: false,
    createdAt: "2026-11-27T14:02:11.000Z",
    fromName: "codex@api-2",
    fromCli: "codex",
  });
  const stopInput = {
    hookEventName: "stop",
    hook_event_name: "Stop",
    sessionId: "g1",
    stopHookActive: false,
    lastAssistantMessage: "done",
    reason: "end_turn",
  };
  const setup = (session: unknown = me) => {
    const turnEnd = vi.fn(async (p: { allowContinue: boolean }) => ({
      messages: p.allowContinue ? [message("next task")] : [],
      remaining: 0,
      orchestrator: null,
    }));
    const client = {
      "session.byHost": vi.fn(async () => ({ session })),
      "session.bind": vi.fn(async () => ({ session })),
      "turn.end": turnEnd,
    } as unknown as ConvenoClient;
    return { client, turnEnd };
  };

  it("blocks the stop with the waiting messages after a genuine turn end", async () => {
    const { client, turnEnd } = setup();
    const out = await grok.hook("Stop", stopInput, { client, hostPid: 7, cli: "grok" });
    expect(out.exitCode).toBe(0);
    const printed = JSON.parse(out.stdout);
    expect(printed).toEqual({
      hookSpecificOutput: {
        hookEventName: "Stop",
        additionalContext: expect.stringContaining("next task"),
      },
    });
    // Grok's own session id: a Stop reaches the conversation the window is in, and never moves it.
    expect(client["session.bind"]).toHaveBeenCalledWith({
      cli: "grok",
      nativeId: "g1",
      hostPid: 7,
      turnStart: false,
    });
    expect(turnEnd).toHaveBeenLastCalledWith({
      sessionId,
      allowContinue: true,
      outcome: "completed",
      finalText: "done",
    });
  });

  it("continues while stopHookActive is set: Grok has no idle wake, and caps the chain at 8", async () => {
    const { client } = setup();
    const out = await grok.hook(
      "Stop",
      { ...stopInput, stopHookActive: true },
      { client, hostPid: 7, cli: "grok" },
    );
    expect(JSON.parse(out.stdout).hookSpecificOutput.hookEventName).toBe("Stop");
  });

  it("only records the session-end fire, whose answer Grok ignores", async () => {
    for (const reason of ["channel_closed", "shutdown"]) {
      const { client, turnEnd } = setup();
      const out = await grok.hook(
        "Stop",
        { ...stopInput, reason },
        { client, hostPid: 7, cli: "grok" },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(turnEnd).toHaveBeenLastCalledWith({ sessionId, allowContinue: false });
    }
  });

  it("works without the optional payload fields", async () => {
    const { client } = setup();
    const out = await grok.hook("Stop", {}, { client, hostPid: 7, cli: "grok" });
    expect(JSON.parse(out.stdout).hookSpecificOutput.hookEventName).toBe("Stop");
  });

  it("prints nothing when nothing is handed over, there is no session, or the daemon is down", async () => {
    const idle = {
      "session.byHost": async () => ({ session: { ...me, deliveryTier: "live" } }),
      "turn.end": async () => ({
        messages: [],
        remaining: 3,
        orchestrator: null,
      }),
    } as unknown as ConvenoClient;
    const down = {
      "session.byHost": async () => {
        throw new Error("daemon down");
      },
    } as unknown as ConvenoClient;
    const none = { "session.byHost": async () => ({ session: null }) } as unknown as ConvenoClient;
    for (const client of [idle, down, none]) {
      expect(await grok.hook("Stop", stopInput, { client, hostPid: 7, cli: "grok" })).toEqual({
        stdout: "",
        exitCode: 0,
      });
    }
  });

  it("leaves a session of another CLI alone: Claude's hooks also run inside Grok", async () => {
    const { client, turnEnd } = setup({ ...me, cli: "claude" });
    const out = await grok.hook("Stop", stopInput, { client, hostPid: 7, cli: "grok" });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(turnEnd).not.toHaveBeenCalled();
  });

  it("ignores events it does not use", async () => {
    const { client, turnEnd } = setup();
    for (const event of ["SubagentStop", "stop", "PreToolUse"]) {
      expect(await grok.hook(event, stopInput, { client, hostPid: 7, cli: "grok" })).toEqual({
        stdout: "",
        exitCode: 0,
      });
    }
    expect(turnEnd).not.toHaveBeenCalled();
  });
});

describe("the watcher request at the end of a turn", { timeout: 30_000 }, () => {
  const sessionId = "ses_grok1";
  const base = { id: sessionId, name: "grok@web", cli: "grok" };
  const stopInput = { reason: "end_turn", stopHookActive: false, backgroundTasks: [] };
  // Real processes: the hook reads the host's command line from the OS, so the test starts one.
  const children: ChildProcess[] = [];
  const host = async (...args: string[]): Promise<number> => {
    const c = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "--", ...args], {
      stdio: "ignore",
    });
    children.push(c);
    await new Promise((r) => setTimeout(r, 100));
    return c.pid as number;
  };
  let pid: number;
  const saved = {
    xdg: process.env.XDG_DATA_HOME,
    local: process.env.LOCALAPPDATA,
    home: process.env.HOME,
  };
  beforeEach(async () => {
    // macOS keeps the data dir under $HOME and ignores XDG, so point all three at the temp home.
    process.env.XDG_DATA_HOME = join(home, "data");
    process.env.LOCALAPPDATA = join(home, "data");
    process.env.HOME = home;
    pid = await host("--interactive");
  });
  afterEach(() => {
    for (const c of children.splice(0)) c.kill();
    if (saved.xdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = saved.xdg;
    if (saved.local === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = saved.local;
    if (saved.home === undefined) delete process.env.HOME;
    else process.env.HOME = saved.home;
  });
  const setup = (session: Record<string, unknown>) => {
    const turnEnd = vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null }));
    const client = {
      "session.byHost": async () => ({ session }),
      "turn.end": turnEnd,
    } as unknown as ConvenoClient;
    return { client, turnEnd };
  };
  const run = (client: ConvenoClient, input: unknown) =>
    grok.hook("Stop", input, { client, hostPid: pid, cli: "grok" });
  const asked = (out: { stdout: string }) =>
    out.stdout !== "" &&
    JSON.parse(out.stdout).hookSpecificOutput.additionalContext.includes(WATCHER_REQUEST);

  it("asks once when no watcher is connected, in the same output that continues the turn", async () => {
    const { client, turnEnd } = setup({ ...base, deliveryTier: "inbox" });
    const out = await run(client, stopInput);
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "Stop", additionalContext: WATCHER_REQUEST },
    });
    expect(turnEnd).toHaveBeenCalledWith({ sessionId, allowContinue: true, outcome: "completed" });
  });

  it("does not ask when the session has a connected watcher", async () => {
    const { client } = setup({ ...base, deliveryTier: "live" });
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
  });

  it("does not ask in a one-shot run (grok -p): nobody is there to wake", async () => {
    for (const flag of ["-p", "--print", "--prompt-file"]) {
      const { client, turnEnd } = setup({ ...base, deliveryTier: "inbox" });
      pid = await host(flag, "do it");
      expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
      expect(turnEnd).toHaveBeenCalled();
    }
  });

  it("does not ask when the host's command line cannot be read", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    pid = 2_000_000_000;
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
  });

  it("asks at most once per session: a second turn end, even a new hook process, stays quiet", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    expect(asked(await run(client, stopInput))).toBe(true);
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
    // Another session is asked on its own.
    const other = setup({ ...base, id: "ses_grok2", deliveryTier: "inbox" });
    expect(asked(await run(other.client, stopInput))).toBe(true);
  });

  it("an ask that came with waiting messages does not use up the one ask", async () => {
    let waiting = true;
    const client = {
      "session.byHost": async () => ({ session: { ...base, deliveryTier: "inbox" } }),
      "turn.end": vi.fn(async () => {
        const messages = waiting
          ? [
              {
                kind: "text",
                body: { text: "do this" },
                id: "msg_1",
                from: "ses_other",
                to: sessionId,
                urgent: false,
                createdAt: "2026-11-27T14:02:11.000Z",
                fromName: "codex@api-2",
                fromCli: "codex",
              },
            ]
          : [];
        waiting = false;
        return { messages, remaining: 0, orchestrator: null };
      }),
    } as unknown as ConvenoClient;
    // Messages continue the turn on their own: no ask beside them, and no command-line read.
    const first = await run(client, stopInput);
    expect(first.stdout).toContain("do this");
    expect(asked(first)).toBe(false);
    // The next quiet turn end asks, on its own, and that one counts.
    expect(asked(await run(client, stopInput))).toBe(true);
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
  });

  it("keeps the session busy when the ask continues the turn", async () => {
    const turnStart = vi.fn(async () => ({}));
    const client = {
      "session.byHost": async () => ({ session: { ...base, deliveryTier: "inbox" } }),
      "turn.end": vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null })),
      "turn.start": turnStart,
    } as unknown as ConvenoClient;
    expect(asked(await run(client, stopInput))).toBe(true);
    expect(turnStart).toHaveBeenCalledWith({ sessionId: base.id });
    // A turn end with nothing to ask stays idle.
    turnStart.mockClear();
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
    expect(turnStart).not.toHaveBeenCalled();
  });

  it("past its deadline the ask is dropped, so it is not marked asked or busy", async () => {
    const turnStart = vi.fn(async () => ({}));
    const client = {
      "session.byHost": async () => ({ session: { ...base, deliveryTier: "inbox" } }),
      "turn.end": vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null })),
      "turn.start": turnStart,
    } as unknown as ConvenoClient;
    const late = await grok.hook("Stop", stopInput, {
      client,
      hostPid: pid,
      cli: "grok",
      deadline: Date.now() - 1,
    });
    expect(late).toEqual({ stdout: "", exitCode: 0 });
    expect(turnStart).not.toHaveBeenCalled();
    // The ask was not used up: the next turn end in time asks.
    expect(asked(await run(client, stopInput))).toBe(true);
  });

  it("does not use up the one ask on a stop where it did not ask", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    expect(await run(client, { ...stopInput, stopHookActive: true })).toEqual({
      stdout: "",
      exitCode: 0,
    });
    expect(asked(await run(client, stopInput))).toBe(true);
  });

  it("does not ask again in a chain the hook already continued (stopHookActive)", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    expect(await run(client, { ...stopInput, stopHookActive: true })).toEqual({
      stdout: "",
      exitCode: 0,
    });
  });

  it("does not ask for the Grok 2 payload of a running background Shell watcher", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    const tasks = [
      { id: "167552", type: "shell", status: "running", description: "Conveno messages" },
    ];
    expect(await run(client, { ...stopInput, backgroundTasks: tasks })).toEqual({
      stdout: "",
      exitCode: 0,
    });
    const noStatus = [{ id: "1", type: "shell", description: "Conveno messages" }];
    expect(await run(client, { ...stopInput, backgroundTasks: noStatus })).toEqual({
      stdout: "",
      exitCode: 0,
    });
    const done = [{ id: "1", type: "shell", status: "completed", description: "Conveno messages" }];
    expect(asked(await run(client, { ...stopInput, backgroundTasks: done }))).toBe(true);
  });

  it("does not ask when the payload shows a watch monitor, even before it has connected", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    const tasks = [
      {
        id: "t1",
        type: "monitor",
        status: "running",
        description: "node /x/cli.js watch grok@web",
      },
    ];
    expect(await run(client, { ...stopInput, backgroundTasks: tasks })).toEqual({
      stdout: "",
      exitCode: 0,
    });
    // A monitor of something else, or a shell task that mentions watch, is not ours.
    const other = [
      { id: "t2", type: "monitor", status: "running", description: "tail -f app.log" },
      { id: "t3", type: "shell", status: "running", command: "conveno watch x" },
    ];
    expect(asked(await run(client, { ...stopInput, backgroundTasks: other }))).toBe(true);
  });

  it("does not ask at the session-end fire, in a subagent, or without a session", async () => {
    const { client } = setup({ ...base, deliveryTier: "inbox" });
    for (const input of [
      { ...stopInput, reason: "shutdown" },
      { ...stopInput, subagentType: "explore" },
    ]) {
      expect(await run(client, input)).toEqual({ stdout: "", exitCode: 0 });
    }
    const none = { "session.byHost": async () => ({ session: null }) } as unknown as ConvenoClient;
    expect(await run(none, stopInput)).toEqual({ stdout: "", exitCode: 0 });
  });

  it("does not ask in another CLI's session", async () => {
    const { client } = setup({ ...base, cli: "claude", deliveryTier: "inbox" });
    expect(await run(client, stopInput)).toEqual({ stdout: "", exitCode: 0 });
  });
});

describe("busy and idle hooks", () => {
  const me = { id: "ses_grok1", name: "grok@web", cli: "grok" };
  const setup = () => {
    const turnStart = vi.fn(async () => ({ session: me }));
    const turnEnd = vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null }));
    const deliver = vi.fn(async () => ({ messages: [] }));
    const client = {
      "session.byHost": async () => ({ session: me }),
      "turn.start": turnStart,
      "turn.end": turnEnd,
      "message.deliver": deliver,
    } as unknown as ConvenoClient;
    return { client, turnStart, turnEnd, deliver };
  };
  const run = (client: ConvenoClient, event: string, input: unknown = {}) =>
    grok.hook(event, input, { client, hostPid: 7, cli: "grok" });
  const NOTHING = { stdout: "", exitCode: 0 };

  it("marks the session busy on UserPromptSubmit and takes no messages there", async () => {
    const { client, turnStart, deliver } = setup();
    expect(await run(client, "UserPromptSubmit", { promptId: "p1" })).toEqual(NOTHING);
    expect(turnStart).toHaveBeenCalledWith({ sessionId: me.id, typed: true });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("marks the session idle, handing nothing over, on a failed or cancelled turn and on idle_prompt", async () => {
    const outcomes: Record<string, object> = {
      StopFailure: { outcome: "failed", finalText: "half way" },
      StopCancelled: { outcome: "interrupted", finalText: "half way" },
      // The idle notice also says no turn runs: a stalled wake goes back to queued.
      Notification: { idle: true },
    };
    for (const event of ["StopFailure", "StopCancelled", "Notification"]) {
      const { client, turnEnd } = setup();
      expect(
        await run(client, event, { reason: "user_interrupt", lastAssistantMessage: "half way" }),
      ).toEqual(NOTHING);
      expect(turnEnd).toHaveBeenCalledTimes(1);
      expect(turnEnd).toHaveBeenCalledWith({
        sessionId: me.id,
        allowContinue: false,
        ...outcomes[event],
      });
    }
  });

  it("reads a clipped answer in full from the session's updates.jsonl", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grok-updates-"));
    const path = join(dir, "updates.jsonl");
    const line = (sessionUpdate: string, text?: string) =>
      JSON.stringify({
        method: "session/update",
        params: { update: { sessionUpdate, ...(text ? { content: { type: "text", text } } : {}) } },
      });
    await writeFile(
      path,
      [
        line("agent_message_chunk", "before"),
        line("tool_call"),
        line("agent_message_chunk", "the "),
        line("agent_message_chunk", "whole answer"),
      ].join("\n"),
    );
    const r = await turnReport(
      { lastAssistantMessage: "the … [+9 chars]", transcriptPath: path, promptId: "p1" },
      "completed",
    );
    expect(r).toEqual({ outcome: "completed", finalText: "the whole answer", nativeTurnId: "p1" });
    // Not clipped: the field is the answer.
    expect((await turnReport({ lastAssistantMessage: "short" }, "completed")).finalText).toBe(
      "short",
    );
    await rm(dir, { recursive: true, force: true });
  });

  it("skips a subagent's turns", async () => {
    for (const event of ["UserPromptSubmit", "StopFailure", "StopCancelled", "Notification"]) {
      const { client, turnStart, turnEnd } = setup();
      expect(await run(client, event, { subagentType: "explore" })).toEqual(NOTHING);
      expect(turnStart).not.toHaveBeenCalled();
      expect(turnEnd).not.toHaveBeenCalled();
    }
  });

  it("does nothing, and does not throw, with the daemon down or in another CLI's session", async () => {
    const down = {
      "session.byHost": async () => {
        throw new Error("down");
      },
    } as unknown as ConvenoClient;
    const turnStart = vi.fn();
    const other = {
      "session.byHost": async () => ({ session: { ...me, cli: "claude" } }),
      "turn.start": turnStart,
    } as unknown as ConvenoClient;
    for (const client of [down, other]) {
      for (const event of ["UserPromptSubmit", "StopFailure", "Notification"]) {
        expect(await run(client, event)).toEqual(NOTHING);
      }
    }
    expect(turnStart).not.toHaveBeenCalled();
  });
});

describe("PostToolUse hook", () => {
  const me = { id: "ses_grok1", name: "grok@web", cli: "grok" };
  const message = {
    kind: "text",
    body: { text: "look at the failing test" },
    id: "msg_1",
    from: "ses_other",
    to: me.id,
    urgent: false,
    createdAt: "2026-11-27T14:02:11.000Z",
    fromName: "codex@api-2",
    fromCli: "codex",
  };

  it("adds the waiting messages next to the tool result", async () => {
    const deliver = vi.fn(async () => ({ messages: [message] }));
    const client = {
      "session.byHost": async () => ({ session: me }),
      "message.deliver": deliver,
    } as unknown as ConvenoClient;
    const out = await grok.hook("PostToolUse", {}, { client, hostPid: 7, cli: "grok" });
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: expect.stringContaining("look at the failing test"),
      },
    });
    expect(deliver).toHaveBeenCalledWith({ sessionId: me.id });
  });

  it("delivers nothing inside a subagent", async () => {
    const deliver = vi.fn(async () => ({ messages: [message] }));
    const client = {
      "session.byHost": async () => ({ session: me }),
      "message.deliver": deliver,
    } as unknown as ConvenoClient;
    const out = await grok.hook(
      "PostToolUse",
      { subagentType: "explore" },
      { client, hostPid: 7, cli: "grok" },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("prints nothing with no messages, another CLI's session, or the daemon down", async () => {
    const none = {
      "session.byHost": async () => ({ session: me }),
      "message.deliver": async () => ({ messages: [] }),
    } as unknown as ConvenoClient;
    const other = {
      "session.byHost": async () => ({ session: { ...me, cli: "claude" } }),
      "message.deliver": vi.fn(),
    } as unknown as ConvenoClient;
    const down = {
      "session.byHost": async () => {
        throw new Error("down");
      },
    } as unknown as ConvenoClient;
    for (const client of [none, other, down]) {
      expect(await grok.hook("PostToolUse", {}, { client, hostPid: 7, cli: "grok" })).toEqual({
        stdout: "",
        exitCode: 0,
      });
    }
    expect(other["message.deliver"]).not.toHaveBeenCalled();
  });
});

describe("the wake instructions file", () => {
  it("goes on uninstall, and only when it is Conveno's", async () => {
    await apply(await grok.plan(env()));
    expect(await exists(rulesFile())).toBe(true);
    expect(await grok.plan(env())).toEqual([]);
    const un = at(await grok.uninstallPlan(env()), rulesFile());
    expect(un).toMatchObject({ component: "hooks", kind: "remove", deleteFile: true, after: "" });
    await apply(await grok.uninstallPlan(env()));
    expect(await exists(rulesFile())).toBe(false);

    await put(rulesFile(), "# my own notes\n");
    expect((await grok.uninstallPlan(env())).map((c) => c.path)).not.toContain(rulesFile());
  });

  it("is rewritten when the conveno command moves", async () => {
    await apply(await grok.plan(env({ conveno: { command: ["/old/conveno"] } })));
    const c = at(await grok.plan(env({ conveno: { command: ["/new/conveno"] } })), rulesFile());
    expect(c.kind).toBe("update");
    expect(c.after).toContain("`/new/conveno watch <your session name>`");
  });
});

describe("the Grok 2 window listener", () => {
  const grok2 = (version: string) =>
    env({
      exec: async () => ({
        code: 0,
        stdout: `grok ${version} (f5c6f2a85b5a, public 1.0.106) [unified]\n`,
      }),
    });

  it("leaves the watcher to a Conveno ask on Grok 2 from the agent host's minimum, and starts it on its own before", async () => {
    const rules = async (version: string) => at(await grok.plan(grok2(version)), rulesFile()).after;
    const modern = await rules("2.0.15");
    expect(modern).toContain("Conveno wakes this session itself");
    expect(modern).not.toContain("After you have answered the user's request");
    // The watcher steps stay, for the one message that asks for them.
    expect(modern).toContain("`conveno watch <your session name>`");
    for (const old of ["2.0.14", "1.0.106"]) {
      const text = await rules(old);
      expect(text).toContain("After you have answered the user's request");
      expect(text).not.toContain("Conveno wakes this session itself");
    }
    // No readable version: the text that works everywhere.
    const unknown = at(
      await grok.plan(env({ exec: async () => ({ code: 1, stdout: "" }) })),
      rulesFile(),
    ).after;
    expect(unknown).toContain("After you have answered the user's request");
  });

  it("uses the watcher text on Windows, where the listener cannot run, even on Grok 2.0.15 and later", async () => {
    const versioned = (platform: NodeJS.Platform) =>
      env({
        platform,
        exec: async () => ({
          code: 0,
          stdout: "grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]\n",
        }),
      });
    const win = at(await grok.plan(versioned("win32")), rulesFile()).after;
    expect(win).toContain("After you have answered the user's request");
    expect(win).not.toContain("Conveno wakes this session itself");
    const linux = at(await grok.plan(versioned("linux")), rulesFile()).after;
    expect(linux).toContain("Conveno wakes this session itself");
    expect(usesAgentHost({ platform: "win32" }, "2.0.15")).toBe(false);
    expect(usesAgentHost({ platform: "darwin" }, "2.0.15")).toBe(true);
  });

  const CONV = "2df3ac2e-d7ac-4352-808f-88f75d6a1d8f";
  const startWith = (input: unknown, start?: (args: string[]) => void) => {
    const client = {
      "session.bind": vi.fn(async () => ({ session: null })),
    } as unknown as ConvenoClient;
    return grok.hook("SessionStart", input, {
      client,
      hostPid: 7,
      cli: "grok",
      ...(start ? { startBackground: start } : {}),
    });
  };

  it("SessionStart starts the window's listener for its conversation", async () => {
    const start = vi.fn();
    expect(await startWith({ sessionId: CONV, source: "new" }, start)).toEqual({
      stdout: "",
      exitCode: 0,
    });
    expect(start).toHaveBeenCalledWith(["grok-wake", CONV]);
    await startWith({ session_id: "other-1", source: "load" }, start);
    expect(start).toHaveBeenLastCalledWith(["grok-wake", "other-1"]);
  });

  it("starts no listener for a subagent, an odd id, or where the runner cannot", async () => {
    const start = vi.fn();
    await startWith({ sessionId: CONV, subagentType: "explore" }, start);
    await startWith({ sessionId: "--rm -rf /" }, start);
    await startWith({ sessionId: `${"a".repeat(129)}` }, start);
    await startWith({}, start);
    expect(start).not.toHaveBeenCalled();
    expect(await startWith({ sessionId: CONV })).toEqual({ stdout: "", exitCode: 0 });
  });

  it("a runner that cannot start it never breaks the hook", async () => {
    const start = vi.fn(() => {
      throw new Error("spawn failed");
    });
    expect(await startWith({ sessionId: CONV }, start)).toEqual({ stdout: "", exitCode: 0 });
    expect(start).toHaveBeenCalled();
  });

  it("starts it even when the daemon is not up yet, for SessionStart only", async () => {
    const start = vi.fn();
    await grok.hookWithoutDaemon?.("SessionStart", { sessionId: CONV }, { startBackground: start });
    expect(start).toHaveBeenCalledWith(["grok-wake", CONV]);
    start.mockClear();
    await grok.hookWithoutDaemon?.("Stop", { sessionId: CONV }, { startBackground: start });
    await grok.hookWithoutDaemon?.(
      "SessionStart",
      { sessionId: CONV, subagentType: "x" },
      { startBackground: start },
    );
    await grok.hookWithoutDaemon?.("SessionStart", { sessionId: CONV }, {});
    expect(start).not.toHaveBeenCalled();
  });
});

describe("one window, many conversations", () => {
  const me = { id: "ses_grok1", name: "grok@web", cli: "grok", deliveryTier: "inbox" };
  const NOTHING = { stdout: "", exitCode: 0 };
  const clientFor = (bound: (p: { nativeId: string }) => unknown = () => me) => {
    const bind = vi.fn(async (p: { nativeId: string }) => ({ session: bound(p) }));
    const turnStart = vi.fn(async () => ({}));
    const turnEnd = vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null }));
    const deliver = vi.fn(async () => ({ messages: [] }));
    const client = {
      "session.bind": bind,
      "turn.start": turnStart,
      "turn.end": turnEnd,
      "message.deliver": deliver,
    } as unknown as ConvenoClient;
    return { client, bind, turnStart, turnEnd, deliver };
  };
  const run = (client: ConvenoClient, event: string, input: unknown) =>
    grok.hook(event, input, { client, hostPid: 7, cli: "grok" });

  it("SessionStart moves the window to the new conversation and adds nothing", async () => {
    const { client, bind, turnStart, deliver } = clientFor();
    expect(await run(client, "SessionStart", { sessionId: "y", source: "new" })).toEqual(NOTHING);
    expect(bind).toHaveBeenCalledWith({ cli: "grok", nativeId: "y", hostPid: 7, turnStart: true });
    expect(turnStart).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    // The snake_case spelling of the same input is read too.
    await run(client, "SessionStart", { session_id: "z", source: "load" });
    expect(bind).toHaveBeenLastCalledWith({
      cli: "grok",
      nativeId: "z",
      hostPid: 7,
      turnStart: true,
    });
  });

  it("a prompt moves the window and marks it busy; other events never move it", async () => {
    const { client, bind, turnStart } = clientFor();
    await run(client, "UserPromptSubmit", { sessionId: "y" });
    expect(bind).toHaveBeenLastCalledWith({
      cli: "grok",
      nativeId: "y",
      hostPid: 7,
      turnStart: true,
    });
    expect(turnStart).toHaveBeenCalledWith({ sessionId: me.id, typed: true });
    for (const event of ["PostToolUse", "Stop", "StopFailure", "StopCancelled", "Notification"]) {
      await run(client, event, { sessionId: "y" });
      expect(bind).toHaveBeenLastCalledWith({
        cli: "grok",
        nativeId: "y",
        hostPid: 7,
        turnStart: false,
      });
    }
  });

  it("SessionEnd clears the turn, and does nothing for a conversation the window left", async () => {
    const { client, turnEnd } = clientFor();
    expect(await run(client, "SessionEnd", { sessionId: "x" })).toEqual(NOTHING);
    expect(turnEnd).toHaveBeenCalledWith({ sessionId: me.id, allowContinue: false });
    const gone = clientFor(() => null);
    await run(gone.client, "SessionEnd", { sessionId: "x" });
    await run(gone.client, "Stop", { sessionId: "x", reason: "end_turn" });
    await run(gone.client, "Notification", { sessionId: "x" });
    expect(gone.turnEnd).not.toHaveBeenCalled();
  });

  describe("the watcher ask", () => {
    const children: ChildProcess[] = [];
    const saved = {
      xdg: process.env.XDG_DATA_HOME,
      local: process.env.LOCALAPPDATA,
      home: process.env.HOME,
    };
    let pid: number;
    beforeEach(async () => {
      process.env.XDG_DATA_HOME = join(home, "data");
      process.env.LOCALAPPDATA = join(home, "data");
      process.env.HOME = home;
      const c = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "--", "--interactive"], {
        stdio: "ignore",
      });
      children.push(c);
      await new Promise((r) => setTimeout(r, 100));
      pid = c.pid as number;
    });
    afterEach(() => {
      for (const c of children.splice(0)) c.kill();
      if (saved.xdg === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = saved.xdg;
      if (saved.local === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = saved.local;
      if (saved.home === undefined) delete process.env.HOME;
      else process.env.HOME = saved.home;
    });
    const stop = (client: ConvenoClient, sessionId: string) =>
      grok.hook(
        "Stop",
        { sessionId, reason: "end_turn", stopHookActive: false, backgroundTasks: [] },
        { client, hostPid: pid, cli: "grok" },
      );
    const text = (out: { stdout: string }) =>
      out.stdout === "" ? "" : JSON.parse(out.stdout).hookSpecificOutput.additionalContext;

    it("names the conversation, and asks again in a new one", async () => {
      const { client } = clientFor();
      const first = text(await stop(client, "conv-x"));
      expect(first).toContain(WATCHER_REQUEST);
      expect(first).toContain("--conversation conv-x");
      // The same conversation is asked once.
      expect(await stop(client, "conv-x")).toEqual(NOTHING);
      // The window moved to another conversation: its monitor is a new one.
      const second = text(await stop(client, "conv-y"));
      expect(second).toContain("--conversation conv-y");
      expect(await stop(client, "conv-y")).toEqual(NOTHING);
    });

    it("leaves the ask without an id when the conversation id is not plain text", () => {
      expect(watcherRequest("a b; rm")).toBe(WATCHER_REQUEST);
      expect(watcherRequest()).toBe(WATCHER_REQUEST);
    });
  });
});

describe("needs you", () => {
  const me = { id: "ses_grok1", name: "grok@web", cli: "grok", deliveryTier: "inbox" };
  const NOTHING = { stdout: "", exitCode: 0 };
  const methodNotFound = Object.assign(new Error("method not found"), { code: -32601 });
  const setup = (session: Record<string, unknown> = me, over: Record<string, unknown> = {}) => {
    const set = vi.fn(async () => ({}));
    const clear = vi.fn(async () => ({ cleared: 1 }));
    const turnEnd = vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null }));
    const client = {
      "session.bind": async () => ({ session }),
      "turn.end": turnEnd,
      "message.deliver": async () => ({ messages: [] }),
      "needs.set": set,
      "needs.clear": clear,
      ...over,
    } as unknown as ConvenoClient;
    return { client, set, clear, turnEnd };
  };
  const run = (client: ConvenoClient, event: string, input: unknown) =>
    grok.hook(event, input, { client, hostPid: 7, cli: "grok" });
  const call = (name: string, input: unknown) =>
    `${JSON.stringify({ role: "assistant", message: { content: [{ type: "tool_use", id: "call_1", name, input }] } })}\n`;
  const transcript = async (text: string) => {
    const path = join(home, "t.jsonl");
    await put(path, text);
    return path;
  };
  const notify = (notificationType: string, transcriptPath?: string) => ({
    sessionId: "g1",
    notificationType,
    message: "x",
    ...(transcriptPath === undefined ? {} : { transcriptPath }),
  });

  it("sets an in-window permission need from the pending call", async () => {
    const lines =
      '{"role":"user","message":{"content":"hi"}}\n' +
      call("Shell", { command: "rm -f other-file.txt", description: "remove other file" });
    const { client, set, turnEnd } = setup();
    const out = await run(
      client,
      "Notification",
      notify("permission_prompt", await transcript(lines)),
    );
    expect(out).toEqual(NOTHING);
    expect(turnEnd).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith({
      sessionId: me.id,
      need: {
        id: "grok-permission",
        kind: "permission",
        answerable: "in-window",
        allowText: false,
        text: "Grok wants to run: rm -f other-file.txt",
        tool: "Shell",
      },
    });
  });

  it("words MCP and file calls plainly", async () => {
    const cases: [string, unknown, string, string | undefined][] = [
      [
        "CallMcpTool",
        { server: "conveno", toolName: "whoami", arguments: {} },
        "Grok wants to use conveno whoami",
        "conveno whoami",
      ],
      ["StrReplace", { path: "src/a.ts" }, "Grok wants to edit src/a.ts", "StrReplace"],
      ["Delete", { path: "src/b.ts" }, "Grok wants to delete src/b.ts", "Delete"],
    ];
    for (const [name, input, text, tool] of cases) {
      const { client, set } = setup();
      await run(
        client,
        "Notification",
        notify("permission_prompt", await transcript(call(name, input))),
      );
      const need = (set.mock.calls[0] as unknown as [{ need: Record<string, unknown> }])[0].need;
      expect(need.text).toBe(text);
      expect(need.tool).toBe(tool);
    }
  });

  it("uses the title for a question call without question text", async () => {
    const { client, set } = setup();
    await run(client, "PreToolUse", {
      sessionId: "g1",
      toolName: "ask_user_question",
      toolInput: { title: "Pick a color", questions: [] },
    });
    const need = (set.mock.calls[0] as unknown as [{ need: Record<string, unknown> }])[0].need;
    expect(need.text).toBe("Pick a color");
  });

  it("sets a question need with the options of the first question", async () => {
    const q = {
      title: "Pick",
      questions: [
        {
          id: "q1",
          prompt: "Which color?",
          options: [
            { id: "a", label: "Red" },
            { id: "b", label: "Blue" },
          ],
          allow_multiple: false,
        },
      ],
    };
    const { client, set } = setup();
    await run(client, "PreToolUse", {
      sessionId: "g1",
      toolName: "ask_user_question",
      toolInput: q,
    });
    expect(set).toHaveBeenCalledWith({
      sessionId: me.id,
      need: {
        id: "grok-question",
        kind: "question",
        answerable: "in-window",
        allowText: false,
        text: "Which color?",
        options: [
          { id: "a", label: "Red", effect: "other" },
          { id: "b", label: "Blue", effect: "other" },
        ],
      },
    });
  });

  it("ignores a call from before the latest prompt or tool result", async () => {
    const lines =
      call("Shell", { command: "old command", description: "old" }) +
      '{"role":"user","message":{"content":[{"type":"tool_result","content":"done"}]}}\n';
    const { client, set } = setup();
    await run(client, "Notification", notify("permission_prompt", await transcript(lines)));
    expect(firstNeedText(set)).toBe("Grok is asking to use a tool.");
  });

  it("adds a plain question need on the notice only when the question hook set none", async () => {
    const { client, set } = setup();
    await run(client, "Notification", notify("elicitation_dialog"));
    expect(firstNeedText(set)).toBe("Grok is asking you a question.");
  });

  it("falls back to a plain line without a readable transcript", async () => {
    for (const path of [undefined, join(home, "missing.jsonl"), await transcript("not json\n")]) {
      const p = setup();
      await run(p.client, "Notification", notify("permission_prompt", path));
      expect(
        (p.set.mock.calls[0] as unknown as [{ need: { text: string; tool?: string } }])[0].need,
      ).toMatchObject({
        text: "Grok is asking to use a tool.",
      });
      const q = setup();
      await run(q.client, "Notification", notify("elicitation_dialog", path));
      expect((q.set.mock.calls[0] as unknown as [{ need: { text: string } }])[0].need.text).toBe(
        "Grok is asking you a question.",
      );
    }
  });

  it("still marks idle on idle_prompt and sets nothing", async () => {
    const { client, set, turnEnd } = setup();
    await run(client, "Notification", notify("idle_prompt"));
    expect(turnEnd).toHaveBeenCalledWith({ sessionId: me.id, allowContinue: false, idle: true });
    expect(set).not.toHaveBeenCalled();
  });

  it("clears both needs when the tool ran, or the turn ended or was cancelled", async () => {
    const open = { ...me, needsYou: [{ id: "grok-permission" }, { id: "grok-question" }] };
    const cases: [string, string][] = [
      ["PostToolUse", "answered_elsewhere"],
      ["StopCancelled", "cancelled"],
      ["StopFailure", "cancelled"],
      ["Stop", "cancelled"],
      ["SessionEnd", "cancelled"],
      ["UserPromptSubmit", "cancelled"],
    ];
    for (const [event, reason] of cases) {
      const { client, clear } = setup(open);
      await run(client, event, { sessionId: "g1" });
      expect(clear).toHaveBeenCalledWith({ sessionId: me.id, id: "grok-permission", reason });
      expect(clear).toHaveBeenCalledWith({ sessionId: me.id, id: "grok-question", reason });
    }
    const idle = setup();
    await run(idle.client, "PostToolUse", { sessionId: "g1" });
    expect(idle.clear).not.toHaveBeenCalled();
  });

  it("skips a subagent's payloads", async () => {
    const { client, set, clear } = setup({ ...me, needsYou: [{ id: "grok-permission" }] });
    await run(client, "Notification", { ...notify("permission_prompt"), subagentType: "explore" });
    await run(client, "PostToolUse", { sessionId: "g1", subagentType: "explore" });
    expect(set).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("changes nothing with an older daemon that has no needs methods", async () => {
    const gone = async () => {
      throw methodNotFound;
    };
    const { client, turnEnd } = setup(
      { ...me, needsYou: [{ id: "grok-permission" }] },
      {
        "needs.set": gone,
        "needs.clear": gone,
      },
    );
    expect(await run(client, "Notification", notify("permission_prompt"))).toEqual(NOTHING);
    expect(await run(client, "PostToolUse", { sessionId: "g1" })).toEqual(NOTHING);
    expect(await run(client, "StopCancelled", { sessionId: "g1" })).toEqual(NOTHING);
    expect(turnEnd).toHaveBeenCalledTimes(1);
  });
});
