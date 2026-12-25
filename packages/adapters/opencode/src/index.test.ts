import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AdapterEnv, type ConvenoClient, webUse } from "@conveno/core";
import { parse } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adapterContract } from "../../claude/src/contract-kit.js";
import opencodeDefault, { MIN_VERSION, opencodeAdapter, turnReport } from "./index.js";
import { PLUGIN_MARKER, pluginSource, tuiPluginSource } from "./plugin.js";

const fake = vi.hoisted(() => ({ data: "", window: false as boolean | undefined }));
vi.mock("@conveno/core", async (original) => ({
  ...(await original<typeof import("@conveno/core")>()),
  dataDir: () => fake.data,
  openCodeWindowOpen: async () => fake.window,
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-oc-"));
  fake.data = join(home, "conveno-data");
  fake.window = false;
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function envFor(exec?: AdapterEnv["exec"]): AdapterEnv {
  return {
    home,
    platform: process.platform,
    cwd: home,
    exec: exec ?? (async () => ({ code: 0, stdout: "2.4.2\n" })),
    conveno: { command: ["conveno"] },
    env: {},
  };
}

async function seed(name: string, text: string): Promise<string> {
  const dir = join(home, ".config", "opencode");
  await mkdir(dir, { recursive: true });
  const p = join(dir, name);
  await writeFile(p, text);
  return p;
}

const ENTRY = { type: "local", command: ["conveno", "mcp", "--cli", "opencode"] };

/** The MCP part of a plan: on a known version the plugin is planned beside it. */
const mcpOnly = async (env: AdapterEnv) =>
  (await opencodeAdapter.plan(env)).filter((c) => c.component === "mcp");

const parsed = (s: string | undefined): unknown => parse(s ?? "");

/** Reads a nested value from parsed config; undefined when any step is missing. */
function at(root: unknown, ...path: string[]): unknown {
  let cur = root;
  for (const key of path) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

adapterContract({
  name: "opencode",
  adapter: opencodeAdapter,
  defaultExport: opencodeDefault,
  binary: "opencode",
  versionOutput: "2.4.2\n",
  version: "2.4.2",
  env: (h, over = {}) => ({ ...envFor(), ...over, home: h, cwd: h }),
  configPaths: (h) => [join(h, ".config", "opencode", "opencode.json")],
  components: ["mcp", "hooks"],
  existing: [
    {
      ".config/opencode/opencode.jsonc": `{
  // my theme
  "theme": "x", /* inline */
  "mcp": {
    "servers": {
      // keep me
      "other": { "type": "local", "command": ["a"] },
    },
  },
}
`,
    },
  ],
  malformed: [{ ".config/opencode/opencode.json": '{"mcp": {' }],
});

describe("opencodeAdapter", () => {
  it("uninstall leaves opencode.json byte for byte", async () => {
    const text = '{ "theme": "x" }\n';
    const p = await seed("opencode.json", text);
    await writeFile(p, (await mcpOnly(envFor()))[0]?.after ?? "");
    const [c] = await opencodeAdapter.uninstallPlan(envFor());
    expect(c?.after).toBe(text);
  });

  it("creates opencode.json when no config exists", async () => {
    const [c] = await opencodeAdapter.plan(envFor());
    expect(c?.before).toBeNull();
    expect(c?.path).toBe(join(home, ".config", "opencode", "opencode.json"));
    expect(parsed(c?.after)).toEqual({ mcp: { servers: { conveno: ENTRY } } });
  });

  it("adds to an existing JSON config and keeps other keys", async () => {
    await seed(
      "opencode.json",
      '{"theme":"x","mcp":{"servers":{"other":{"type":"local","command":["a"]}}}}',
    );
    const [c] = await opencodeAdapter.plan(envFor());
    const after = parsed(c?.after);
    expect(at(after, "theme")).toBe("x");
    expect(at(after, "mcp", "servers", "other")).toEqual({ type: "local", command: ["a"] });
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("preserves comments and trailing commas in JSONC", async () => {
    const text = `{
  // my theme
  "theme": "x", /* inline */
  "mcp": {
    "servers": {
      // keep me
      "other": { "type": "local", "command": ["a"], },
    },
  },
}
`;
    const p = await seed("opencode.jsonc", text);
    const [c] = await opencodeAdapter.plan(envFor());
    expect(c?.path).toBe(p);
    expect(c?.after).toContain("// my theme");
    expect(c?.after).toContain("/* inline */");
    expect(c?.after).toContain("// keep me");
    expect(at(parsed(c?.after), "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("refuses to uninstall from a malformed config", async () => {
    await seed("opencode.json", '{"mcp": {');
    await expect(opencodeAdapter.uninstallPlan(envFor())).rejects.toThrow(/Cannot read/);
  });

  it("uninstall removes only the conveno entry and keeps comments", async () => {
    await seed(
      "opencode.jsonc",
      `{
  // note
  "mcp": { "servers": { "other": { "type": "local", "command": ["a"] }, "conveno": ${JSON.stringify(ENTRY)} } }
}
`,
    );
    const [c] = await opencodeAdapter.uninstallPlan(envFor());
    const after = parsed(c?.after);
    expect(at(after, "mcp", "servers", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "other")).toBeDefined();
    expect(c?.after).toContain("// note");
  });

  it("uninstall is empty when absent or no config", async () => {
    expect(await opencodeAdapter.uninstallPlan(envFor())).toEqual([]);
    await seed("opencode.json", "{}");
    expect(await opencodeAdapter.uninstallPlan(envFor())).toEqual([]);
  });

  it("honours XDG_CONFIG_HOME", async () => {
    const xdg = join(home, "xdg");
    const env = { ...envFor(), env: { XDG_CONFIG_HOME: xdg } };
    const [c] = await opencodeAdapter.plan(env);
    expect(c?.path).toBe(join(xdg, "opencode", "opencode.json"));
  });

  it("uses the file named by OPENCODE_CONFIG, creating it when missing", async () => {
    const file = join(home, "custom", "oc.jsonc");
    const env = { ...envFor(), env: { OPENCODE_CONFIG: file } };
    const [c] = await opencodeAdapter.plan(env);
    expect(c?.path).toBe(file);
    expect(c?.before).toBeNull();
    expect((await opencodeAdapter.detect(env)).configPaths).toEqual([file]);
    await mkdir(join(home, "custom"), { recursive: true });
    await writeFile(file, '{ "theme": "x" } // keep\n');
    const [d] = await opencodeAdapter.plan(env);
    expect(d?.before).toBe('{ "theme": "x" } // keep\n');
    expect(d?.after).toContain("// keep");
  });

  it("hook returns empty output", async () => {
    const out = await opencodeAdapter.hook("x", {}, {} as never);
    expect(out).toEqual({ stdout: "", exitCode: 0 });
  });
});

const ver = (v: string | null): AdapterEnv =>
  envFor(async () => {
    if (v === null) throw new Error("ENOENT");
    return { code: 0, stdout: `${v}\n` };
  });
const pluginDir = () => join(home, ".config", "opencode", "plugins", "conveno");
/** The server part of the plugin, `plugins/conveno/index.js`. */
const pluginFile = () => join(pluginDir(), "index.js");
/** The window part, `plugins/conveno/tui.js`. */
const tuiFile = () => join(pluginDir(), "tui.js");
/** The single file Conveno 0.2 wrote. */
const oldFile = () => join(home, ".config", "opencode", "plugins", "conveno.js");
const seedPlugin = async (text: string, file = pluginFile()) => {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
};

describe("MCP entry", () => {
  const LEGACY = { type: "local", command: ["conveno", "mcp", "--cli", "opencode"], enabled: true };

  it("writes only mcp.servers.conveno, without `enabled`", async () => {
    const [c] = await opencodeAdapter.plan(ver("2.4.5"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
    expect(at(after, "mcp", "servers", "conveno", "enabled")).toBeUndefined();
    expect(at(after, "mcp", "conveno")).toBeUndefined();
  });

  it("removes a legacy mcp.conveno entry in the same change", async () => {
    await seed(
      "opencode.jsonc",
      `{ // keep\n "mcp": { "other": { "type": "local", "command": ["a"] }, "conveno": ${JSON.stringify(LEGACY)} } }`,
    );
    const changes = await mcpOnly(ver("2.4.5"));
    expect(changes).toHaveLength(1);
    const after = parsed(changes[0]?.after);
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
    expect(at(after, "mcp", "other")).toBeDefined();
    expect(changes[0]?.after).toContain("// keep");
    expect(changes[0]?.kind).toBe("update");
  });

  it("removes a legacy entry even when the correct one is already there", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { conveno: LEGACY, servers: { conveno: ENTRY } } }),
    );
    const [c] = await mcpOnly(ver("2.4.5"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("changes nothing when correct and there is no legacy entry", async () => {
    await seed("opencode.json", JSON.stringify({ mcp: { servers: { conveno: ENTRY } } }));
    expect(await mcpOnly(ver("2.4.5"))).toEqual([]);
  });

  it("leaves other legacy mcp.<name> entries alone", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { docs: { type: "local", command: ["d"], enabled: true } } }),
    );
    const [c] = await mcpOnly(ver("2.4.5"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "docs", "enabled")).toBe(true);
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("a disabled entry is rewritten", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { servers: { conveno: { ...ENTRY, disabled: true } } } }),
    );
    const [c] = await mcpOnly(ver("2.4.5"));
    expect(at(parsed(c?.after), "mcp", "servers", "conveno")).toEqual(ENTRY);
  });
});

describe("version gate", () => {
  it("exports 2.2.1 as the minimum", () => {
    expect([...MIN_VERSION]).toEqual([2, 2, 1]);
  });

  it("an old 1.x plans like any other version and does not throw (the CLI warns about the version)", async () => {
    const changes = await opencodeAdapter.plan(ver("1.19.6"));
    expect(changes.map((c) => c.component)).toEqual(["mcp", "hooks"]);
  });

  it("2.2.0 plans too, so setup and doctor see an ordinary config", async () => {
    const changes = await opencodeAdapter.plan(ver("2.2.0"));
    expect(changes.map((c) => c.component)).toEqual(["mcp", "hooks"]);
  });

  it("accepts 2.2.1 exactly", async () => {
    const changes = await opencodeAdapter.plan(ver("2.2.1"));
    expect(changes.map((c) => c.component)).toEqual(["mcp", "hooks"]);
  });

  it("an unknown version plans the MCP entry but no plugin", async () => {
    const changes = await opencodeAdapter.plan(ver(null));
    expect(changes.map((c) => c.component)).toEqual(["mcp"]);
    const failing = await opencodeAdapter.plan(envFor(async () => ({ code: 1, stdout: "" })));
    expect(failing.some((c) => c.path === pluginFile())).toBe(false);
  });
});

describe("config directory", () => {
  it("OPENCODE_CONFIG_DIR (absolute) holds the config and the plugin", async () => {
    const dir = join(home, "custom-dir");
    const env = { ...ver("2.4.5"), env: { OPENCODE_CONFIG_DIR: dir } };
    const changes = await opencodeAdapter.plan(env);
    expect(changes.map((c) => c.path)).toEqual([
      join(dir, "opencode.json"),
      join(dir, "plugins", "conveno", "index.js"),
      join(dir, "plugins", "conveno", "tui.js"),
    ]);
    expect((await opencodeAdapter.detect(env)).configPaths).toEqual([join(dir, "opencode.json")]);
  });

  it("OPENCODE_CONFIG_DIR finds an existing opencode.jsonc there", async () => {
    const dir = join(home, "custom-dir");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "opencode.jsonc"), "{}");
    const env = { ...ver("2.4.5"), env: { OPENCODE_CONFIG_DIR: dir } };
    expect((await opencodeAdapter.plan(env))[0]?.path).toBe(join(dir, "opencode.jsonc"));
    expect((await opencodeAdapter.detect(env)).configPaths).toEqual([join(dir, "opencode.jsonc")]);
  });

  it("a relative OPENCODE_CONFIG_DIR is ignored", async () => {
    const env = { ...ver("2.4.5"), env: { OPENCODE_CONFIG_DIR: "relative/dir" } };
    const changes = await opencodeAdapter.plan(env);
    expect(changes.map((c) => c.path)).toEqual([
      join(home, ".config", "opencode", "opencode.json"),
      pluginFile(),
      tuiFile(),
    ]);
  });

  it("a relative OPENCODE_CONFIG_DIR falls back to XDG_CONFIG_HOME", async () => {
    const xdg = join(home, "xdg");
    const env = { ...ver("2.4.5"), env: { OPENCODE_CONFIG_DIR: "rel", XDG_CONFIG_HOME: xdg } };
    const changes = await opencodeAdapter.plan(env);
    expect(changes.map((c) => c.path)).toEqual([
      join(xdg, "opencode", "opencode.json"),
      join(xdg, "opencode", "plugins", "conveno", "index.js"),
      join(xdg, "opencode", "plugins", "conveno", "tui.js"),
    ]);
  });

  it("OPENCODE_CONFIG names the config file while the plugin stays in the config dir", async () => {
    const file = join(home, "elsewhere", "oc.json");
    const dir = join(home, "custom-dir");
    const env = {
      ...ver("2.4.5"),
      env: { OPENCODE_CONFIG: file, OPENCODE_CONFIG_DIR: dir },
    };
    const changes = await opencodeAdapter.plan(env);
    expect(changes.map((c) => c.path)).toEqual([
      file,
      join(dir, "plugins", "conveno", "index.js"),
      join(dir, "plugins", "conveno", "tui.js"),
    ]);
  });
});

describe("doctor note about questions", () => {
  it("says an OpenCode older than 2.4.5 cannot answer questions from Conveno", async () => {
    const notes = (await opencodeAdapter.doctorNotes?.(ver("2.4.3"))) ?? [];
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("2.4.3");
    expect(notes[0]).toContain("cannot answer questions from Conveno");
    expect(notes[0]).toContain("own window");
    expect(notes[0]).toContain("2.4.5");
    expect(notes[0]).not.toMatch(/[\u2013\u2014!]/);
    // A window with no session yet is only woken from 2.4.5.
    expect(notes[1]).toContain("cannot wake a window that has no session yet");
    expect(notes[1]).toContain("2.4.5");
    expect(notes[1]).not.toMatch(/[\u2013\u2014!]/);
  });

  it("says it for the minimum version too", async () => {
    expect(await opencodeAdapter.doctorNotes?.(ver("2.2.1"))).toHaveLength(2);
  });

  it("says nothing for 2.4.5 or newer, or when the version is unknown", async () => {
    expect(await opencodeAdapter.doctorNotes?.(ver("2.4.5"))).toEqual([]);
    expect(await opencodeAdapter.doctorNotes?.(ver("2.5.0"))).toEqual([]);
    expect(await opencodeAdapter.doctorNotes?.(ver(null))).toEqual([]);
  });
});

describe("plugin file", () => {
  it("is planned for a known supported version with the command baked in", async () => {
    const plugin = (await opencodeAdapter.plan(ver("2.4.5"))).find((c) => c.path === pluginFile());
    expect(plugin?.component).toBe("hooks");
    expect(plugin?.kind).toBe("add");
    expect(plugin?.before).toBeNull();
    expect(plugin?.after).toBe(pluginSource(["conveno"]));
    expect(plugin?.after.startsWith(PLUGIN_MARKER)).toBe(true);
    expect(plugin?.after).toContain('const COMMAND = ["conveno"];');
  });

  it("is idempotent and updates a stale copy", async () => {
    await seedPlugin(pluginSource(["conveno"]));
    expect((await opencodeAdapter.plan(ver("2.4.5"))).some((c) => c.path === pluginFile())).toBe(
      false,
    );
    await seedPlugin(pluginSource(["/old/conveno"]));
    const update = (await opencodeAdapter.plan(ver("2.4.5"))).find((c) => c.path === pluginFile());
    expect(update?.kind).toBe("update");
    expect(update?.after).toBe(pluginSource(["conveno"]));
  });

  it("replaces an OpenCode 1 Conveno plugin with the 2 plugin", async () => {
    await seedPlugin("// conveno-plugin: 1\nexport const ConvenoPlugin = async () => ({});\n");
    const update = (await opencodeAdapter.plan(ver("2.4.5"))).find((c) => c.path === pluginFile());
    expect(update?.kind).toBe("update");
    expect(update?.after).toBe(pluginSource(["conveno"]));
  });

  it("plans the window part from 2.4.5, with the command baked in", async () => {
    const tui = (await opencodeAdapter.plan(ver("2.4.5"))).find((c) => c.path === tuiFile());
    expect(tui?.component).toBe("hooks");
    expect(tui?.kind).toBe("add");
    expect(tui?.after).toBe(tuiPluginSource(["conveno"]));
    expect(tui?.after.startsWith(PLUGIN_MARKER)).toBe(true);
    expect(tui?.after).toContain('const COMMAND = ["conveno"];');
    expect((await opencodeAdapter.plan(ver("2.6.0"))).some((c) => c.path === tuiFile())).toBe(true);
  });

  it("plans no window part for an OpenCode older than 2.4.5", async () => {
    for (const v of ["2.2.1", "2.4.4"]) {
      const paths = (await opencodeAdapter.plan(ver(v))).map((c) => c.path);
      expect(paths).toContain(pluginFile());
      expect(paths).not.toContain(tuiFile());
    }
  });

  it("removes a window part that an older OpenCode cannot use", async () => {
    await seedPlugin(pluginSource(["conveno"]));
    await seedPlugin(tuiPluginSource(["conveno"]), tuiFile());
    const gone = (await opencodeAdapter.plan(ver("2.4.4"))).find((c) => c.path === tuiFile());
    expect(gone?.deleteFile).toBe(true);
    expect(gone?.before).toBe(tuiPluginSource(["conveno"]));
  });

  it("is idempotent for the window part and updates a stale copy", async () => {
    await seedPlugin(pluginSource(["conveno"]));
    await seedPlugin(tuiPluginSource(["conveno"]), tuiFile());
    expect(await opencodeAdapter.plan(ver("2.4.5"))).toHaveLength(1);
    await seedPlugin(tuiPluginSource(["/old/conveno"]), tuiFile());
    const update = (await opencodeAdapter.plan(ver("2.4.5"))).find((c) => c.path === tuiFile());
    expect(update?.kind).toBe("update");
    expect(update?.after).toBe(tuiPluginSource(["conveno"]));
  });

  it("moves the single plugins/conveno.js of an older Conveno into the folder, deleting it first", async () => {
    await seedPlugin("// conveno-plugin: 2\nold single file\n", oldFile());
    const changes = await opencodeAdapter.plan(ver("2.4.5"));
    expect(changes.filter((c) => c.component === "hooks").map((c) => c.path)).toEqual([
      oldFile(),
      pluginFile(),
      tuiFile(),
    ]);
    const old = changes.find((c) => c.path === oldFile());
    expect(old?.deleteFile).toBe(true);
    expect(old?.before).toContain("old single file");
    // The plugins folder was there, so only Conveno's own folder goes at uninstall.
    expect(changes.find((c) => c.path === pluginFile())?.pruneEmptyDir).toBe(1);
  });

  it("leaves a single plugins/conveno.js that Conveno did not write alone", async () => {
    await seedPlugin("export default { id: 'mine', setup() {} }\n", oldFile());
    const paths = (await opencodeAdapter.plan(ver("2.4.5"))).map((c) => c.path);
    expect(paths).not.toContain(oldFile());
    expect(paths).toContain(pluginFile());
  });

  it("a folder file that Conveno did not write makes plan throw", async () => {
    await seedPlugin("export default { id: 'mine', setup() {} }\n", tuiFile());
    await expect(opencodeAdapter.plan(ver("2.4.5"))).rejects.toThrow(/not written by Conveno/);
  });

  it("a file Conveno did not write makes plan throw", async () => {
    await seedPlugin("export default { id: 'mine', setup() {} }\n");
    await expect(opencodeAdapter.plan(ver("2.4.5"))).rejects.toThrow(/not written by Conveno/);
  });

  it("a foreign file does not matter when the version is unknown", async () => {
    await seedPlugin("export default { id: 'mine', setup() {} }\n");
    await expect(opencodeAdapter.plan(ver(null))).resolves.toBeDefined();
  });

  it("parses as an ES module whose default export is { id, setup }", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conveno-oc-plugin-"));
    const file = join(dir, "conveno.mjs");
    await writeFile(file, pluginSource(["node", "C:\\x y\\bin.js"]));
    const mod = await import(file);
    expect(Object.keys(mod)).toEqual(["default"]);
    expect(mod.default.id).toBe("conveno");
    await rm(dir, { recursive: true, force: true });
  });
});

describe("uninstall", () => {
  it("removes mcp.servers.conveno and the legacy mcp.conveno, keeping the rest", async () => {
    await seed(
      "opencode.jsonc",
      `{ // c
  "mcp": {
    "other": { "type": "local", "command": ["a"] },
    "conveno": { "type": "local", "command": ["conveno"], "enabled": true },
    "servers": { "conveno": ${JSON.stringify(ENTRY)}, "keep": { "type": "local", "command": ["k"] } }
  }
}`,
    );
    const [c] = await opencodeAdapter.uninstallPlan(envFor());
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "keep")).toBeDefined();
    expect(at(after, "mcp", "other")).toBeDefined();
    expect(c?.after).toContain("// c");
  });

  it("removes only the legacy entry when that is all there is", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { conveno: { type: "local", command: ["conveno"], enabled: true } } }),
    );
    const [c] = await opencodeAdapter.uninstallPlan(envFor());
    expect(at(parsed(c?.after), "mcp", "conveno")).toBeUndefined();
    expect(c?.kind).toBe("remove");
  });

  it("marks the folders for removal when Conveno creates them, not when they were there", async () => {
    const fresh = await opencodeAdapter.plan(ver("2.4.5"));
    // Neither `plugins` nor `plugins/conveno` was there: both go, climbing two folders.
    expect(fresh.find((c) => c.path === pluginFile())?.pruneEmptyDir).toBe(2);
    expect(fresh.find((c) => c.path === tuiFile())?.pruneEmptyDir).toBe(2);
    await mkdir(join(home, ".config", "opencode", "plugins"), { recursive: true });
    const existing = await opencodeAdapter.plan(ver("2.4.5"));
    expect(existing.find((c) => c.path === pluginFile())?.pruneEmptyDir).toBe(1);
    expect(existing.find((c) => c.path === tuiFile())?.pruneEmptyDir).toBe(1);
    await mkdir(pluginDir(), { recursive: true });
    const folder = await opencodeAdapter.plan(ver("2.4.5"));
    expect(folder.find((c) => c.path === pluginFile())?.pruneEmptyDir).toBeUndefined();
  });

  it("removes the folder's files and an old single file, and prunes the folders", async () => {
    await seedPlugin(pluginSource(["conveno"]));
    await seedPlugin(tuiPluginSource(["conveno"]), tuiFile());
    await seedPlugin("// conveno-plugin: 2\nold\n", oldFile());
    const changes = (await opencodeAdapter.uninstallPlan(envFor())).filter(
      (c) => c.component === "hooks",
    );
    expect(changes.map((c) => c.path)).toEqual([pluginFile(), tuiFile(), oldFile()]);
    for (const c of changes) {
      expect(c.deleteFile).toBe(true);
      expect(c.kind).toBe("remove");
    }
    expect(changes[0]?.pruneEmptyDir).toBe(2);
    expect(changes[1]?.pruneEmptyDir).toBe(2);
  });

  it("leaves a foreign window file alone", async () => {
    await seedPlugin("export default { id: 'mine', setup() {} }\n", tuiFile());
    expect((await opencodeAdapter.uninstallPlan(envFor())).some((x) => x.path === tuiFile())).toBe(
      false,
    );
  });

  it("deletes the plugin file whether it starts with marker 1 or 2", async () => {
    for (const text of [
      "// conveno-plugin: 1\nold\n",
      pluginSource(["conveno"]),
      "// conveno-plugin: 2\nx\n",
    ]) {
      await seedPlugin(text);
      const [c] = (await opencodeAdapter.uninstallPlan(envFor())).filter(
        (x) => x.path === pluginFile(),
      );
      expect(c?.deleteFile).toBe(true);
      expect(c?.kind).toBe("remove");
      expect(c?.before).toBe(text);
    }
  });

  it("leaves a foreign plugin file alone", async () => {
    await seedPlugin("export default { id: 'mine', setup() {} }\n");
    expect(
      (await opencodeAdapter.uninstallPlan(envFor())).some((x) => x.path === pluginFile()),
    ).toBe(false);
    expect(await readFile(pluginFile(), "utf8")).toContain("mine");
  });

  it("uninstall uses OPENCODE_CONFIG_DIR for the plugin too", async () => {
    const dir = join(home, "custom-dir");
    await mkdir(join(dir, "plugins", "conveno"), { recursive: true });
    await writeFile(join(dir, "plugins", "conveno", "index.js"), pluginSource(["conveno"]));
    const env = { ...envFor(), env: { OPENCODE_CONFIG_DIR: dir } };
    const changes = await opencodeAdapter.uninstallPlan(env);
    expect(changes.map((c) => c.path)).toEqual([join(dir, "plugins", "conveno", "index.js")]);
  });
});

