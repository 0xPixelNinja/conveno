// The tools the user chose: saved, migrated, and followed by doctor and setup.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import claudeAdapter from "@conveno/adapter-claude";
import { type ConfigChange, dataPaths, readSettings, writeSettings } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { fakeAdapter, type TestCtx, testCtx } from "./test-utils.js";
import { chosenTools, saveChoice } from "./tools.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

/** `chosen` null: nothing saved yet. */
const make = async (over: Parameters<typeof testCtx>[0], chosen: Parameters<typeof testCtx>[1]) => {
  const c = await testCtx(over, chosen);
  ctxs.push(c);
  return c;
};
const settingsOf = (c: TestCtx) => readSettings(dataPaths(c.platform, c.dataDir).settings);

const add = (component: ConfigChange["component"]): ConfigChange => ({
  component,
  kind: "add",
  path: "/x",
  before: null,
  after: "",
  description: "x",
});
/** A tool that has Conveno's setup (empty plan) or not (the plan adds it). */
const tool = (cli: "claude" | "codex" | "grok", connected: boolean, installed = true) =>
  fakeAdapter({
    cli,
    displayName: cli,
    deliveryTier: "next_turn",
    detect: async () => ({ installed, version: "1.0.0", configPaths: [] }),
    plan: async () => (connected ? [] : [add("mcp"), add("hooks")]),
  });
const execClaude = async (_cmd: string, args: string[]) =>
  args[0] === "--version" ? { code: 0, stdout: "2.1.4\n" } : { code: 1, stdout: "" };

describe("the saved choice", () => {
  it("is taken once from the tools that have Conveno's setup, program on PATH or not", async () => {
    const c = await make(
      { adapters: [tool("claude", true), tool("codex", false), tool("grok", true, false)] },
      null,
    );
    expect(settingsOf(c).tools).toBeUndefined();
    expect(await chosenTools(c)).toEqual(["claude", "grok"]);
    expect(settingsOf(c).tools).toEqual(["claude", "grok"]);
    // Saved now: a tool connected later by hand does not join it.
    c.adapters = [tool("claude", true), tool("codex", true), tool("grok", true)];
    expect(await chosenTools(c)).toEqual(["claude", "grok"]);
  });

  it("is empty, and saves nothing, when nothing is set up yet", async () => {
    const c = await make({ adapters: [tool("claude", false)] }, null);
    expect(await chosenTools(c)).toEqual([]);
    expect(settingsOf(c).tools).toBeUndefined();
  });

  it("saveChoice keeps a lead that is still chosen and clears one that was dropped", async () => {
    const c = await make({ adapters: [tool("claude", true)] }, null);
    saveChoice(c, ["claude", "codex"], "codex");
    expect(settingsOf(c)).toEqual({ tools: ["claude", "codex"], leadCli: "codex" });
    saveChoice(c, ["claude", "codex"]);
    expect(settingsOf(c).leadCli).toBe("codex");
    saveChoice(c, ["claude"]);
    expect(settingsOf(c)).toEqual({ tools: ["claude"] });
  });
});

describe("doctor follows the choice", () => {
  const broken = fakeAdapter({
    cli: "codex",
    displayName: "Codex",
    deliveryTier: "next_turn",
    plan: async () => {
      throw new Error("bad toml");
    },
  });

  it("does not warn about, or fail for, a tool that was not chosen", async () => {
    const c = await make({ adapters: [tool("claude", true), broken] }, ["claude"]);
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("not set up (not chosen)");
    expect(c.errText()).not.toContain("Codex");
    expect(c.outText()).toContain("1 ok");
  });

  it("still fails for a chosen tool", async () => {
    const c = await make({ adapters: [tool("claude", true), broken] }, ["claude", "codex"]);
    expect(await main(["doctor"], c)).toBe(1);
    expect(c.errText()).toContain("Codex config could not be read");
  });

  it("still looks at a tool it is asked about with --cli", async () => {
    const c = await make({ adapters: [tool("claude", true), broken] }, ["claude"]);
    expect(await main(["doctor", "--cli", "codex"], c)).toBe(1);
  });
});

