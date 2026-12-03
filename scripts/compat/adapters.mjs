// biome-ignore-all lint/suspicious/noUndeclaredEnvVars: a script run by hand or by a workflow, not a turbo task
// Keeps the pinned ACP adapter versions current: `node scripts/compat/adapters.mjs`.
//
// `conveno init` can let ACP workers fetch the Codex and Claude adapters with `npx -y <pkg>@<ver>`.
// The packages and exact versions are the "acpAdapters" map in packages/core/src/compat.json. For
// each one this asks npm for the newest stable release that is at least MIN_AGE_DAYS old (a fresh
// release can be pulled or replaced) and, when it is newer than the pin, opens a pull request that
// raises the pin. A person reviews and merges it like any other change.
//
// It needs `npm` and the `gh` CLI with GH_TOKEN and GITHUB_REPOSITORY, and a checkout with
// credentials. It only prints what it would do unless COMPAT_DRY_RUN=apply.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const MIN_AGE_DAYS = 7;
const compatFile = "packages/core/src/compat.json";
const dryRun = process.env.COMPAT_DRY_RUN !== "apply";
const repo = process.env.GITHUB_REPOSITORY;
const runUrl =
  process.env.GITHUB_SERVER_URL && repo && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : "(run link unavailable)";

const sh = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const gh = (...args) => sh("gh", ["--repo", repo, ...args]);

const parts = (v) => v.split(".").map(Number);
const newer = (a, b) => {
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
};

/** The newest stable version published at least MIN_AGE_DAYS ago, or undefined. */
export function pickVersion(times, now = Date.now()) {
  const cutoff = now - MIN_AGE_DAYS * 86_400_000;
  let best;
  for (const [version, at] of Object.entries(times)) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) continue; // no prereleases, no created/modified keys
    if (Date.parse(at) > cutoff) continue;
    if (best === undefined || newer(version, best)) best = version;
  }
  return best;
}

if (process.argv[1]?.endsWith("adapters.mjs")) {
  const pins = JSON.parse(readFileSync(compatFile, "utf8")).acpAdapters ?? {};
  let failed = false;
  for (const [pkg, pinned] of Object.entries(pins)) {
    try {
      const times = JSON.parse(sh("npm", ["view", pkg, "time", "--json"]));
      const target = pickVersion(times);
      if (target === undefined || !newer(target, pinned)) {
        console.log(`${pkg}: pinned ${pinned}, nothing newer that is ${MIN_AGE_DAYS} days old`);
        continue;
      }
      console.log(`${pkg}: pinned ${pinned}, ${target} is available`);
      bump(pkg, pinned, target);
    } catch (e) {
      failed = true;
      console.error(`${pkg}: ${e instanceof Error ? e.message : e}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

// A newer pull request for the same thing replaces the older open one.
function closeOlder(prefix, keep, newNumberUrl) {
  const open = JSON.parse(
    gh("pr", "list", "--state", "open", "--json", "number,headRefName", "--limit", "100"),
  );
  for (const pr of open) {
    if (!pr.headRefName.startsWith(prefix) || pr.headRefName === keep) continue;
    gh(
      "pr",
      "close",
      String(pr.number),
      "--delete-branch",
      "--comment",
      `Replaced by ${newNumberUrl}.`,
    );
  }
}

function bump(pkg, was, version) {
  const branch = `compat/adapter-${pkg.replace(/^@/, "").replace(/[^\w.-]/g, "-")}-${version}`;
  const title = `chore(compat): pin ${pkg} ${version}`;
  const body = [
    `\`conveno init\` lets ACP workers run \`npx -y ${pkg}@<pin>\`. This raises the pin from ${was} to ${version}, the newest stable release that is at least ${MIN_AGE_DAYS} days old.`,
    "",
    "Before merging, read the package's changelog and run `npx -y " +
      `${pkg}@${version}\` once on a machine that is already signed in to the CLI. Conveno never reads that sign-in.`,
    "",
    `Run: ${runUrl}`,
  ].join("\n");
  if (dryRun) return console.log(`[dry run] pull request ${branch}: ${title}`);

  const open = JSON.parse(
    gh("pr", "list", "--head", branch, "--state", "open", "--json", "number"),
  );
  if (open.length > 0)
    return console.log(`pull request #${open[0].number} for ${branch} is open already`);

  const text = readFileSync(compatFile, "utf8");
  const escaped = pkg.replace(/[/@]/g, "\\$&");
  const pattern = new RegExp(`("${escaped}":\\s*")[^"]*(")`);
  if (!pattern.test(text)) throw new Error(`${compatFile} has no pin for ${pkg}`);
  const base = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  sh("git", ["config", "user.name", "github-actions[bot]"]);
  sh("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  sh("git", ["switch", "--create", branch]);
  writeFileSync(compatFile, text.replace(pattern, `$1${version}$2`));
  sh("git", ["add", compatFile]);
  sh("git", ["commit", "--message", title]);
  sh("git", ["push", "--set-upstream", "origin", branch]);
  console.log(`opening pull request: ${title}`);
  const url = gh(
    "pr",
    "create",
    "--base",
    base,
    "--head",
    branch,
    "--title",
    title,
    "--body",
    body,
  ).trim();
  closeOlder(`compat/adapter-${pkg.replace(/^@/, "").replace(/[^\w.-]/g, "-")}-`, branch, url);
  sh("git", ["switch", base]);
}
