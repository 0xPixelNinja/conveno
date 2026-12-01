import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import codexAdapter from "@conveno/adapter-codex";
import type { ConfigChange } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { fakeAdapter, type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const make = async (over: Parameters<typeof testCtx>[0] = {}) => {
  const c = await testCtx(over);
  ctxs.push(c);
  return c;
};

const change = (
  component: ConfigChange["component"],
  kind: ConfigChange["kind"],
): ConfigChange => ({
  component,
  kind,
  path: "/x",
  before: null,
  after: "",
  description: "Whatever wording an adapter chooses, with hook and MCP in it.",
});

/** An adapter with hooks whose plan is the given changes. */
const planned = (...changes: ConfigChange[]) =>
  fakeAdapter({
    cli: "codex",
    displayName: "Codex",
    deliveryTier: "next_turn",
    plan: async () => changes,
  });

describe("doctor: configured, not configured, needs an update", () => {
  it("is quiet about a CLI whose plan is empty", async () => {
    const c = await make({ adapters: [planned()] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).not.toContain("Codex is missing");
    expect(c.errText()).not.toContain("needs an update");
  });

  it("says a CLI that was never set up is missing the MCP server and the hooks", async () => {
    const c = await make({ adapters: [planned(change("mcp", "add"), change("hooks", "add"))] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("not configured");
    expect(c.outText()).not.toContain("needs update");
    expect(c.errText()).toContain("Codex is missing the MCP server and the hooks.");
    expect(c.errText()).toContain("conveno init");
  });

  it("says an out of date MCP entry needs an update, not that it is missing", async () => {
    const c = await make({ adapters: [planned(change("mcp", "update"))] });
    expect(await main(["doctor"], c)).toBe(0);
    const out = c.outText();
    expect(out).toContain("needs update");
    expect(out).not.toContain("not configured");
    expect(out).toContain("needs an update");
    const err = c.errText();
    expect(err).toContain("Codex needs an update.");
    expect(err).toContain("the MCP server");
    expect(err).not.toContain("is missing");
    expect(err).toContain("fix  Run conveno init");
    expect(out).toMatch(/^0 ok, 2 warnings, 0 problems$/m);
  });

  it("separates the parts: hooks missing and the MCP entry out of date", async () => {
    const c = await make({ adapters: [planned(change("mcp", "update"), change("hooks", "add"))] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain(
      "Codex is missing the hooks and needs an update to the MCP server.",
    );
  });

  it("does not call a part out of date when only the other one is", async () => {
    const c = await make({ adapters: [planned(change("hooks", "update"))] });
    await main(["doctor"], c);
    const row =
      c
        .outText()
        .split("\n")
        .find((l) => l.includes("codex")) ?? "";
    expect(row).toMatch(/yes\s+needs update/);
  });

  it("does not read the description to decide", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({
          cli: "codex",
          displayName: "Codex",
          deliveryTier: "next_turn",
          plan: async () => [{ ...change("mcp", "update"), description: "Add hooks and Add MCP" }],
        }),
      ],
    });
    await main(["doctor"], c);
    expect(c.errText()).toContain("Codex needs an update.");
    expect(c.errText()).not.toContain("the hooks");
  });

  it("treats an adapter without hooks (inbox) by its MCP part alone", async () => {
    const c = await make({
      adapters: [fakeAdapter({ plan: async () => [change("mcp", "update")] })],
    });
    await main(["doctor"], c);
    expect(c.errText()).toContain("Fake CLI needs an update.");
    expect(c.outText()).toMatch(/needs update\s+n\/a/);
  });
});

describe("doctor --cli", () => {
  const broken = () =>
    fakeAdapter({
      cli: "codex",
      displayName: "Codex",
      plan: async () => {
        throw new Error("config is not valid TOML");
      },
    });
  const fine = () => fakeAdapter({ cli: "opencode", displayName: "OpenCode" });

  it("judges only the CLIs it is given", async () => {
    const c = await make({ adapters: [broken(), fine()] });
    expect(await main(["doctor"], c)).toBe(1);
    const only = await make({ adapters: [broken(), fine()] });
    expect(await main(["doctor", "--cli", "opencode"], only)).toBe(0);
    expect(only.outText()).not.toContain("Codex");
    expect(only.errText()).not.toContain("Codex");
  });

  it("still fails for a listed CLI that has a problem", async () => {
    const c = await make({ adapters: [broken(), fine()] });
    expect(await main(["doctor", "--cli", "codex,opencode"], c)).toBe(1);
  });

  it("refuses a CLI name it does not know", async () => {
    const c = await make({ adapters: [fine()] });
    expect(await main(["doctor", "--cli", "nope"], c)).toBe(2);
    expect(c.errText()).toContain('Unknown CLI "nope"');
  });
});

describe("doctor after an upgrade that adds default_tools_approval_mode (Codex)", () => {
  it("reports needs an update, and the plan changes only the missing line", async () => {
    const c = await make({ adapters: [codexAdapter] });
    const codexVersion = async () => ({ code: 0, stdout: "codex-cli 0.99.1\n" });
    const ctx = { ...c, exec: codexVersion };
    // A 0.1.0 install: the full entry and both hooks, without the approval mode.
    expect(await main(["init", "--yes"], ctx)).toBe(0);
    const config = join(c.home, ".codex", "config.toml");
    const text = await readFile(config, "utf8");
    await writeFile(config, text.replace(/^default_tools_approval_mode.*\n/m, ""));
    c.stdout.length = 0;
    c.stderr.length = 0;

    expect(await main(["doctor"], ctx)).toBe(0);
    expect(c.outText()).toMatch(/codex\s+Codex\s+\S+\s+needs update\s+yes/);
    expect(c.errText()).toContain("Codex needs an update.");
    expect(c.errText()).not.toContain("is missing");
    expect(c.errText()).toContain("conveno init");

    // What init would write: the one new line and nothing else.
    c.stdout.length = 0;
    expect(await main(["init", "--dry-run"], ctx)).toBe(0);
    const added = c
      .outText()
      .split("\n")
      .filter((l) => /^\s*\+(?!\+\+)/.test(l));
    expect(added.map((l) => l.trim())).toEqual(['+default_tools_approval_mode = "approve"']);

    // init repairs it, and doctor is green.
    expect(await main(["init", "--yes"], ctx)).toBe(0);
    c.stdout.length = 0;
    c.stderr.length = 0;
    await main(["doctor"], ctx);
    expect(c.errText()).not.toContain("Codex needs an update");
    expect(c.errText()).not.toContain("Codex is missing");
    expect(c.outText()).toContain("1 ok");
  });
});

describe("doctor: CLI versions against compat.json", () => {
  /** A fully configured Codex that reports the given version. */
  const codexAt = (version: string | undefined) =>
    fakeAdapter({
      cli: "codex",
      displayName: "Codex",
      deliveryTier: "next_turn",
      detect: async () => ({ installed: true, version, binary: "codex", configPaths: [] }),
    });
  const tested = "0.172.0";
  const minimum = "0.150.0";
  const compat = { codex: { verified: tested, minimum } };

  it("is quiet about the tested version", async () => {
    const c = await make({ compat, adapters: [codexAt(tested)] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).not.toContain("newer than");
    expect(c.errText()).not.toContain("older than");
    // The daemon is not running in the test, so that is the one warning.
    expect(c.outText()).toMatch(/1 ok, 1 warning, 0 problems/);
  });

  it("notes a patch release ahead of the tested one without a warning", async () => {
    const newer = "0.172.1";
    const c = await make({ compat, adapters: [codexAt(newer)] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain(`newer than tested (${tested})`);
    expect(c.errText()).not.toContain("is newer than the");
    expect(c.outText()).toMatch(/1 ok, 1 warning, 0 problems/);
  });

  it("warns, without failing, about a minor version newer than the tested one", async () => {
    const newer = "0.173.0";
    const c = await make({ compat, adapters: [codexAt(newer)] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain(`newer than tested (${tested})`);
    expect(c.errText()).toContain(
      `Codex ${newer} is newer than the ${tested} Conveno was tested with.`,
    );
    expect(c.outText()).toMatch(/0 ok, 2 warnings, 0 problems/);
  });

  it("reports a version older than the minimum as a problem, with an upgrade hint", async () => {
    const older = "0.149.9";
    const c = await make({ compat, adapters: [codexAt(older)] });
    expect(await main(["doctor"], c)).toBe(1);
    expect(c.outText()).toContain(`older than the minimum ${minimum}`);
    expect(c.errText()).toContain(`Codex ${older} is older than Conveno supports`);
    expect(c.errText()).toContain(`Conveno needs Codex ${minimum} or newer.`);
    expect(c.errText()).toContain("Upgrade Codex");
    expect(c.errText()).toContain("e_cli_old");
    expect(c.outText()).toMatch(/1 problem/);
  });

  it("says nothing when the CLI reports no version", async () => {
    const c = await make({ compat, adapters: [codexAt(undefined)] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).not.toContain("newer than");
    expect(c.errText()).not.toContain("older than");
  });
});

describe("doctor --verbose", () => {
  const part = (name: string, kind: "add" | "update") => ({ name, kind });
  const withParts = (
    component: ConfigChange["component"],
    kind: ConfigChange["kind"],
    parts: ReturnType<typeof part>[],
  ): ConfigChange => ({ ...change(component, kind), parts });

  it("adds nothing to the default output", async () => {
    const c = await make({ adapters: [planned(change("mcp", "add"))] });
    await main(["doctor"], c);
    expect(c.outText()).not.toContain("WHAT CONVENO ADDED");
  });

  it("names each piece, so one old hook does not hide the others", async () => {
    // The blank-home plan lists every piece; the real plan has Stop old and the MCP server missing.
    const full = [
      withParts("mcp", "add", [part("MCP server", "add")]),
      withParts("hooks", "add", [part("SessionStart hook", "add"), part("Stop hook", "add")]),
    ];
    const real = [
      withParts("mcp", "add", [part("MCP server", "add")]),
      withParts("hooks", "update", [part("Stop hook", "update")]),
    ];
    let calls = 0;
    const adapter = fakeAdapter({
      cli: "codex",
      displayName: "Codex",
      deliveryTier: "next_turn",
      plan: async () => (calls++ === 0 ? real : full),
    });
    const c = await make({ adapters: [adapter] });
    expect(await main(["doctor", "--verbose"], c)).toBe(0);
    const out = c.outText();
    expect(out).toMatch(/codex\s+MCP server\s+missing/);
    expect(out).toMatch(/codex\s+SessionStart hook\s+ok/);
    expect(out).toMatch(/codex\s+Stop hook\s+old/);
  });

  it("falls back to MCP server and hooks for a plan without parts", async () => {
    const c = await make({ adapters: [planned(change("mcp", "update"))] });
    await main(["doctor", "--verbose"], c);
    expect(c.outText()).toMatch(/codex\s+MCP server\s+old/);
  });
});
