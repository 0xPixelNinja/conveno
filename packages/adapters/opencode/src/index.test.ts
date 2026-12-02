import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEnv, ConvenoClient } from "@conveno/core";
import { parse } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opencodeAdapter } from "./index.js";
import { PLUGIN_MARKER, pluginSource } from "./plugin.js";
import { PLUGIN_MARKER_V2, pluginSourceV2 } from "./plugin-v2.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-oc-"));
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

describe("opencodeAdapter", () => {
  it("has the expected identity", () => {
    expect(opencodeAdapter.cli).toBe("opencode");
    expect(opencodeAdapter.deliveryTier).toBe("inbox");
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

  it("is idempotent when already installed", async () => {
    await seed("opencode.json", JSON.stringify({ mcp: { servers: { conveno: ENTRY } } }));
    expect(await mcpOnly(envFor())).toEqual([]);
  });

  it("rewrites a stale conveno entry", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { servers: { conveno: { type: "local", command: ["old"] } } } }),
    );
    const [c] = await opencodeAdapter.plan(envFor());
    expect(at(parsed(c?.after), "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("refuses a malformed config without changing it", async () => {
    await seed("opencode.json", '{"mcp": {');
    await expect(opencodeAdapter.plan(envFor())).rejects.toThrow(/Cannot read .*opencode\.json/);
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

  it("detect reads the version and handles a missing binary", async () => {
    const d = await opencodeAdapter.detect(envFor());
    expect(d).toMatchObject({ installed: true, version: "2.4.2" });
    const missing = await opencodeAdapter.detect(
      envFor(async () => {
        throw new Error("ENOENT");
      }),
    );
    expect(missing.installed).toBe(false);
    expect(missing.configPaths.length).toBe(2);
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

describe("opencodeAdapter V1 fallback", () => {
  const V1_ENTRY = { ...ENTRY, enabled: true };
  const v1Config = JSON.stringify({
    mcp: { other: { type: "local", command: ["a"], enabled: true } },
  });
  const ver = (v: string | null): AdapterEnv =>
    envFor(async () => {
      if (v === null) throw new Error("ENOENT");
      return { code: 0, stdout: `${v}\n` };
    });

  it("writes V1 for a 1.x version when the config uses V1 keys", async () => {
    await seed("opencode.json", v1Config);
    const [c] = await opencodeAdapter.plan(ver("1.19.6"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toEqual(V1_ENTRY);
    expect(at(after, "mcp", "servers")).toBeUndefined();
    expect(at(after, "mcp", "other")).toBeDefined();
  });

  it("writes V1 for a 1.x version with no config at all", async () => {
    const [c] = await opencodeAdapter.plan(ver("1.19.6"));
    expect(parsed(c?.after)).toEqual({ mcp: { conveno: V1_ENTRY } });
  });

  it("writes V1 for a 1.x version even when the config has mcp.servers", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { servers: { x: { type: "local", command: ["x"] } } } }),
    );
    const [c] = await opencodeAdapter.plan(ver("1.19.6"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toEqual(V1_ENTRY);
    expect(at(after, "mcp", "servers", "x")).toBeDefined();
  });

  it("unknown version: V1 when there is no mcp key", async () => {
    await seed("opencode.json", "{}");
    const [c] = await opencodeAdapter.plan(ver(null));
    expect(at(parsed(c?.after), "mcp", "conveno")).toEqual(V1_ENTRY);
  });

  it("unknown version: V1 when the config uses V1 keys or an empty mcp", async () => {
    await seed("opencode.json", v1Config);
    expect(at(parsed((await opencodeAdapter.plan(ver(null)))[0]?.after), "mcp", "conveno")).toEqual(
      V1_ENTRY,
    );
    await seed("opencode.json", '{"mcp":{}}');
    expect(at(parsed((await opencodeAdapter.plan(ver(null)))[0]?.after), "mcp", "conveno")).toEqual(
      V1_ENTRY,
    );
  });

  it("unknown version: V2 when the config has the mcp.servers envelope", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({ mcp: { servers: { x: { type: "local", command: ["x"] } } } }),
    );
    const [c] = await opencodeAdapter.plan(ver(null));
    expect(at(parsed(c?.after), "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("writes V2 for 2.2.0 and later even when the config has V1 keys", async () => {
    await seed("opencode.json", v1Config);
    for (const v of ["2.2.0", "2.4.2", "3.0.0"]) {
      const [c] = await opencodeAdapter.plan(ver(v));
      expect(at(parsed(c?.after), "mcp", "servers", "conveno")).toEqual(ENTRY);
    }
  });

  it("on 2.3.2 leaves other mcp.<name> entries alone and adds ours under mcp.servers", async () => {
    // A real 2.x config written in the legacy layout. OpenCode 2.3.2 reads both layouts and merges
    // them (packages/core/src/config/normalize.ts), so the legacy entries keep working.
    const text = `{
  // my servers
  "mcp": {
    "docs": { "type": "local", "command": ["npx", "-y", "docs-mcp"], "enabled": true },
    "remote": { "type": "remote", "url": "https://example.com/mcp" }
  }
}
`;
    await seed("opencode.jsonc", text);
    const [c] = await opencodeAdapter.plan(ver("2.3.2"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
    expect(at(after, "mcp", "docs")).toEqual({
      type: "local",
      command: ["npx", "-y", "docs-mcp"],
      enabled: true,
    });
    expect(at(after, "mcp", "remote", "url")).toBe("https://example.com/mcp");
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(c?.after).toContain("// my servers");
    expect(c?.description).toContain("mcp.servers.conveno");
    // Planning again on the result finds nothing to do, and uninstall leaves the legacy entries.
    await seed("opencode.jsonc", c?.after ?? "");
    expect(await mcpOnly(ver("2.3.2"))).toEqual([]);
    const [u] = await opencodeAdapter.uninstallPlan(ver("2.3.2"));
    expect(at(parsed(u?.after), "mcp", "docs", "enabled")).toBe(true);
    expect(at(parsed(u?.after), "mcp", "servers", "conveno")).toBeUndefined();
  });

  it("treats 2.1.9 as V1", async () => {
    await seed("opencode.json", "{}");
    const [c] = await opencodeAdapter.plan(ver("2.1.9"));
    expect(at(parsed(c?.after), "mcp", "conveno")).toEqual(V1_ENTRY);
  });

  it("is idempotent for an installed V1 entry on an old version", async () => {
    await seed("opencode.json", JSON.stringify({ mcp: { conveno: V1_ENTRY } }));
    // Only the plugin is left to add on 1.x.
    const changes = await opencodeAdapter.plan(ver("1.19.6"));
    expect(changes.map((c) => c.component)).toEqual(["hooks"]);
  });

  it("moves a V1 entry to V2 on a new version", async () => {
    await seed("opencode.json", JSON.stringify({ mcp: { conveno: V1_ENTRY } }));
    const [c] = await opencodeAdapter.plan(ver("2.4.2"));
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "conveno")).toEqual(ENTRY);
  });

  it("uninstall removes a V1 entry and keeps the rest", async () => {
    await seed(
      "opencode.jsonc",
      `{ // c\n "mcp": { "other": { "type": "local", "command": ["a"] }, "conveno": ${JSON.stringify(V1_ENTRY)} } }`,
    );
    const [c] = await opencodeAdapter.uninstallPlan(envFor());
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "other")).toBeDefined();
    expect(c?.after).toContain("// c");
  });

  it("uninstall removes both shapes when both exist", async () => {
    await seed(
      "opencode.json",
      JSON.stringify({
        mcp: {
          conveno: V1_ENTRY,
          servers: { conveno: ENTRY, keep: { type: "local", command: ["k"] } },
        },
      }),
    );
    const [c] = await opencodeAdapter.uninstallPlan(envFor());
    const after = parsed(c?.after);
    expect(at(after, "mcp", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "conveno")).toBeUndefined();
    expect(at(after, "mcp", "servers", "keep")).toBeDefined();
  });
});

describe("change component and kind", () => {
  it("marks a first install as an addition of the MCP server", async () => {
    const changes = await mcpOnly(envFor());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "add"]]);
  });
  it("marks a stale conveno entry as an update", async () => {
    await seed(
      "opencode.json",
      '{"mcp":{"servers":{"conveno":{"type":"local","command":["/old/conveno","mcp","--cli","opencode"]}}}}',
    );
    const changes = await mcpOnly(envFor());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "update"]]);
  });
  it("marks an entry in the other config shape as an update", async () => {
    await seed(
      "opencode.json",
      '{"mcp":{"conveno":{"type":"local","command":["conveno"],"enabled":true}}}',
    );
    const changes = await mcpOnly(envFor());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "update"]]);
  });
  it("marks an uninstall change as a removal", async () => {
    await seed("opencode.json", `{"mcp":{"servers":{"conveno":${JSON.stringify(ENTRY)}}}}`);
    const changes = await opencodeAdapter.uninstallPlan(envFor());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "remove"]]);
  });
});