describe("change component and kind", () => {
  it("marks a stale conveno entry as an update", async () => {
    await seed(
      "opencode.json",
      '{"mcp":{"servers":{"conveno":{"type":"local","command":["/old/conveno","mcp","--cli","opencode"]}}}}',
    );
    const changes = await mcpOnly(envFor());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "update"]]);
  });
  it("marks a legacy-only entry as an update", async () => {
    await seed(
      "opencode.json",
      '{"mcp":{"conveno":{"type":"local","command":["conveno"],"enabled":true}}}',
    );
    const changes = await mcpOnly(envFor());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "update"]]);
  });
});

describe("delivery", () => {
  const tiers = (version?: string) =>
    opencodeAdapter.delivery?.({
      installed: true,
      configPaths: [],
      ...(version ? { version } : {}),
    });
  const on = { nextTurn: false, endOfTurn: true, idleWake: true };
  const off = { nextTurn: false, endOfTurn: false, idleWake: false };

  it("is on from 2.2.1", () => {
    expect(tiers("2.2.1")).toEqual(on);
    expect(tiers("2.4.5")).toEqual(on);
  });

  it("is off below 2.2.1 and for an unknown version", () => {
    expect(tiers("2.2.0")).toEqual(off);
    expect(tiers("1.19.6")).toEqual(off);
    expect(tiers()).toEqual(off);
  });
});

