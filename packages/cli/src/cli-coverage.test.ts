// Fails when a CLI in CLI_KINDS is missing from any place that lists the CLIs by hand. Adding a CLI
// means touching all of these (see "Adding a CLI adapter" in CONTRIBUTING.md); a descriptor
// per CLI is planned, until then this test is the checklist. Files that are awkward to import
// (scripts, workflows, HTML) are read as text.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACP_CLIS, isSpawnCli, SPAWN_CLIS } from "@conveno/core";
import { CLI_KINDS } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { installPlan } from "./installers.js";
import { TOOL_NAMES, toolName } from "./tui/names.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");
/** "Grok Build" is written "Grok" in some tables: the first word is what every page must carry. */
const firstWord = (cli: string): string => toolName(cli).split(" ")[0] ?? cli;

describe.each([...CLI_KINDS])("every place lists %s", (cli) => {
  it("registers the adapter in the CLI runtime and the hook entry", () => {
    for (const file of ["packages/cli/src/runtime.ts", "packages/cli/src/hook-entry.ts"]) {
      const text = read(file);
      expect(text, `${file} imports @conveno/adapter-${cli}`).toContain(
        `from "@conveno/adapter-${cli}"`,
      );
      expect(text, `${file} lists ${cli}Adapter`).toMatch(
        new RegExp(`\\b${cli}Adapter\\b[^;]*\\]`),
      );
    }
    const pkg = JSON.parse(read("packages/cli/package.json")) as {
      devDependencies: Record<string, string>;
    };
    expect(pkg.devDependencies[`@conveno/adapter-${cli}`]).toBeDefined();
    expect(existsSync(join(root, "packages", "adapters", cli, "package.json"))).toBe(true);
  });

  it("has a display name and a spot in the onboarding order", () => {
    expect(TOOL_NAMES[cli], "TOOL_NAMES").toBeTruthy();
    const copy = read("packages/cli/src/tui/onboarding/copy.ts");
    expect(copy, "onboarding TOOL_ORDER").toMatch(
      new RegExp(`TOOL_ORDER[^=]*=\\s*\\[[^\\]]*"${cli}"`),
    );
  });

  it("can be installed", () => {
    for (const platform of ["linux", "darwin", "win32"]) {
      expect(installPlan(cli, platform).installable, `${cli} on ${platform}`).toBe(true);
    }
  });

  it("is in the spawn table", () => {
    expect(isSpawnCli(cli)).toBe(true);
    expect(SPAWN_CLIS).toContain(cli);
    expect(ACP_CLIS.length).toBeGreaterThan(0);
  });

  it("has a verified version in compat.json", () => {
    const compat = JSON.parse(read("packages/core/src/compat.json")) as {
      clis: Record<string, { verified?: string }>;
    };
    expect(compat.clis[cli]?.verified).toBeTruthy();
  });

  it("is in the real-CLI check", () => {
    const clis = read("packages/e2e/real-cli/clis.ts");
    expect(clis).toMatch(new RegExp(`CLI_IDS = \\[[^\\]]*"${cli}"`));
  });

  it("is in the nightly compat scripts and workflow", () => {
    const check = read("scripts/compat/check.mjs");
    expect(check, "check.mjs BINARY").toMatch(new RegExp(`^  ${cli}: "`, "m"));
    expect(check, "check.mjs VENDOR").toMatch(new RegExp(`^  ${cli}: \\{`, "m"));
    expect(read("scripts/compat/install.mjs"), "install.mjs").toMatch(
      new RegExp(`^  ${cli}: \\{`, "m"),
    );
    const workflow = read(".github/workflows/compat.yml");
    expect(workflow, "compat.yml options").toMatch(new RegExp(`options: \\[[^\\]]*\\b${cli}\\b`));
    expect(workflow, "compat.yml matrix").toContain(`"${cli}"`);
  });

  it("has a page and a table entry on the site", () => {
    const pages = readdirSync(join(root, "site/src/pages/docs/clis"));
    expect(
      pages.some((f) => f.startsWith(cli) && f.endsWith(".html")),
      `a page named ${cli}*.html in site/src/pages/docs/clis`,
    ).toBe(true);
    const word = firstWord(cli);
    expect(read("site/src/nav.mjs"), "nav.mjs").toContain(`title: "${word}`);
    expect(read("site/src/pages/docs/clis/index.html"), "clis/index.html").toContain(`>${word}`);
    expect(read("site/src/pages/index.html"), "landing table").toContain(`<td>${word}`);
    expect(read("site/src/pages/docs/spawn.html"), "spawn.html").toContain(`<td>${word}`);
    expect(read("site/src/commands.mjs"), "spawn command").toContain(`<code>${cli}</code>`);
  });

  it("is in the README tables", () => {
    const rows = read("README.md")
      .split("\n")
      .filter((l) => l.startsWith("|"));
    expect(rows.filter((l) => l.includes(firstWord(cli))).length, "README rows").toBeGreaterThan(2);
  });
});
