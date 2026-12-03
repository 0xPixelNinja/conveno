// One-command version bump: `node scripts/release-bump.mjs <version>` (or `pnpm release:bump <version>`).
// Sets "version" in every workspace package.json that has a real version (the 0.0.0 placeholders
// stay). Nothing else holds the version: the CLI, daemon, MCP server and ACP host read it from
// their package.json when they are built, and the tests read it from the same place.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isVersion } from "./release-tag.ts";

const PLACEHOLDER_VERSION = "0.0.0";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const next = process.argv[2];
if (next === undefined || !isVersion(next)) {
  console.error(
    "usage: pnpm release:bump <version>   (X.Y.Z or X.Y.Z-rc.N, for example 0.2.0-rc.17)",
  );
  process.exit(2);
}

const files = [];
for (const top of readdirSync(join(root, "packages"), { withFileTypes: true })) {
  if (!top.isDirectory()) continue;
  const dir = join(root, "packages", top.name);
  const dirs = existsSync(join(dir, "package.json"))
    ? [dir]
    : readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "package.json")))
        .map((d) => join(dir, d.name));
  for (const d of dirs) files.push(join(d, "package.json"));
}

let changed = 0;
for (const file of files.sort()) {
  const text = readFileSync(file, "utf8");
  const m = /^(\s*"version":\s*")([^"]+)(")/m.exec(text);
  if (m === null || m[2] === PLACEHOLDER_VERSION) continue;
  const rel = relative(root, file);
  if (m[2] === next) {
    console.log(`${rel}: already ${next}`);
    continue;
  }
  writeFileSync(file, text.replace(m[0], `${m[1]}${next}${m[3]}`));
  console.log(`${rel}: ${m[2]} -> ${next}`);
  changed++;
}
console.log(
  `${changed} package.json file(s) set to ${next}. Next: pnpm check:release, then build and test.`,
);
