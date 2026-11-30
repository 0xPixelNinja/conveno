#!/usr/bin/env node
// Builds the read-only reference library in ./reference from scripts/refs.json.
// Usage: node scripts/refs.mjs [--only id,id] [--list] [--force]
// See scripts/refs.md for the rules. Nothing here runs code from the fetched trees.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const refDir = join(root, "reference");
const stateDir = join(refDir, ".state");
const manifest = JSON.parse(readFileSync(join(root, "scripts", "refs.json"), "utf8"));
const UA = "refs-fetch/1.0";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const onlyIdx = args.indexOf("--only");
const only = onlyIdx >= 0 ? new Set((args[onlyIdx + 1] ?? "").split(",").filter(Boolean)) : null;
const force = flag("--force");
const wanted = (id) => !only || only.has(id);

function run(cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, { encoding: "utf8", maxBuffer: 1 << 28, ...opts });
  if (res.status !== 0) {
    throw new Error(
      `${cmd} ${cmdArgs.join(" ")} failed: ${(res.stderr || res.error || "").toString().trim()}`,
    );
  }
  return res.stdout;
}

const readState = (key) => {
  try {
    return JSON.parse(readFileSync(join(stateDir, `${key}.json`), "utf8"));
  } catch {
    return null;
  }
};
const writeState = (key, value) => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, `${key}.json`), `${JSON.stringify(value, null, 2)}\n`);
};

if (flag("--list")) {
  for (const s of manifest.sources) console.log(`source  ${s.id.padEnd(22)} ${s.ref}  ${s.repo}`);
  for (const b of manifest.bundles) {
    console.log(
      `bundle  ${b.id.padEnd(22)} ${b.packages.map((p) => `${p.name}@${p.version}`).join(", ")}`,
    );
  }
  for (const d of manifest.docs) console.log(`docs    ${d.id.padEnd(22)} ${d.urls.join(" ")}`);
  for (const k of manifest.skipped) console.log(`skipped ${k.id.padEnd(22)} ${k.reason}`);
  process.exit(0);
}

// ---- sources ---------------------------------------------------------------------------------

function fetchSource(s) {
  const dest = join(refDir, "src", s.id);
  const state = readState(`src-${s.id}`);
  if (!force && state?.ref === s.ref && existsSync(join(dest, ".git"))) {
    return `current (${s.ref})`;
  }
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const git = (a) => run("git", ["-C", dest, ...a]);
  git(["init", "-q"]);
  git(["remote", "add", "origin", s.repo]);
  // A tag, branch or full SHA all work with a depth-1 fetch; blobs arrive on checkout.
  git(["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", s.ref]);
  if (s.sparse?.length) {
    git(["sparse-checkout", "set", ...s.sparse]);
  }
  git(["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"]);
  const commit = git(["rev-parse", "HEAD"]).trim();
  writeState(`src-${s.id}`, { ref: s.ref, commit, fetchedAt: new Date().toISOString() });
  return `fetched ${s.ref} (${commit.slice(0, 10)})`;
}

// ---- bundles ---------------------------------------------------------------------------------

function fetchBundle(b) {
  const dest = join(refDir, "bundles", b.id);
  const key = b.packages.map((p) => `${p.name}@${p.version}`).join(",");
  const state = readState(`bundle-${b.id}`);
  if (!force && state?.key === key && existsSync(dest)) return `current (${key})`;
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const tmp = join(refDir, ".tmp", b.id);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  for (const p of b.packages) {
    // `npm pack` downloads the tarball only. --ignore-scripts keeps lifecycle scripts off, and
    // nothing is installed or executed.
    const out = run("npm", ["pack", `${p.name}@${p.version}`, "--ignore-scripts", "--silent"], {
      cwd: tmp,
    })
      .trim()
      .split("\n")
      .pop();
    const target = join(dest, p.name.replace(/^@/, "").replace("/", "__"));
    mkdirSync(target, { recursive: true });
    run("tar", ["-xzf", join(tmp, out), "-C", target, "--strip-components=1", "--no-same-owner"]);
  }
  rmSync(tmp, { recursive: true, force: true });
  writeState(`bundle-${b.id}`, { key, fetchedAt: new Date().toISOString() });
  return `fetched ${key}`;
}

