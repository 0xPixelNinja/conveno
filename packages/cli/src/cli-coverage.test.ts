// The CLIs Conveno supports are the descriptors in core/src/clis. Most of the code reads them, so
// the compiler checks a new CLI there. This test checks the rest: the adapter, and the files that
// still list the CLIs by hand (e2e, nightly scripts, site, README), which are awkward to import
// and are read as text. See "Adding a CLI adapter" in CONTRIBUTING.md.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_DESCRIPTORS, CLIS } from "@conveno/core";
import { CLI_KINDS } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { ADAPTERS } from "./adapters.js";
import { installPlan } from "./installers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

it("has one descriptor per CLI kind", () => {
  expect(Object.keys(CLIS).sort()).toEqual([...CLI_KINDS].sort());
  for (const [id, d] of Object.entries(CLIS)) expect(d.id).toBe(id);
});

describe.each(CLI_DESCRIPTORS.map((d) => [d.id, d] as const))("every place lists %s", (cli, d) => {
  /** "Grok Build" is written "Grok" in some tables: the first word is what every page must carry. */
  const firstWord = d.name.split(" ")[0] ?? cli;

  it("has an adapter package the CLI bundles", () => {
    expect(ADAPTERS[cli].cli).toBe(cli);
    const pkg = JSON.parse(read("packages/cli/package.json")) as {
      devDependencies: Record<string, string>;
    };
    expect(pkg.devDependencies[`@conveno/adapter-${cli}`]).toBeDefined();
    expect(existsSync(join(root, "packages", "adapters", cli, "package.json"))).toBe(true);
  });

  it("can be installed", () => {
    for (const platform of ["linux", "darwin", "win32"]) {
      expect(installPlan(cli, platform).installable, `${cli} on ${platform}`).toBe(true);
    }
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
    const word = firstWord;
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
    expect(rows.filter((l) => l.includes(firstWord)).length, "README rows").toBeGreaterThan(2);
  });
});
