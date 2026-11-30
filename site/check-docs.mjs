// Fails when the command reference in src/commands.mjs drifts from the CLI.
//
// Source of truth: the COMMANDS table in packages/cli/src/args.ts, which is what `conveno --help`
// prints. Also checks the command table in packages/cli/README.md and the supported-CLI list in
// spawn, so the docs say the same as the CLI.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS, SOON_COMMANDS } from "./src/commands.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

const args = readFileSync(join(root, "packages/cli/src/args.ts"), "utf8");
const cli = new Map();
for (const m of args.matchAll(/^ {4}name: "([a-z-]+)",\n {4}usage:\s*"([^"]+)",/gm)) {
  cli.set(m[1], m[2]);
}
if (cli.size === 0) problems.push("could not read any command from packages/cli/src/args.ts");

const documented = new Map(COMMANDS.map((c) => [c.name, c.usage]));

for (const [name, usage] of cli) {
  if (!documented.has(name)) {
    problems.push(`command "${name}" is in the CLI but not in site/src/commands.mjs`);
  } else if (documented.get(name) !== usage) {
    problems.push(
      `usage of "${name}" differs\n    cli:  ${usage}\n    site: ${documented.get(name)}`,
    );
  }
}
for (const name of documented.keys()) {
  if (!cli.has(name))
    problems.push(`command "${name}" is documented but the CLI has no such command`);
}
for (const c of SOON_COMMANDS) {
  if (cli.has(c.name)) {
    problems.push(
      `"${c.name}" now exists in the CLI: move it from SOON_COMMANDS to COMMANDS in site/src/commands.mjs and flip its coming-soon marks (see site/README.md)`,
    );
  }
}

// The README table lists commands as `conveno <name> ...`.
const readme = readFileSync(join(root, "packages/cli/README.md"), "utf8");
const section = /## Commands\n([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
for (const m of section.matchAll(/^\| `conveno ([a-z-]+)/gm)) {
  if (!documented.has(m[1])) {
    problems.push(
      `packages/cli/README.md lists "conveno ${m[1]}" which the site does not document`,
    );
  }
}

// Spawnable CLIs: the site names each one in the spawn docs.
const spawnPage = readFileSync(join(root, "site/src/pages/docs/spawn.html"), "utf8");
const spawnList = /`claude`, `codex`.*?, and print/.exec(readme)?.[0] ?? "";
for (const m of spawnList.matchAll(/`([a-z]+)`/g)) {
  if (!spawnPage.includes(`<code>${m[1]}</code>`)) {
    problems.push(`docs/spawn.html does not mention the spawnable CLI "${m[1]}"`);
  }
}

if (problems.length > 0) {
  console.error(`docs:check found ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`docs:check ok: ${cli.size} commands match packages/cli/src/args.ts`);