describe("plugin (OpenCode 1.x)", () => {
  const pluginFile = () => join(home, ".config", "opencode", "plugins", "conveno.js");
  const v1 = (): AdapterEnv => envFor(async () => ({ code: 0, stdout: "1.19.6\n" }));

  it("is planned for 1.x with the conveno command baked in", async () => {
    const changes = await opencodeAdapter.plan(v1());
    const plugin = changes.find((c) => c.path === pluginFile());
    expect(plugin?.component).toBe("hooks");
    expect(plugin?.kind).toBe("add");
    expect(plugin?.before).toBeNull();
    expect(plugin?.after).toBe(pluginSource(["conveno"]));
    expect(plugin?.after.startsWith(PLUGIN_MARKER)).toBe(true);
    expect(plugin?.after).toContain('const COMMAND = ["conveno"];');
  });

  it("is not planned for an unknown version", async () => {
    const unknown = await opencodeAdapter.plan(envFor(async () => ({ code: 1, stdout: "" })));
    expect(unknown.some((c) => c.path === pluginFile())).toBe(false);
  });

  it("is idempotent, updates a stale copy, and refuses a file it did not write", async () => {
    await mkdir(join(home, ".config", "opencode", "plugins"), { recursive: true });
    await writeFile(pluginFile(), pluginSource(["conveno"]));
    expect((await opencodeAdapter.plan(v1())).some((c) => c.path === pluginFile())).toBe(false);
    await writeFile(pluginFile(), pluginSource(["/old/conveno"]));
    const update = (await opencodeAdapter.plan(v1())).find((c) => c.path === pluginFile());
    expect(update?.kind).toBe("update");
    await writeFile(pluginFile(), "export const Mine = async () => ({})\n");
    await expect(opencodeAdapter.plan(v1())).rejects.toThrow(/not written by Conveno/);
  });

  it("uninstall deletes our plugin file and leaves someone else's", async () => {
    await mkdir(join(home, ".config", "opencode", "plugins"), { recursive: true });
    await writeFile(pluginFile(), pluginSource(["conveno"]));
    const [c] = (await opencodeAdapter.uninstallPlan(envFor())).filter(
      (x) => x.path === pluginFile(),
    );
    expect(c?.deleteFile).toBe(true);
    expect(c?.kind).toBe("remove");
    await writeFile(pluginFile(), "export const Mine = async () => ({})\n");
    expect(
      (await opencodeAdapter.uninstallPlan(envFor())).some((x) => x.path === pluginFile()),
    ).toBe(false);
    expect(await readFile(pluginFile(), "utf8")).toContain("Mine");
  });

  it("reports delivery tiers by version", () => {
    const tiers = (version?: string) =>
      opencodeAdapter.delivery?.({
        installed: true,
        configPaths: [],
        ...(version ? { version } : {}),
      });
    const on = { nextTurn: false, endOfTurn: true, idleWake: true };
    expect(tiers("1.19.6")).toEqual(on);
    expect(tiers("2.4.3")).toEqual(on);
    expect(tiers("2.1.0")).toEqual(on);
    expect(tiers("2.3.2")).toEqual(on);
    expect(tiers()).toEqual({ nextTurn: false, endOfTurn: false, idleWake: false });
  });

  it("the plugin source parses as an ES module exporting one function", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conveno-oc-plugin-"));
    const file = join(dir, "conveno.mjs");
    await writeFile(file, pluginSource(["node", "C:\\x y\\bin.js"]));
    const mod = await import(file);
    expect(Object.keys(mod)).toEqual(["ConvenoPlugin"]);
    expect(typeof mod.ConvenoPlugin).toBe("function");
    const hooks = await mod.ConvenoPlugin({ client: {} });
    expect(typeof hooks.event).toBe("function");
    await hooks.dispose();
    await rm(dir, { recursive: true, force: true });
  });
});

