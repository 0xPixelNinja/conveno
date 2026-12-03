// biome-ignore-all lint/suspicious/noUndeclaredEnvVars: a script run by hand or by a workflow, not a turbo task
// Acts on the results of one nightly compat run: `node scripts/compat/report.mjs <results-dir>`.
//
// <results-dir> holds the result.json files the check jobs wrote (check.mjs), at any depth. For
// each CLI, decideCompat (packages/core/src/compat.ts) says what to do:
//   - every OS passed on a version above the verified one: open a pull request that raises
//     `verified` in packages/core/src/compat.json
//   - a check failed: open or update the issue "compat: <cli> <version> breaks <check>"
//   - every OS passed: close the open issue of that CLI, if any
//
// It needs the `gh` CLI with GH_TOKEN and GITHUB_REPOSITORY, and a checkout with credentials.
// It only prints what it would do unless COMPAT_DRY_RUN=apply. It imports TypeScript, which Node 24 runs
// without a build.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPAT, compatIssueTitle, decideCompat } from "../../packages/core/src/compat.ts";

const resultsDir = process.argv[2];
if (!resultsDir) {
  console.error("usage: report.mjs <results-dir>");
  process.exit(2);
}
const dryRun = process.env.COMPAT_DRY_RUN !== "apply";
// Version pull requests are only opened on the weekly run or a manual one; issues stay nightly.
const openPulls = process.env.COMPAT_OPEN_PULLS === "yes";
const repo = process.env.GITHUB_REPOSITORY;
const runUrl =
  process.env.GITHUB_SERVER_URL && repo && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : "(run link unavailable)";
const compatFile = "packages/core/src/compat.json";
const LABEL = "compat";

const sh = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const gh = (...args) => sh("gh", ["--repo", repo, ...args]);
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (name.endsWith(".json")) yield p;
  }
}

const full = [];
for (const file of walk(resultsDir)) {
  const r = JSON.parse(readFileSync(file, "utf8"));
  if (r?.cli && r?.os && typeof r.ok === "boolean") full.push(r);
}
console.log(
  `${full.length} results: ${full.map((r) => `${r.cli}/${r.os}=${r.ok ? "pass" : "FAIL"}`).join(" ")}`,
);
const actions = decideCompat(full);

const failureBody = (action) => {
  const rows = action.results
    .map(
      (r) =>
        `| ${r.os} | ${r.version ?? "unknown"} | ${r.ok ? "pass" : `fail at \`${r.failedCheck}\``} |`,
    )
    .join("\n");
  const bad = action.results.find((r) => !r.ok);
  const step = bad?.steps?.find((s) => !s.ok);
  const entry = COMPAT[action.cli];
  return [
    `The nightly compat check found that ${action.cli} ${action.version} breaks \`${action.check}\`.`,
    "",
    `Verified version: ${entry?.verified ?? "none"}. Minimum: ${entry?.minimum ?? "none"}.`,
    "",
    "| OS | Version | Result |",
    "| --- | --- | --- |",
    rows,
    "",
    `First failure, on ${bad?.os ?? "?"}, step \`${step?.name ?? action.check}\`:`,
    "",
    "```",
    (step?.detail ?? "(no output)").replaceAll("```", "'''").slice(0, 6000),
    "```",
    "",
    `Run: ${runUrl}`,
    "",
    "Fix the adapter in `packages/adapters/" +
      action.cli +
      "`, or if the vendor changed a format on purpose, update it and bump `verified` in `packages/core/src/compat.json`.",
  ].join("\n");
};

function openIssues(cli) {
  const list = JSON.parse(
    gh(
      "issue",
      "list",
      "--label",
      LABEL,
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      "number,title",
    ),
  );
  return list.filter((i) => i.title.startsWith(`compat: ${cli} `));
}

function reportFailure(action) {
  const title = compatIssueTitle(action.cli, action.version, action.check);
  const body = failureBody(action);
  const dir = mkdtempSync(join(tmpdir(), "compat-report-"));
  const bodyFile = join(dir, "body.md");
  writeFileSync(bodyFile, body);
  if (dryRun) {
    console.log(`[dry run] issue: ${title}\n${body}\n`);
    return;
  }
  gh(
    "label",
    "create",
    LABEL,
    "--description",
    "A CLI release broke a Conveno contract check",
    "--color",
    "D93F0B",
    "--force",
  );
  const existing = openIssues(action.cli)[0];
  if (!existing) {
    console.log(`opening issue: ${title}`);
    gh("issue", "create", "--title", title, "--body-file", bodyFile, "--label", LABEL);
  } else if (existing.title === title) {
    console.log(`updating issue #${existing.number}: ${title}`);
    gh("issue", "edit", String(existing.number), "--body-file", bodyFile);
  } else {
    console.log(`updating issue #${existing.number}: ${existing.title} -> ${title}`);
    gh("issue", "edit", String(existing.number), "--title", title, "--body-file", bodyFile);
    gh(
      "issue",
      "comment",
      String(existing.number),
      "--body",
      `The failure changed: now ${title}. ${runUrl}`,
    );
  }
}

function resolveIssues(action) {
  if (dryRun) return console.log(`[dry run] close any open compat issue for ${action.cli}`);
  for (const i of openIssues(action.cli)) {
    console.log(`closing issue #${i.number}: ${i.title}`);
    gh("issue", "close", String(i.number), "--comment", `All checks pass again. ${runUrl}`);
  }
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

function bump(action) {
  if (!openPulls)
    return console.log(`not the weekly run: no pull request for ${action.cli} ${action.version}`);
  const branch = `compat/${action.cli}-${action.version.replace(/[^\w.-]/g, "-")}`;
  const title = `chore(compat): verify ${action.cli} ${action.version}`;
  const was = COMPAT[action.cli]?.verified;
  const body = [
    `${action.cli} ${action.version} passed the nightly compat check on every OS: it installs, \`conveno init\` configures it, \`conveno doctor\` and the CLI's own commands accept the result, and \`conveno uninstall\` puts the files back.`,
    "",
    `This raises \`verified\` for ${action.cli} from ${was} to ${action.version} in \`${compatFile}\`. \`conveno doctor\` stops warning that this version is newer than tested.`,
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
  const pattern = new RegExp(`("${action.cli}":\\s*\\{\\s*"verified":\\s*")[^"]*(")`);
  if (!pattern.test(text)) throw new Error(`${compatFile} has no entry for ${action.cli}`);
  const base = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  sh("git", ["config", "user.name", "github-actions[bot]"]);
  sh("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  sh("git", ["switch", "--create", branch]);
  writeFileSync(compatFile, text.replace(pattern, `$1${action.version}$2`));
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
  closeOlder(`compat/${action.cli}-`, branch, url);
  sh("git", ["switch", base]);
}

let failed = false;
for (const action of actions) {
  try {
    if (action.kind === "issue") reportFailure(action);
    else if (action.kind === "resolve") resolveIssues(action);
    else bump(action);
  } catch (e) {
    failed = true;
    console.error(`${action.kind} ${action.cli}: ${e instanceof Error ? e.message : e}`);
  }
}
process.exit(failed ? 1 : 0);