describe("hook (run by the plugin)", () => {
  type Message = never;
  let seq = 0;
  const ulid = (n: number) => `01HZ${String(n).padStart(22, "0")}`;
  const message = (text: string): Message =>
    ({
      kind: "text",
      body: { text },
      id: ulid(++seq),
      from: ulid(9999),
      to: "x",
      urgent: false,
      createdAt: "2026-11-27T14:02:11.000Z",
      fromName: "claude@web",
      fromCli: "claude",
    }) as Message;
  const session = { id: ulid(8888), cli: "opencode" };
  const turn = (messages: Message[]) => ({
    messages,
    remaining: 0,
  });

  it("Idle prints the continuation prompt as plain text", async () => {
    const client = {
      "session.byHost": async () => ({ session }),
      "turn.end": async () => turn([message("next")]),
    } as unknown as ConvenoClient;
    const out = await opencodeAdapter.hook("Idle", {}, { client, hostPid: 9 });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("next");
    expect(out.stdout).toContain("Conveno started this turn");
  });

  it("looks the session up by the folder the plugin sends", async () => {
    const asked: unknown[] = [];
    const client = {
      "session.byHost": async (p: unknown) => {
        asked.push(p);
        return { session: null };
      },
    } as unknown as ConvenoClient;
    await opencodeAdapter.hook("Idle", { directory: "/work/a" }, { client, hostPid: 9 });
    await opencodeAdapter.hook("Idle", {}, { client, hostPid: 9 });
    expect(asked).toEqual([{ pid: 9, cwd: "/work/a" }, { pid: 9 }]);
  });

  it("binds the plugin's session id to the window's session, and moves it only on a finished turn", async () => {
    const binds: Array<{ nativeId: string; turnStart: boolean; cwd?: string }> = [];
    const client = {
      "session.bind": async (p: { nativeId: string; turnStart: boolean }) => {
        binds.push(p);
        return { session };
      },
      "turn.end": async () => turn([]),
      "turn.wake": async () => ({ ...turn([]), superseded: true }),
      "events.subscribe": async () => ({ subscribed: [] }),
      onEvent: () => () => undefined,
    } as unknown as ConvenoClient;
    const ctx = { client, hostPid: 9 };
    // No tool call was ever made in ses_2: the plugin's idle resolves the session itself.
    await opencodeAdapter.hook("Idle", { sessionID: "ses_2", directory: "/work/a" }, ctx);
    await opencodeAdapter.hook("Stopped", { sessionID: "ses_2" }, ctx);
    await opencodeAdapter.hook("Title", { sessionID: "ses_2" }, ctx);
    expect(binds.map((b) => [b.nativeId, b.turnStart])).toEqual([
      ["ses_2", true],
      ["ses_2", true],
      ["ses_2", false],
    ]);
    expect(binds[0]).toMatchObject({ cli: "opencode", hostPid: 9, cwd: "/work/a" });
  });

  it("Deleted records the end of that session's turn and keeps the window's session", async () => {
    const calls: string[] = [];
    const client = {
      "session.bind": async () => ({ session }),
      "turn.end": async (p: unknown) => {
        calls.push(JSON.stringify(p));
        return turn([]);
      },
      "session.unregister": async () => {
        throw new Error("the window's session must stay");
      },
    } as unknown as ConvenoClient;
    await opencodeAdapter.hook("Deleted", { sessionID: "ses_x" }, { client, hostPid: 9 });
    expect(calls).toEqual([JSON.stringify({ sessionId: session.id, allowContinue: false })]);
    // Without the OpenCode id the owner is unknown: nothing happens.
    await opencodeAdapter.hook("Deleted", {}, { client, hostPid: 9 });
    expect(calls).toHaveLength(1);
  });

  it("Stopped records the end without continuing", async () => {
    const calls: unknown[] = [];
    const client = {
      "session.byHost": async () => ({ session }),
      "turn.end": async (p: unknown) => {
        calls.push(p);
        return turn([message("next")]);
      },
    } as unknown as ConvenoClient;
    const out = await opencodeAdapter.hook("Stopped", {}, { client, hostPid: 9 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(calls).toEqual([{ sessionId: session.id, allowContinue: false }]);
  });

  it("Listen prints the prompt once work arrives and nothing when replaced", async () => {
    const base = {
      "session.byHost": async () => ({ session }),
      "events.subscribe": async () => ({ subscribed: [] }),
      onEvent: () => () => undefined,
    };
    const woke = await opencodeAdapter.hook(
      "Listen",
      {},
      {
        client: {
          ...base,
          "turn.wake": async () => ({ ...turn([message("wake")]), superseded: false }),
        } as unknown as ConvenoClient,
        hostPid: 9,
      },
    );
    expect(woke.stdout).toContain("wake");
    const replaced = await opencodeAdapter.hook(
      "Listen",
      {},
      {
        client: {
          ...base,
          "turn.wake": async () => ({ ...turn([]), superseded: true }),
        } as unknown as ConvenoClient,
        hostPid: 9,
      },
    );
    expect(replaced).toEqual({ stdout: "", exitCode: 0 });
    expect(opencodeAdapter.listenEvents).toEqual(["Listen", "Rearm", "Ask"]);
  });

  describe("hostPid from the plugin", () => {
    const setup = () => {
      const binds: Array<{ hostPid?: number }> = [];
      const client = {
        "session.bind": async (p: { hostPid?: number }) => {
          binds.push(p);
          return { session };
        },
        "turn.start": async () => ({}),
      } as unknown as ConvenoClient;
      let resolved = 0;
      const resolveHostPid = async () => {
        resolved++;
        return 9;
      };
      return { binds, client, resolveHostPid, resolved: () => resolved };
    };

    it("uses a positive integer hostPid and does not walk the process tree", async () => {
      const t = setup();
      await opencodeAdapter.hook(
        "Start",
        { sessionID: "ses_2", hostPid: 4242 },
        { client: t.client, resolveHostPid: t.resolveHostPid },
      );
      expect(t.binds.map((b) => b.hostPid)).toEqual([4242]);
      expect(t.resolved()).toBe(0);
    });

    it("ignores a hostPid that is not a positive integer", async () => {
      for (const bad of ["77", -1, 0, 1.5, null]) {
        const t = setup();
        await opencodeAdapter.hook(
          "Start",
          { sessionID: "ses_2", hostPid: bad },
          { client: t.client, resolveHostPid: t.resolveHostPid },
        );
        expect(t.binds.map((b) => b.hostPid)).toEqual([9]);
        expect(t.resolved()).toBe(1);
      }
    });
  });

  describe("Start, Rearm and turnStart", () => {
    const wakeBase = {
      "session.byHost": async () => ({ session }),
      "events.subscribe": async () => ({ subscribed: [] }),
      onEvent: () => () => undefined,
    };

    it("Start calls turn.start for the owned session and prints nothing", async () => {
      const started: unknown[] = [];
      const client = {
        "session.bind": async () => ({ session }),
        "turn.start": async (p: unknown) => {
          started.push(p);
          return {};
        },
      } as unknown as ConvenoClient;
      const out = await opencodeAdapter.hook(
        "Start",
        { sessionID: "ses_2" },
        { client, hostPid: 9 },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(started).toEqual([{ sessionId: session.id }]);
    });

    it("Start prints what waits for a next turn, with the ids, so the plugin can steer it in", async () => {
      const notice = {
        id: "01HZ0000000000000000000001",
        from: "daemon",
        to: session.id,
        kind: "system",
        body: { event: "helper.note", detail: "A helper stopped." },
        urgent: false,
        createdAt: "2026-12-08T00:00:00.000Z",
      };
      const client = {
        "session.bind": async () => ({ session }),
        "turn.start": async () => ({}),
        "message.deliver": async () => ({ messages: [notice], remaining: 0 }),
      } as unknown as ConvenoClient;
      const out = await opencodeAdapter.hook(
        "Start",
        { sessionID: "ses_2" },
        { client, hostPid: 9 },
      );
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toMatch(/^#conveno-ids 01HZ0000000000000000000001\n/);
      expect(out.stdout).toContain("A helper stopped.");
    });

    it("Start does nothing when no session owns the process", async () => {
      const started: unknown[] = [];
      const client = {
        "session.bind": async () => ({ session: null }),
        "turn.start": async (p: unknown) => void started.push(p),
      } as unknown as ConvenoClient;
      const out = await opencodeAdapter.hook(
        "Start",
        { sessionID: "ses_2" },
        { client, hostPid: 9 },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(started).toEqual([]);
    });

    it("Rearm behaves like Listen: waits for work and prints the prompt", async () => {
      let waited = 0;
      const client = {
        ...wakeBase,
        "session.bind": async () => ({ session }),
        "turn.wake": async () => {
          waited++;
          return { ...turn([message("wake")]), superseded: false };
        },
      } as unknown as ConvenoClient;
      const out = await opencodeAdapter.hook(
        "Rearm",
        { sessionID: "ses_2" },
        { client, hostPid: 9 },
      );
      expect(waited).toBe(1);
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toContain("wake");
      expect(out.stdout.startsWith("#conveno-ids ")).toBe(true);
    });

    it("Delivered is no longer an event: it prints nothing and calls nothing", async () => {
      const calls: string[] = [];
      const client = new Proxy(
        {},
        {
          get: (_t, prop) => async () => {
            calls.push(String(prop));
            return {};
          },
        },
      ) as unknown as ConvenoClient;
      const out = await opencodeAdapter.hook(
        "Delivered",
        { sessionID: "ses_2", ids: ["a"] },
        { client, hostPid: 9 },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(calls).toEqual([]);
    });

    it("passes turnStart true for Idle, Stopped, Start and Rearm and false for Listen", async () => {
      const binds: Array<{ turnStart: boolean }> = [];
      const client = {
        ...wakeBase,
        "session.bind": async (p: { turnStart: boolean }) => {
          binds.push(p);
          return { session };
        },
        "turn.end": async () => turn([]),
        "turn.start": async () => ({}),
        "turn.wake": async () => ({ ...turn([]), superseded: true }),
      } as unknown as ConvenoClient;
      const ctx = { client, hostPid: 9 };
      for (const event of ["Idle", "Stopped", "Start", "Rearm", "Listen"]) {
        await opencodeAdapter.hook(event, { sessionID: "ses_2" }, ctx);
      }
      expect(binds.map((b) => b.turnStart)).toEqual([true, true, true, true, false]);
    });
  });

  describe("Rearm never takes a conversation for a window", () => {
    it("asks the daemon for a session that already holds the conversation only", async () => {
      const binds: Array<{ holderOnly?: boolean; turnStart: boolean }> = [];
      const client = {
        "events.subscribe": async () => ({ subscribed: [] }),
        onEvent: () => () => undefined,
        "session.bind": async (p: { holderOnly?: boolean; turnStart: boolean }) => {
          binds.push(p);
          return { session };
        },
        "turn.wake": async () => ({ ...turn([]), superseded: true }),
      } as unknown as ConvenoClient;
      await opencodeAdapter.hook("Rearm", { sessionID: "ses_old" }, { client, hostPid: 9 });
      await opencodeAdapter.hook("Listen", { sessionID: "ses_old" }, { client, hostPid: 9 });
      expect(binds.map((b) => b.holderOnly)).toEqual([true, undefined]);
    });
  });

  describe("window (terminal plugin)", () => {
    const windows: Array<Record<string, unknown>> = [];
    const client = (found: unknown = session) =>
      ({
        "session.window": async (p: Record<string, unknown>) => {
          windows.push(p);
          return { session: found };
        },
        "session.bind": async () => {
          throw new Error("a window never goes by the host");
        },
        "events.subscribe": async () => ({ subscribed: [] }),
        onEvent: () => () => undefined,
        "turn.wake": async () => ({ ...turn([message("wake")]), superseded: false }),
      }) as unknown as ConvenoClient;
    beforeEach(() => {
      windows.length = 0;
    });

    it("Window finds the window's own session by its process id and the folder", async () => {
      const out = await opencodeAdapter.hook(
        "Window",
        { tuiPid: 4321, directory: "/work/a" },
        { client: client() },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(windows).toEqual([{ cli: "opencode", cwd: "/work/a", windowPid: 4321 }]);
    });

    it("Window with a conversation says which one the window shows", async () => {
      await opencodeAdapter.hook(
        "Window",
        { tuiPid: 4321, directory: "/work/a", sessionID: "ses_9" },
        { client: client() },
      );
      expect(windows).toEqual([
        { cli: "opencode", cwd: "/work/a", windowPid: 4321, nativeId: "ses_9" },
      ]);
    });

    it("ignores a tuiPid that is not a positive integer", async () => {
      await opencodeAdapter.hook(
        "Window",
        { tuiPid: "77", directory: "/work/a" },
        { client: client(), hostPid: 9 },
      );
      expect(windows).toEqual([]);
    });

    it("Listen from a window waits on the window's session and prints the prompt", async () => {
      const out = await opencodeAdapter.hook(
        "Listen",
        { tuiPid: 4321, directory: "/work/a" },
        { client: client() },
      );
      expect(windows).toEqual([{ cli: "opencode", cwd: "/work/a", windowPid: 4321 }]);
      expect(out.stdout).toContain("wake");
      expect(out.stdout.startsWith("#conveno-ids ")).toBe(true);
    });

    it("Listen from a window with no session in its folder yet keeps looking, then ends with the window", async () => {
      let asked = 0;
      const c = {
        ...(client(null) as unknown as Record<string, unknown>),
        "session.window": async () => {
          asked++;
          return { session: null };
        },
      } as unknown as ConvenoClient;
      const out = await opencodeAdapter.hook(
        "Listen",
        { tuiPid: 4321, directory: "/work/a" },
        // The window is gone after the first look, so the listener ends.
        { client: c, isAlive: () => asked < 1 },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(asked).toBe(1);
    });

    it("Requeue and Report from a window go to the window's session", async () => {
      const calls: Array<[string, unknown]> = [];
      const c = {
        ...(client() as unknown as Record<string, unknown>),
        "message.requeue": async (p: unknown) => void calls.push(["requeue", p]),
        "message.report": async (p: unknown) => void calls.push(["report", p]),
      } as unknown as ConvenoClient;
      await opencodeAdapter.hook(
        "Requeue",
        { tuiPid: 4321, directory: "/work/a", ids: ["m1"] },
        { client: c },
      );
      await opencodeAdapter.hook(
        "Report",
        { tuiPid: 4321, directory: "/work/a", sessionID: "ses_9", ids: ["m1"], state: "delivered" },
        { client: c },
      );
      expect(calls.map(([k]) => k)).toEqual(["requeue", "report"]);
      expect(windows).toHaveLength(2);
    });
  });

  describe("Report", () => {
    const setup = (report?: (p: unknown) => Promise<unknown>) => {
      const reports: unknown[] = [];
      const client = {
        "session.bind": async () => ({ session }),
        "message.report": async (p: unknown) => {
          reports.push(p);
          return report ? report(p) : {};
        },
      } as unknown as ConvenoClient;
      return { reports, ctx: { client, hostPid: 9 } };
    };
    const ids = [ulid(1), ulid(2)];

    it("reports delivered with no detail", async () => {
      const t = setup();
      const out = await opencodeAdapter.hook(
        "Report",
        { sessionID: "ses_2", ids, state: "delivered" },
        t.ctx,
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(t.reports).toEqual([{ sessionId: session.id, ids, state: "delivered" }]);
    });

    it("reports held and unknown with a detail", async () => {
      const t = setup();
      for (const state of ["held", "unknown"]) {
        await opencodeAdapter.hook("Report", { sessionID: "ses_2", ids, state }, t.ctx);
      }
      expect(t.reports).toHaveLength(2);
      for (const [i, state] of ["held", "unknown"].entries()) {
        expect(t.reports[i]).toMatchObject({ sessionId: session.id, ids, state });
        expect(typeof (t.reports[i] as { detail?: unknown }).detail).toBe("string");
        expect((t.reports[i] as { detail: string }).detail).not.toBe("");
      }
    });

    it("reports nothing for an invalid state or empty ids", async () => {
      const t = setup();
      await opencodeAdapter.hook("Report", { sessionID: "ses_2", ids, state: "lost" }, t.ctx);
      await opencodeAdapter.hook("Report", { sessionID: "ses_2", ids, state: 5 }, t.ctx);
      await opencodeAdapter.hook("Report", { sessionID: "ses_2", ids: [], state: "held" }, t.ctx);
      await opencodeAdapter.hook("Report", { sessionID: "ses_2", state: "held" }, t.ctx);
      expect(t.reports).toEqual([]);
    });

    it("reports nothing when no session owns the process", async () => {
      const t = setup();
      const client = { ...t.ctx.client, "session.bind": async () => ({ session: null }) };
      await opencodeAdapter.hook(
        "Report",
        { sessionID: "ses_2", ids, state: "held" },
        { client: client as unknown as ConvenoClient, hostPid: 9 },
      );
      expect(t.reports).toEqual([]);
    });

    it("swallows a client that throws, as an older daemon would", async () => {
      const t = setup(async () => {
        throw new Error("method not found");
      });
      const out = await opencodeAdapter.hook(
        "Report",
        { sessionID: "ses_2", ids, state: "held" },
        t.ctx,
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
    });
  });

  describe("Ask and Settled", () => {
    type Wait = { outcome: "answered" | "timeout" | "cleared"; answer?: unknown };
    const permissionRequest = { id: "per_1", action: "bash", resources: ["ls"], save: ["x"] };

    const setup = (opts: { waits?: Array<Wait | Error>; setError?: boolean } = {}) => {
      const sets: Array<{ sessionId: string; need: { id: string; answerable: string } }> = [];
      const waits: unknown[] = [];
      const clears: unknown[] = [];
      const queue = [...(opts.waits ?? [])];
      const client = {
        "session.bind": async () => ({ session }),
        "needs.set": async (p: never) => {
          if (opts.setError) throw new Error("no such method");
          sets.push(p);
          return {};
        },
        "needs.wait": async (p: unknown) => {
          waits.push(p);
          const next = queue.shift();
          if (next === undefined) return { outcome: "cleared" };
          if (next instanceof Error) throw next;
          return next;
        },
        "needs.clear": async (p: unknown) => {
          clears.push(p);
          return {};
        },
      } as unknown as ConvenoClient;
      return { sets, waits, clears, ctx: { client, hostPid: 9 } };
    };
    const input = (over: Record<string, unknown> = {}) => ({
      sessionID: "ses_2",
      kind: "permission",
      request: permissionRequest,
      canAnswer: true,
      ...over,
    });

    it("is a listen event", () => {
      expect(opencodeAdapter.listenEvents).toContain("Ask");
    });

    it("sets the mapped need and waits; a timeout then an answer prints the reply", async () => {
      const t = setup({
        waits: [{ outcome: "timeout" }, { outcome: "answered", answer: { optionId: "once" } }],
      });
      const out = await opencodeAdapter.hook("Ask", input(), t.ctx);
      expect(out).toEqual({ stdout: '{"permission":{"decision":"once"}}', exitCode: 0 });
      expect(t.sets).toHaveLength(1);
      expect(t.sets[0]?.sessionId).toBe(session.id);
      expect(t.sets[0]?.need).toMatchObject({
        id: "per_1",
        kind: "permission",
        answerable: "here",
      });
      expect(t.waits).toHaveLength(2);
      expect(t.waits[0]).toMatchObject({ sessionId: session.id, id: "per_1" });
    });

    it("prints a form reply as JSON", async () => {
      const t = setup({ waits: [{ outcome: "answered", answer: { optionId: "Blue" } }] });
      const out = await opencodeAdapter.hook(
        "Ask",
        input({
          kind: "form",
          request: {
            id: "frm_x",
            title: "Questions",
            fields: [{ key: "q0", title: "Pick", type: "string", options: [{ value: "Blue" }] }],
          },
        }),
        t.ctx,
      );
      expect(JSON.parse(out.stdout)).toEqual({ form: { answer: { q0: "Blue" } } });
    });

    it("an in-window need is set but not waited for, and prints nothing", async () => {
      const t = setup();
      const out = await opencodeAdapter.hook("Ask", input({ canAnswer: false }), t.ctx);
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(t.sets[0]?.need.answerable).toBe("in-window");
      expect(t.waits).toEqual([]);
    });

    it("prints nothing when the need was cleared", async () => {
      const t = setup({ waits: [{ outcome: "cleared" }] });
      expect(await opencodeAdapter.hook("Ask", input(), t.ctx)).toEqual({
        stdout: "",
        exitCode: 0,
      });
      expect(t.waits).toHaveLength(1);
    });

    it("prints nothing when the answer does not fit", async () => {
      const t = setup({ waits: [{ outcome: "answered", answer: { optionId: "bogus" } }] });
      expect(await opencodeAdapter.hook("Ask", input(), t.ctx)).toEqual({
        stdout: "",
        exitCode: 0,
      });
    });

    it("prints nothing for an unknown kind or a request that is not one", async () => {
      const t = setup();
      expect((await opencodeAdapter.hook("Ask", input({ kind: "other" }), t.ctx)).stdout).toBe("");
      expect((await opencodeAdapter.hook("Ask", input({ request: {} }), t.ctx)).stdout).toBe("");
      expect(t.sets).toEqual([]);
    });

    it("needs.set throwing: nothing printed and no wait", async () => {
      const t = setup({ setError: true });
      expect(await opencodeAdapter.hook("Ask", input(), t.ctx)).toEqual({
        stdout: "",
        exitCode: 0,
      });
      expect(t.waits).toEqual([]);
    });

    it("needs.wait throwing once, then answered: waits 5s and never sets again", async () => {
      vi.useFakeTimers();
      try {
        const t = setup({
          waits: [new Error("closed"), { outcome: "answered", answer: { optionId: "reject" } }],
        });
        const pending = opencodeAdapter.hook("Ask", input(), t.ctx);
        await vi.advanceTimersByTimeAsync(4_900);
        expect(t.waits).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(200);
        const out = await pending;
        expect(t.waits).toHaveLength(2);
        expect(t.sets).toHaveLength(1);
        expect(out.stdout).toBe('{"permission":{"decision":"reject"}}');
      } finally {
        vi.useRealTimers();
      }
    });

    it("needs.wait throwing, then cleared: sets the need again and waits for the answer", async () => {
      vi.useFakeTimers();
      try {
        const t = setup({
          waits: [
            new Error("closed"),
            { outcome: "cleared" },
            { outcome: "answered", answer: { optionId: "once" } },
          ],
        });
        const pending = opencodeAdapter.hook("Ask", input(), t.ctx);
        await vi.advanceTimersByTimeAsync(5_100);
        const out = await pending;
        expect(t.sets).toHaveLength(2);
        expect(t.waits).toHaveLength(3);
        expect(out.stdout).toBe('{"permission":{"decision":"once"}}');
      } finally {
        vi.useRealTimers();
      }
    });

    it("a second cleared after the re-set stops without setting again", async () => {
      vi.useFakeTimers();
      try {
        const t = setup({
          waits: [new Error("closed"), { outcome: "cleared" }, { outcome: "cleared" }],
        });
        const pending = opencodeAdapter.hook("Ask", input(), t.ctx);
        await vi.advanceTimersByTimeAsync(5_100);
        expect((await pending).stdout).toBe("");
        expect(t.sets).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a plain cleared without an earlier error stops and sets nothing more", async () => {
      const t = setup({ waits: [{ outcome: "cleared" }] });
      expect((await opencodeAdapter.hook("Ask", input(), t.ctx)).stdout).toBe("");
      expect(t.sets).toHaveLength(1);
      expect(t.waits).toHaveLength(1);
    });

    it("Settled clears the need with its reason", async () => {
      const t = setup();
      const out = await opencodeAdapter.hook(
        "Settled",
        { sessionID: "ses_2", needId: "per_1", reason: "answered_elsewhere" },
        t.ctx,
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(t.clears).toEqual([
        { sessionId: session.id, id: "per_1", reason: "answered_elsewhere" },
      ]);
    });

    it("Settled maps an unknown reason to cancelled and ignores a missing id", async () => {
      const t = setup();
      await opencodeAdapter.hook(
        "Settled",
        { sessionID: "ses_2", needId: "per_1", reason: "whatever" },
        t.ctx,
      );
      await opencodeAdapter.hook("Settled", { sessionID: "ses_2", reason: "expired" }, t.ctx);
      expect(t.clears).toEqual([{ sessionId: session.id, id: "per_1", reason: "cancelled" }]);
    });

    it("Settled swallows a client that throws", async () => {
      const t = setup();
      const client = {
        ...t.ctx.client,
        "needs.clear": async () => {
          throw new Error("no");
        },
      } as unknown as ConvenoClient;
      await expect(
        opencodeAdapter.hook(
          "Settled",
          { sessionID: "ses_2", needId: "per_1", reason: "expired" },
          { client, hostPid: 9 },
        ),
      ).resolves.toEqual({ stdout: "", exitCode: 0 });
    });
  });
});

describe("a folder used without a terminal window", () => {
  const client = {
    "session.bind": async () => ({ session: null }),
    "turn.start": async () => ({}),
    "turn.end": async () => ({ messages: [] }),
  } as unknown as ConvenoClient;
  const run = (event: string) =>
    opencodeAdapter.hook(event, { sessionID: "ses_1", directory: home, hostPid: 9 }, { client });
  const used = () => webUse(fake.data).active(9, home);

  it("a prompt from the web page marks the folder", async () => {
    await run("Start");
    expect(await used()).toBe(true);
  });

  it("a prompt marks nothing while a terminal window is open, or when that is unknown", async () => {
    fake.window = true;
    await run("Start");
    fake.window = undefined;
    await run("Start");
    expect(await used()).toBe(false);
  });

  it("the end of a turn alone marks nothing (opencode run has just exited)", async () => {
    await run("Idle");
    expect(await used()).toBe(false);
  });

  it("marks the first prompt also before the daemon runs", async () => {
    const input = { sessionID: "ses_1", directory: home, hostPid: 9 };
    await opencodeAdapter.hookWithoutDaemon?.("Idle", input, {});
    expect(await used()).toBe(false);
    await opencodeAdapter.hookWithoutDaemon?.("Start", input, {});
    expect(await used()).toBe(true);
  });
});

describe("turnReport", () => {
  it("reads how the turn ended and the answer the plugin sends", () => {
    expect(turnReport({ outcome: "completed", finalText: "Done.", turnID: "msg_1" })).toEqual({
      outcome: "completed",
      finalText: "Done.",
      nativeTurnId: "msg_1",
    });
    expect(turnReport({ outcome: "interrupted" })).toEqual({ outcome: "interrupted" });
    // An older plugin sends no outcome: the end is only recorded.
    expect(turnReport({ sessionID: "s" })).toBeUndefined();
    expect(turnReport({ outcome: "nonsense" })).toBeUndefined();
  });
});