describe("plugin (OpenCode 2.x)", () => {
  const pluginFile = () => join(home, ".config", "opencode", "plugins", "conveno.js");
  const v2 = (): AdapterEnv => envFor(async () => ({ code: 0, stdout: "2.4.3\n" }));
  const v1 = (): AdapterEnv => envFor(async () => ({ code: 0, stdout: "1.19.6\n" }));

  it("is planned for 2.x with its own source", async () => {
    const plugin = (await opencodeAdapter.plan(v2())).find((c) => c.path === pluginFile());
    expect(plugin?.component).toBe("hooks");
    expect(plugin?.kind).toBe("add");
    expect(plugin?.after).toBe(pluginSourceV2(["conveno"]));
    expect(plugin?.after.startsWith(PLUGIN_MARKER_V2)).toBe(true);
    expect(plugin?.after).toContain('const COMMAND = ["conveno"];');
    expect(plugin?.description).toContain("2.x");
  });

  it("swaps our 1.x plugin for the 2.x one and back, and is idempotent", async () => {
    await mkdir(join(home, ".config", "opencode", "plugins"), { recursive: true });
    await writeFile(pluginFile(), pluginSource(["conveno"]));
    const up = (await opencodeAdapter.plan(v2())).find((c) => c.path === pluginFile());
    expect(up?.kind).toBe("update");
    expect(up?.after).toBe(pluginSourceV2(["conveno"]));
    await writeFile(pluginFile(), pluginSourceV2(["conveno"]));
    expect((await opencodeAdapter.plan(v2())).some((c) => c.path === pluginFile())).toBe(false);
    const down = (await opencodeAdapter.plan(v1())).find((c) => c.path === pluginFile());
    expect(down?.after).toBe(pluginSource(["conveno"]));
  });

  it("refuses a file it did not write and uninstalls only its own", async () => {
    await mkdir(join(home, ".config", "opencode", "plugins"), { recursive: true });
    await writeFile(pluginFile(), "export default { id: 'mine', setup() {} }\n");
    await expect(opencodeAdapter.plan(v2())).rejects.toThrow(/not written by Conveno/);
    expect((await opencodeAdapter.uninstallPlan(v2())).some((x) => x.path === pluginFile())).toBe(
      false,
    );
    await writeFile(pluginFile(), pluginSourceV2(["conveno"]));
    const [c] = (await opencodeAdapter.uninstallPlan(v2())).filter((x) => x.path === pluginFile());
    expect(c?.deleteFile).toBe(true);
    expect(c?.before).toBe(pluginSourceV2(["conveno"]));
  });

  it("parses as an ES module whose default export is { id, setup }", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conveno-oc-plugin-"));
    const file = join(dir, "conveno.mjs");
    await writeFile(file, pluginSourceV2(["node", "C:\\x y\\bin.js"]));
    const mod = await import(file);
    expect(Object.keys(mod)).toEqual(["default"]);
    expect(mod.default.id).toBe("conveno");
    await rm(dir, { recursive: true, force: true });
  });

  it("listens for execution events, skips other sessions, and prompts with what the hook prints", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conveno-oc-plugin-"));
    const script = join(dir, "fake-conveno.mjs");
    // Prints a prompt for Idle and nothing for any other event.
    await writeFile(
      script,
      'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const i=JSON.parse(s);if(i.hook_event_name==="Idle")process.stdout.write("CONTINUE "+i.sessionID+" "+i.directory);});\n',
    );
    const file = join(dir, "conveno.mjs");
    await writeFile(file, pluginSourceV2([process.execPath, script]));
    const mod = await import(file);

    const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = [];
    let push: (e: unknown) => void = () => undefined;
    let subscribed: { types?: string[] } | undefined;
    const ctx = {
      location: { directory: "/here" },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
          ...(sessionID === "sub" ? { parentID: "ses_main" } : {}),
          location: { directory: sessionID === "elsewhere" ? "/other" : "/here" },
        }),
        prompt: async (p: { sessionID: string; text: string; delivery?: string }) => {
          prompts.push(p);
        },
      },
      event: {
        subscribe: (o: { types?: string[]; signal: AbortSignal }) => {
          subscribed = o;
          return {
            async *[Symbol.asyncIterator]() {
              const queue: unknown[] = [];
              let wake: (() => void) | undefined;
              push = (e) => {
                queue.push(e);
                wake?.();
              };
              while (!o.signal.aborted) {
                if (queue.length === 0) await new Promise<void>((r) => (wake = r));
                const next = queue.shift();
                if (next) yield next;
              }
            },
          };
        },
      },
    };
    const cleanup = mod.default.setup(ctx);
    expect(subscribed?.types).toEqual([
      "session.execution.started",
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
      "session.deleted",
    ]);
    const ended = (sessionID: string) => ({
      type: "session.execution.succeeded",
      data: { sessionID },
    });
    push(ended("elsewhere"));
    push(ended("sub"));
    push(ended("ses_main"));
    for (let i = 0; i < 100 && prompts.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(prompts).toEqual([
      { sessionID: "ses_main", text: "CONTINUE ses_main /here", delivery: "queue" },
    ]);
    cleanup();
    await rm(dir, { recursive: true, force: true });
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
    orchestrator: null,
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
    expect(opencodeAdapter.listenEvents).toEqual(["Listen"]);
  });
});