describe("setup --yes follows the choice", () => {
  it("uses the saved tools", async () => {
    const c = await make({ adapters: [claudeAdapter], exec: execClaude }, ["claude"]);
    expect(await main(["setup", "--yes"], c)).toBe(0);
    expect(await readFile(join(c.home, ".claude.json"), "utf8")).toContain("conveno");
    expect(settingsOf(c).tools).toEqual(["claude"]);
  });

  it("asks for --cli when nothing is saved, and lists the choices", async () => {
    const c = await make({ adapters: [claudeAdapter], exec: execClaude }, null);
    expect(await main(["setup", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("No AI tools are chosen yet");
    expect(c.errText()).toContain("--cli claude");
    expect(await main(["init", "--yes"], c)).toBe(2);
  });

  it("adds --cli to the saved choice and keeps the lead", async () => {
    const c = await make(
      { adapters: [claudeAdapter, tool("codex", false)], exec: execClaude },
      null,
    );
    writeSettings(dataPaths(c.platform, c.dataDir).settings, {
      tools: ["codex"],
      leadCli: "codex",
    });
    expect(await main(["setup", "--yes", "--cli", "claude"], c)).toBe(0);
    expect(settingsOf(c)).toEqual({
      acpAdapterNpx: true,
      tools: ["codex", "claude"],
      leadCli: "codex",
    });
  });

  it("adding a tool with --cli later keeps the earlier tools and the lead", async () => {
    const c = await make({ adapters: [claudeAdapter, tool("grok", true)], exec: execClaude }, [
      "claude",
    ]);
    expect(await main(["setup", "--yes", "--cli", "claude", "--lead", "claude"], c)).toBe(0);
    expect(settingsOf(c)).toEqual({ acpAdapterNpx: true, tools: ["claude"], leadCli: "claude" });
    // Grok is already set up in this test, so this takes the "nothing to change" path.
    expect(await main(["setup", "--yes", "--cli", "grok"], c)).toBe(0);
    expect(settingsOf(c)).toEqual({
      acpAdapterNpx: true,
      tools: ["claude", "grok"],
      leadCli: "claude",
    });
    // A lead from the saved choice may be named with a newer --cli.
    expect(await main(["setup", "--yes", "--cli", "grok", "--lead", "claude"], c)).toBe(0);
    expect(settingsOf(c).leadCli).toBe("claude");
  });

  it("does not save the choice on a dry run, and refuses a lead outside it", async () => {
    const c = await make({ adapters: [claudeAdapter], exec: execClaude }, null);
    expect(await main(["setup", "--dry-run", "--cli", "claude"], c)).toBe(0);
    expect(settingsOf(c).tools).toBeUndefined();
    expect(await main(["setup", "--yes", "--cli", "claude", "--lead", "codex"], c)).toBe(2);
    expect(c.errText()).toContain("codex is not one of the chosen AI tools");
  });

  it("leaves the tools that were not chosen alone", async () => {
    const c = await make({ adapters: [claudeAdapter, tool("codex", false)], exec: execClaude }, [
      "claude",
    ]);
    expect(await main(["setup", "--yes"], c)).toBe(0);
    expect(c.outText()).not.toContain("codex");
  });
});

describe("uninstall", () => {
  it("forgets the chosen tools, so doctor sees a fresh install", async () => {
    const c = await make({ adapters: [claudeAdapter], exec: execClaude }, null);
    expect(await main(["setup", "--yes", "--cli", "claude"], c)).toBe(0);
    expect(settingsOf(c).tools).toEqual(["claude"]);
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    expect(settingsOf(c).tools).toBeUndefined();
    expect(settingsOf(c).leadCli).toBeUndefined();
    c.stdout.length = 0;
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("Conveno is not set up. Type conveno to set it up.");
    expect(c.outText()).not.toContain("daemon start");
    expect(c.outText()).not.toContain("missing the MCP server");
    expect(c.outText()).not.toContain("! claude");
  });
});

describe("a faked platform", () => {
  // On a Windows host a faked win32 path is a real path, so there is nothing to guard against.
  it.skipIf(process.platform === "win32")(
    "never writes the settings to a path built for another platform",
    async () => {
      const c = await make({ platform: "win32", adapters: [tool("claude", true)] }, null);
      expect(await chosenTools(c)).toEqual(["claude"]);
      saveChoice(c, ["claude"], "claude");
      expect(existsSync(dataPaths("win32", c.dataDir).settings)).toBe(false);
      expect(existsSync(join(c.dataDir, "settings.json"))).toBe(false);
    },
  );
});
