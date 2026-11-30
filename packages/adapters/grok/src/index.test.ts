import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AdapterEnv, ConfigChange } from "@conveno/core";
import { parse } from "@decimalturn/toml-patch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import grokDefault, { grokAdapter as grok } from "./index.js";

interface Doc {
  mcp_servers: Record<string, { command: string; args: string[] }>;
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

const read = (p: string) => readFile(p, "utf8");
const toml = async (p = cfg()) => parse(await read(p)) as Doc;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-grok-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("metadata", () => {
  it("is exported by name and as default; delivery is through the inbox", async () => {
    expect(grokDefault).toBe(grok);
    expect(grok.cli).toBe("grok");
    expect(grok.deliveryTier).toBe("inbox");
    expect(await grok.hook("UserPromptSubmit", {}, {} as never)).toEqual({
      stdout: "",
      exitCode: 0,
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
  });
});

describe("plan", () => {
  it("creates the file from nothing", async () => {
    const [c, ...rest] = await grok.plan(env());
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ component: "mcp", kind: "add", path: cfg(), before: null });
    expect(c?.after).toBe(
      [
        "[mcp_servers.conveno]",
        'command = "conveno"',
        'args = ["mcp", "--cli", "grok"]',
        "",
        "[[permission.rules]]",
        'action = "allow"',
        'tool = "mcp"',
        'pattern = "conveno__*"',
        "",
      ].join("\n"),
    );
  });

  it("appends to an existing file without touching a byte of it", async () => {
    const original =
      '# my grok\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "o"\n\n[[permission.rules]]\naction = "deny"\ntool = "bash"\npattern = "rm *"\n';
    await put(cfg(), original);
    const [c] = await grok.plan(env());
    expect(c?.after.startsWith(original)).toBe(true);
    const t = parse(c?.after ?? "") as Doc;
    expect(t.mcp_servers.other?.command).toBe("o");
    expect(t.permission.rules).toHaveLength(2);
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
    const [c] = await grok.plan(env());
    expect(c?.kind).toBe("update");
    const t = parse(c?.after ?? "") as Doc;
    expect(t.permission.rules).toEqual([{ action: "allow", tool: "mcp", pattern: "conveno__*" }]);
    expect((c?.after.match(/\[mcp_servers\.conveno\]/g) ?? []).length).toBe(1);
  });

  it("replaces a stale conveno command instead of duplicating it", async () => {
    await apply(await grok.plan(env({ conveno: { command: ["/old/conveno"] } })));
    await apply(await grok.plan(env({ conveno: { command: ["/new/conveno"] } })));
    const t = await toml();
    expect(t.mcp_servers.conveno).toEqual({
      command: "/new/conveno",
      args: ["mcp", "--cli", "grok"],
    });
    expect(t.permission.rules).toHaveLength(1);
  });

  it("splits a node entry point into command and args", async () => {
    const e = env({ conveno: { command: ["/opt/my node/node", "/c/cli.js"] } });
    await apply(await grok.plan(e));
    expect((await toml()).mcp_servers.conveno).toEqual({
      command: "/opt/my node/node",
      args: ["/c/cli.js", "mcp", "--cli", "grok"],
    });
    expect(await grok.plan(e)).toEqual([]);
  });

  it("writes Windows paths as TOML escapes and keeps CRLF", async () => {
    const e = env({
      platform: "win32",
      conveno: { command: ["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\Dev User\\bin.js"] },
    });
    await put(cfg(), 'model = "x"\r\n');
    const [c] = await grok.plan(e);
    expect(c?.after.startsWith('model = "x"\r\n\r\n[mcp_servers.conveno]\r\n')).toBe(true);
    expect(c?.after).not.toMatch(/[^\r]\n/);
    expect(c?.after).toContain('command = "C:\\\\Program Files\\\\nodejs\\\\node.exe"');
    await apply([c as ConfigChange]);
    expect((await toml()).mcp_servers.conveno?.args[0]).toBe("C:\\Users\\Dev User\\bin.js");
    expect(await grok.plan(e)).toEqual([]);
  });

  it("falls back to a patch when permission rules are written inline", async () => {
    await put(cfg(), '[permission]\nrules = [\n  { action = "ask", tool = "edit" },\n]\n');
    const [c] = await grok.plan(env());
    const t = parse(c?.after ?? "") as Doc;
    expect(t.permission.rules).toEqual([
      { action: "ask", tool: "edit" },
      { action: "allow", tool: "mcp", pattern: "conveno__*" },
    ]);
  });

  it("refuses malformed TOML and leaves the file alone", async () => {
    await put(cfg(), "model = = oops\n");
    await expect(grok.plan(env())).rejects.toThrow(/Cannot parse .*config\.toml as TOML/);
    expect(await read(cfg())).toBe("model = = oops\n");
    await expect(grok.uninstallPlan(env())).rejects.toThrow(/Cannot parse/);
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
    expect(await grok.uninstallPlan(env())).toEqual([]);
  });

  it("keeps a permission rule that only looks like ours", async () => {
    await put(
      cfg(),
      '[[permission.rules]]\naction = "allow"\ntool = "mcp"\npattern = "conveno__*"\nnote = "mine"\n',
    );
    const [c] = await grok.plan(env());
    await apply([c as ConfigChange]);
    await apply(await grok.uninstallPlan(env()));
    expect((await toml()).permission.rules).toEqual([
      { action: "allow", tool: "mcp", pattern: "conveno__*", note: "mine" },
    ]);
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
    expect((await grok.plan(env())).map((c) => [c.component, c.kind])).toEqual([["mcp", "add"]]);
    await apply(await grok.plan(env()));
    expect(
      (await grok.plan(env({ conveno: { command: ["/new"] } }))).map((c) => [c.component, c.kind]),
    ).toEqual([["mcp", "update"]]);
    expect((await grok.uninstallPlan(env())).map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "remove"],
    ]);
  });
});