// ---- docs ------------------------------------------------------------------------------------

async function fetchDocs(d) {
  const dest = join(refDir, "docs", d.id);
  const today = new Date().toISOString().slice(0, 10);
  const state = readState(`docs-${d.id}`);
  if (!force && state?.date === today && existsSync(dest)) return "current (fetched today)";
  mkdirSync(dest, { recursive: true });
  const got = [];
  const missing = [];
  for (const url of d.urls) {
    const file = new URL(url).pathname.split("/").pop();
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA, accept: "text/plain, text/markdown, */*" },
        redirect: "follow",
        signal: AbortSignal.timeout(60_000),
      });
      const body = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      const looksHtml = body?.subarray(0, 200).toString("utf8").trimStart().startsWith("<");
      if (!body || looksHtml || body.length === 0) {
        missing.push(file);
        continue;
      }
      writeFileSync(join(dest, `${new URL(url).host}__${file}`), body);
      got.push(file);
    } catch {
      missing.push(file);
    }
  }
  writeState(`docs-${d.id}`, { date: today, got, missing, urls: d.urls });
  return `got [${got.join(", ")}]${missing.length ? ` absent [${missing.join(", ")}]` : ""}`;
}

// ---- index -----------------------------------------------------------------------------------

const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "vendor", "third_party"]);
const BIG = 20 * 1024 * 1024;

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out);
    } else if (e.isFile()) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

const TOPICS = {
  hooks: /hook/i,
  "MCP config": /mcp/i,
  "session storage": /(session|rollout|transcript|history)/i,
  "server/API": /(app-server|server|acp|rpc|serve)/i,
};
const NOISE = /(test|spec|fixture|example|__snapshots__|\.md$|locale|i18n|\.lock$|\.json$)/i;

function pointers(dir, isBundle = false) {
  const files = walk(dir).map((f) => relative(dir, f));
  const big = !isBundle ? [] : walk(dir).filter((f) => statSync(f).size > BIG);
  const lines = [];
  for (const [topic, re] of Object.entries(TOPICS)) {
    const counts = new Map();
    for (const f of files) {
      if (!re.test(f) || NOISE.test(f)) continue;
      const d = dirname(f);
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    const top = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].split("/").length - b[0].split("/").length)
      .slice(0, 3)
      .map(([d, n]) => `\`${d}\` (${n})`);
    if (top.length) lines.push(`  - ${topic}: ${top.join(", ")}`);
  }
  if (big.length) {
    lines.push(
      `  - native binary: ${big.map((f) => `\`${relative(dir, f)}\``).join(", ")}; read with \`strings\`/\`grep -a\`, never run it`,
    );
  }
  return lines;
}

function docPointers(dir) {
  const lines = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith("llms.txt"))) {
    const text = readFileSync(join(dir, f), "utf8").split("\n").slice(0, 4000);
    for (const [topic, re] of Object.entries(TOPICS)) {
      const hit = text.find((l) => /https?:\/\//.test(l) && re.test(l));
      if (hit) lines.push(`  - ${f} ${topic}: ${hit.trim().slice(0, 140)}`);
    }
    break;
  }
  return lines;
}

