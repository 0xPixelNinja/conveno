// Checks the licences of the third-party production dependencies of the published @conveno/cli
// (the only published package). The other workspace packages are private and bundled into it, so
// only the third-party packages in its `dependencies` matter. packages/relay is AGPL-3.0 and a
// Cloudflare Worker that is never bundled into the CLI; its production dependencies are listed
// separately and held to the same allowlist.
//
// Usage: node scripts/check-licenses.mjs
// Exits 1 on any licence that is not allowed, unknown or missing. Nothing is allowed silently:
// to accept a new licence, add it to ALLOWED below in a reviewed change.
import { execFileSync } from "node:child_process";

const ALLOWED = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "Python-2.0",
]);

const TARGETS = [
  { filter: "@conveno/cli", label: "@conveno/cli (published, Apache-2.0)" },
  { filter: "@conveno/relay", label: "@conveno/relay (Worker, AGPL-3.0, not bundled)" },
];

/** True when an SPDX expression is satisfied by the allowlist. `OR` needs one side, `AND` both. */
function allowed(expr) {
  const text = expr.trim();
  if (!text || /^(unknown|unlicensed|see license)/i.test(text)) return false;
  const tokens = text.replace(/[()]/g, " ").split(/\s+/).filter(Boolean);
  // Flat expressions only, which is all that appears in practice; anything else fails closed.
  const groups = [[]];
  for (const token of tokens) {
    if (token === "OR") groups.push([]);
    else if (token !== "AND") groups[groups.length - 1].push(token);
  }
  return groups.some((group) => group.length > 0 && group.every((id) => ALLOWED.has(id)));
}

function list(filter) {
  const out = execFileSync("pnpm", ["--filter", filter, "licenses", "list", "--prod", "--json"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === "win32",
  });
  return JSON.parse(out.slice(out.indexOf("{")));
}

let failed = false;
for (const { filter, label } of TARGETS) {
  const byLicence = list(filter);
  const counts = [];
  const bad = [];
  for (const [licence, packages] of Object.entries(byLicence)) {
    counts.push(`${licence}: ${packages.length}`);
    if (allowed(licence)) continue;
    for (const pkg of packages) bad.push(`${pkg.name}@${pkg.versions.join(",")} (${licence})`);
  }
  console.log(`${label}\n  ${counts.join("\n  ") || "no production dependencies"}`);
  if (bad.length > 0) {
    failed = true;
    console.error(`  not allowed:\n    ${bad.join("\n    ")}`);
  }
}

if (failed) {
  console.error("\nlicence check failed: review the packages above before allowing a licence");
  process.exit(1);
}
console.log("\nlicence check passed");