function detectLicense(dir) {
  const name = readdirSync(dir).find((n) => /^(licen[sc]e|copying)(\.|$)/i.test(n));
  let pkgLicense = null;
  try {
    pkgLicense = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).license ?? null;
  } catch {}
  if (!name) return pkgLicense ?? "unknown (no LICENSE file)";
  const text = readFileSync(join(dir, name), "utf8");
  const known = [
    [/Apache License/i, "Apache-2.0"],
    [/Permission is hereby granted, free of charge/i, "MIT"],
    [/Functional Source License/i, "FSL"],
    [/GNU (Affero )?General Public License/i, "GPL family"],
    [/Mozilla Public License/i, "MPL"],
    [/Redistribution and use in source and binary forms/i, "BSD"],
  ].find(([re]) => re.test(text));
  const id = known
    ? known[1]
    : text
        .split("\n")
        .find((l) => l.trim())
        ?.trim()
        .slice(0, 80);
  return pkgLicense && !known ? `${pkgLicense} (${name}: ${id})` : `${id} (${name})`;
}

function writeIndex() {
  const out = [
    "# Reference library index",
    "",
    "Generated by `pnpm refs`. Read-only study material; see `scripts/refs.md` for the rules.",
    "Do not copy code from here into Conveno. Findings from bundles must be confirmed against the real CLI.",
    "",
  ];
  out.push("## Sources (shallow git clones)", "");
  for (const s of manifest.sources) {
    const dir = join(refDir, "src", s.id);
    if (!existsSync(dir)) continue;
    const st = readState(`src-${s.id}`);
    out.push(
      `- **${s.id}**: ${s.name}`,
      `  - kind: source, version: \`${s.ref}\`${st?.commit ? ` (${st.commit.slice(0, 10)})` : ""}, license: ${detectLicense(dir)}`,
      `  - path: \`reference/src/${s.id}\`, upstream: ${s.repo}${s.note ? ` (${s.note})` : ""}`,
      ...pointers(dir),
    );
  }
  out.push("", "## Bundles (closed-source npm packages, extracted, never run)", "");
  for (const b of manifest.bundles) {
    const dir = join(refDir, "bundles", b.id);
    if (!existsSync(dir)) continue;
    const main = join(dir, b.packages[0].name.replace(/^@/, "").replace("/", "__"));
    out.push(
      `- **${b.id}**: ${b.name}`,
      `  - kind: bundle, version: ${b.packages.map((p) => `\`${p.name}@${p.version}\``).join(", ")}, license: ${detectLicense(main)}`,
      `  - path: \`reference/bundles/${b.id}\`${b.note ? ` (${b.note})` : ""}`,
      ...pointers(dir, true),
    );
  }
  out.push("", "## Docs (llms.txt downloads, not versioned)", "");
  for (const d of manifest.docs) {
    const dir = join(refDir, "docs", d.id);
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir);
    if (!files.length) continue;
    const st = readState(`docs-${d.id}`);
    out.push(
      `- **${d.id}**: ${d.name}`,
      `  - kind: docs, version: fetched ${st?.date ?? "unknown"}, license: see the publisher's site terms`,
      `  - path: \`reference/docs/${d.id}\` (${files.join(", ")})`,
      ...docPointers(dir),
    );
  }
  out.push("", "## Not fetched", "");
  for (const k of manifest.skipped) out.push(`- **${k.id}**: ${k.name}: ${k.reason}`);
  out.push("");
  writeFileSync(join(refDir, "INDEX.md"), out.join("\n"));
}

// ---- main ------------------------------------------------------------------------------------

mkdirSync(refDir, { recursive: true });
let failed = 0;
const step = async (kind, id, fn) => {
  process.stdout.write(`${kind.padEnd(7)} ${id.padEnd(22)} `);
  try {
    console.log(await fn());
  } catch (err) {
    failed++;
    console.log(`FAILED ${String(err.message).split("\n")[0]}`);
  }
};
for (const s of manifest.sources)
  if (wanted(s.id)) await step("source", s.id, () => fetchSource(s));
for (const b of manifest.bundles)
  if (wanted(b.id)) await step("bundle", b.id, () => fetchBundle(b));
for (const d of manifest.docs) if (wanted(d.id)) await step("docs", d.id, () => fetchDocs(d));
writeIndex();
console.log(`\nWrote reference/INDEX.md${failed ? ` (${failed} failed)` : ""}`);
process.exit(failed ? 1 : 0);
