#!/usr/bin/env node
// Checks the copy and UI rules the owner gave once, so every PR is held to them.
//
//   node scripts/check-style.mjs                 check, exit 1 on a violation
//   node scripts/check-style.mjs --write-baseline  record today's violations in scripts/style-baseline.txt
//   node scripts/check-style.mjs --list-allowed  show what the allowlist is hiding
//
// Rules (user-facing text only, comments and code are skipped):
//   dash        no long dashes (em or en)
//   bang        no exclamation marks in copy
//   banned      no marketing words (seamless, unlock, powerful, ...)
//   computer    say "computer", not "machine" or "device" (app, site and TUI copy)
//   emoji       no emoji
//   accent-bar  no colored left border or inset left shadow on cards, toasts, callouts
//   nowrap      commands and code blocks must not wrap: white-space nowrap/pre plus overflow-x auto
//
// scripts/style-allow.txt   path:pattern # reason     (pattern is a regex; "@rule " prefix limits it to one rule)
// scripts/style-baseline.txt  known violations that CI tolerates until they are fixed; new ones fail.
//
// No dependencies. Runs on the files git tracks.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// What to check in this repository. `computer` turns on the machine/device rule for those files.
const SETS = [
  { files: ["packages/cli/src/**/*.{ts,tsx}"] },
  { files: ["packages/cli/src/tui/**/*.{ts,tsx}"], computer: true },
  { files: ["README*.md", "packages/**/README.md"] },
];
// Never copy: tests, snapshots, fixtures.
const SKIP = [
  "**/*.test.{ts,tsx,mjs}",
  "**/test-*.{ts,tsx}",
  "**/__snapshots__/**",
  "**/test/**",
  "**/e2e/**",
];
// Stylesheets for the css rules. None in this repository.
const CSS = [];
// Class names that hold a command or code block, for the nowrap rule.
const BLOCKS = [];

const BANNED =
  /\b(seamless(?:ly)?|unlock(?:s|ed|ing)?|supercharge[sd]?|supercharging|elevate[sd]?|elevating|effortless(?:ly)?|powerful|blazing|game[- ]changer|revolutioniz(?:e[sd]?|ing)|leverage[sd]?|leveraging|robust|cutting[- ]edge|delve[sd]?|delving)\b/i;
const EMOJI = /\p{Emoji_Presentation}|[\p{Extended_Pictographic}\p{Regional_Indicator}]️/u;
const DASH = /[—–]|\\u(?:2014|2013)|\\u\{(?:2014|2013)\}/;
const BANG = /[\p{L}\p{N})\]"'’”*_]!(?=[\s"'’”)\]*_]|$)/u;
// "machine" or "device" in prose. Not part of a path, URL, flag, identifier or CLI command.
const COMPUTER = /(?<![\w/.\-_$`#@:=])(?:machines?|devices?)(?![\w/\-_(=]|\.\w|:\w|`)/i;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const ALLOW_FILE = join(root, "scripts/style-allow.txt");
const BASE_FILE = join(root, "scripts/style-baseline.txt");

// ---------------------------------------------------------------- files

function globToRe(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      re += `(?:${glob
        .slice(i + 1, end)
        .split(",")
        .map((s) => s.replace(/[.+^$()|\\]/g, "\\$&"))
        .join("|")})`;
      i = end;
    } else re += c.replace(/[.+^$()|\\?]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
const compile = (globs = []) => globs.map(globToRe);
const hit = (res, p) => res.some((r) => r.test(p));

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 1 << 28 })
  .toString()
  .split("\0")
  .filter(Boolean)
  .filter((p) => existsSync(join(root, p)));

const skipRes = compile(SKIP);
const sets = SETS.map((s) => ({ ...s, f: compile(s.files) }));
const cssRes = compile(CSS);

// ---------------------------------------------------------------- scanning helpers

function lineStarts(src) {
  const a = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") a.push(i + 1);
  return a;
}
function lineOf(starts, off) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
const blank = (s) => s.replace(/[^\n]/g, " ");

// Walks JS-like source. Returns the string literals and a copy of the source with comments blanked.
function scanJs(src, { lineComments = true } = {}) {
  const strings = [];
  let code = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      code += blank(src.slice(i, stop));
      i = stop;
    } else if (lineComments && c === "/" && d === "/") {
      let stop = src.indexOf("\n", i);
      if (stop < 0) stop = n;
      code += blank(src.slice(i, stop));
      i = stop;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      if (src[j] === c) {
        strings.push({ start: i + 1, text: src.slice(i + 1, j), quote: c });
        code += src.slice(i, j + 1);
        i = j + 1;
      } else {
        code += c;
        i++;
      }
    } else if (c === "`") {
      let j = i + 1;
      let text = "";
      while (j < n && src[j] !== "`") {
        if (src[j] === "\\") {
          text += src.slice(j, j + 2);
          j += 2;
        } else if (src[j] === "$" && src[j + 1] === "{") {
          let depth = 1;
          let k = j + 2;
          while (k < n && depth > 0) {
            if (src[k] === "{") depth++;
            else if (src[k] === "}") depth--;
            k++;
          }
          text += blank(src.slice(j, k));
          j = k;
        } else text += src[j++];
      }
      strings.push({ start: i + 1, text, quote: "`" });
      code += src.slice(i, j + 1);
      i = j + 1;
    } else {
      code += c;
      i++;
    }
  }
  return { strings, code };
}

// JSX or HTML text between tags.
function textNodes(code) {
  const out = [];
  for (const m of code.matchAll(/(?<![=-])[>}]([^<>{}]+)(?=[<{])/g)) {
    const text = m[1];
    if (!/[A-Za-z]/.test(text) || /[;=|[\]]/.test(text)) continue;
    out.push({ start: m.index + 1, text, kind: "text" });
  }
  return out;
}

// Markdown prose: code, images, links targets and tags blanked, same length.
function markdownText(src) {
  let out = "";
  let fence = null;
  for (const line of src.split("\n")) {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      out += `${blank(line)}\n`;
      continue;
    }
    if (fence || /^( {4}|\t)\S/.test(line)) {
      out += `${blank(line)}\n`;
      continue;
    }
    let l = line;
    const wipe = (re) => {
      l = l.replace(re, (m) => blank(m));
    };
    wipe(/`[^`\n]*`/g);
    wipe(/!\[[^\]]*\]\([^)]*\)/g);
    wipe(/\]\([^)]*\)/g);
    wipe(/<https?:[^>]*>/g);
    wipe(/https?:\/\/\S+/g);
    wipe(/<[^>\n]+>/g);
    out += `${l}\n`;
  }
  return out.slice(0, -1);
}

// ---------------------------------------------------------------- css

function parseCss(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, blank);
  const rules = [];
  let i = 0;
  let head = 0;
  const stack = [];
  while (i < code.length) {
    const c = code[i];
    if (c === '"' || c === "'") {
      const j = code.indexOf(c, i + 1);
      i = j < 0 ? code.length : j + 1;
      continue;
    }
    if (c === "{") {
      const sel = code.slice(head, i).trim();
      stack.push({ sel, body: i + 1, nested: false });
      if (stack.length > 1) stack[stack.length - 2].nested = true;
      head = i + 1;
    } else if (c === "}") {
      const top = stack.pop();
      if (top && !top.nested && !top.sel.startsWith("@")) {
        const body = code.slice(top.body, i);
        const decls = [];
        const off = top.body;
        for (const part of splitDecls(body)) {
          const m = part.text.match(/^\s*([-\w]+)\s*:\s*([\s\S]*?)\s*$/);
          if (m)
            decls.push({
              prop: m[1].toLowerCase(),
              value: m[2],
              start: off + part.at + part.text.search(/\S/),
            });
        }
        rules.push({ selector: top.sel.replace(/\s+/g, " "), decls, start: top.body });
      }
      head = i + 1;
    } else if (c === ";" && stack.length === 0) head = i + 1;
    i++;
  }
  return rules;
}
function splitDecls(body) {
  const parts = [];
  let depth = 0;
  let at = 0;
  let q = null;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if ((c === ";" && depth === 0) || i === body.length) {
      if (body.slice(at, i).trim()) parts.push({ at, text: body.slice(at, i) });
      at = i + 1;
    }
  }
  return parts;
}
const px = (v) => {
  const m = v.match(/(-?\d*\.?\d+)(px|rem|em)\b/);
  return m ? Number.parseFloat(m[1]) * (m[2] === "px" ? 1 : 16) : null;
};

// ---------------------------------------------------------------- violations

const violations = [];
const clip = (t) => (t.length > 160 ? `${t.slice(0, 157)}...` : t);
function add(file, src, starts, off, rule, fragment, message, literal) {
  const line = lineOf(starts, off);
  const text = src
    .slice(starts[line], starts[line + 1] ?? src.length)
    .replace(/\s+/g, " ")
    .trim();
  violations.push({
    file,
    line: line + 1,
    rule,
    message,
    fragment,
    snippet: clip(literal ?? text),
    key: (literal ?? text).slice(0, 200),
  });
}

function checkCopy(file, src, starts, items, computer) {
  for (const it of items) {
    const t = it.text;
    let m = t.match(DASH);
    if (m)
      add(
        file,
        src,
        starts,
        it.start + m.index,
        "dash",
        m[0],
        "long dash in copy, use a comma, colon or full stop",
      );
    m = t.match(BANG);
    if (m) add(file, src, starts, it.start + m.index + 1, "bang", "!", "exclamation mark in copy");
    m = t.match(BANNED);
    if (m) add(file, src, starts, it.start + m.index, "banned", m[0], `banned word "${m[0]}"`);
    m = t.match(EMOJI);
    if (m) add(file, src, starts, it.start + m.index, "emoji", m[0], "emoji in copy");
    if (computer && (it.kind === "text" || (/\s/.test(t.trim()) && !it.isClass))) {
      const scrubbed = t
        .replace(/\bconveno\s+(?:devices?|machines?)\b/gi, (s) => blank(s))
        .replace(/--?(?:device|machine)s?\b/gi, (s) => blank(s))
        // Protocol terms keep the word: device list, device flow, device key, relay device id ...
        .replace(
          /\b(?:relay )?device[- ](?:lists?|flow|keys?|ids?|login|bindings?|records?|type|code)\b/gi,
          (s) => blank(s),
        );
      m = scrubbed.match(COMPUTER);
      if (m)
        add(
          file,
          src,
          starts,
          it.start + m.index,
          "computer",
          m[0],
          `say "computer" instead of "${m[0]}"`,
        );
    }
  }
}

function checkCss(file, src, starts, base = 0) {
  const rules = parseCss(src);
  for (const r of rules) {
    for (const d of r.decls) {
      const where = `${r.selector} { ${d.prop}: ${d.value} }`;
      const flag = (rule, msg) => add(file, src, starts, base + d.start, rule, where, msg, where);
      if (/^(border-left|border-inline-start)(-width)?$/.test(d.prop)) {
        const w = px(d.value);
        if (w !== null && w >= 2 && !/\b(none|transparent)\b/.test(d.value))
          flag("accent-bar", `vertical accent bar (${d.prop} ${w}px)`);
      }
      if (d.prop === "box-shadow" || d.prop === "-webkit-box-shadow") {
        for (const sh of d.value.split(/,(?![^(]*\))/)) {
          if (!/\binset\b/.test(sh)) continue;
          const nums = [
            ...sh.replace(/\([^)]*\)/g, "").matchAll(/(-?\d*\.?\d+)(?:px)?(?=\s|$)/g),
          ].map((x) => Number.parseFloat(x[1]));
          if (nums.length >= 2 && nums[0] >= 2 && nums[1] === 0)
            flag("accent-bar", "inset box-shadow on the left edge");
        }
      }
    }
  }
  return rules;
}

const CSS_RULES = [];

// ---------------------------------------------------------------- run

for (const file of tracked) {
  const inSets = sets.filter((s) => hit(s.f, file) && !hit(skipRes, file));
  const isCss = hit(cssRes, file);
  if (inSets.length === 0 && !isCss) continue;
  const src = readFileSync(join(root, file), "utf8");
  const starts = lineStarts(src);
  const computer = inSets.some((s) => s.computer);
  const ext = file.slice(file.lastIndexOf(".") + 1);

  if (isCss) {
    const { strings } = scanJs(src.replace(/\/\*[\s\S]*?\*\//g, blank), { lineComments: false });
    checkCopy(
      file,
      src,
      starts,
      strings.map((s) => ({ ...s, kind: "string" })),
      false,
    );
    CSS_RULES.push({ file, rules: checkCss(file, src, starts), src, starts });
  }
  if (inSets.length === 0) continue;

  if (ext === "md" || ext === "mdx") {
    const text = markdownText(src);
    const items = [];
    let off = 0;
    for (const l of text.split("\n")) {
      if (l.trim()) items.push({ start: off, text: l, kind: "text" });
      off += l.length + 1;
    }
    checkCopy(file, src, starts, items, computer);
  } else if (ext === "astro") {
    let rest = src;
    const front = src.match(/^---\n[\s\S]*?\n---/);
    const items = [];
    if (front) {
      items.push(...scanJs(front[0]).strings.map((s) => ({ ...s, kind: "string" })));
      rest = blank(front[0]) + src.slice(front[0].length);
    }
    rest = rest.replace(/<!--[\s\S]*?-->/g, blank);
    for (const m of rest.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
      const at = m.index + m[0].indexOf(m[1]);
      CSS_RULES.push({
        file,
        rules: checkCss(file, m[1], starts, 0).map((r) => ({ ...r, start: r.start + at })),
        src,
        starts,
        base: at,
        css: m[1],
      });
    }
    for (const m of rest.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
      const at = m.index + m[0].indexOf(m[1]);
      items.push(
        ...scanJs(m[1]).strings.map((s) => ({ ...s, start: s.start + at, kind: "string" })),
      );
    }
    rest = rest.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, blank);
    const { strings, code } = scanJs(rest, { lineComments: false });
    for (const s of strings) {
      const before = rest.slice(Math.max(0, s.start - 12), s.start - 1);
      items.push({
        ...s,
        kind: "string",
        isClass: /\b(?:class|className|class:list|id|href|src|data-[\w-]+)\s*=\s*\{?\s*$/.test(
          before,
        ),
      });
    }
    items.push(...textNodes(code));
    checkCopy(file, src, starts, items, computer);
  } else if (ext === "css") {
    // handled above
  } else {
    const { strings, code } = scanJs(src);
    const items = strings.map((s) => {
      const before = src.slice(Math.max(0, s.start - 12), s.start - 1);
      return {
        ...s,
        kind: "string",
        isClass: /\b(?:class|className|id|href|src|key|type|name)\s*=\s*\{?\s*$/.test(before),
      };
    });
    if (ext === "tsx" || ext === "jsx") items.push(...textNodes(code));
    checkCopy(file, src, starts, items, computer);
  }
}

// nowrap: the command and code blocks named in BLOCKS (and `pre`) must not wrap.
const notes = [];
{
  const blocks = CSS_RULES.length ? ["pre", ...BLOCKS] : [];
  const all = CSS_RULES.flatMap((c) => c.rules.map((r) => ({ ...r, c })));
  for (const block of blocks) {
    const esc = block.replace(/[.\\]/g, "\\$&");
    const own = new RegExp(`(?:^|[\\s>+~,])${esc}(?![\\w-])(?![^,]*::)`);
    const mine = all.filter((r) => r.selector.split(",").some((s) => own.test(s.trim())));
    if (mine.length === 0) {
      notes.push(`nowrap: no CSS found for ${block}, cannot verify it`);
      continue;
    }
    const direct = mine.filter((r) =>
      r.selector
        .split(",")
        .some((s) =>
          new RegExp(`(?:^|[\\s>+~])${esc}(?:\\s+(?:code|span|\\.\\w+))?$`).test(s.trim()),
        ),
    );
    const decls = direct.flatMap((r) => r.decls.map((d) => ({ ...d, r })));
    const has = (p, re) => decls.some((d) => d.prop === p && re.test(d.value));
    // `pre` keeps its browser default, white-space: pre, unless a rule changes it.
    const ok =
      block === "pre" ||
      decls.some((d) => d.prop === "white-space" && /^(nowrap|pre)\b/.test(d.value));
    const scroll = has("overflow-x", /^(auto|scroll)\b/) || has("overflow", /^(auto|scroll)\b/);
    const bad = decls.find(
      (d) => d.prop === "white-space" && /^(normal|pre-wrap|pre-line|break-spaces)\b/.test(d.value),
    );
    const first = direct[0] ?? mine[0];
    const at = (first.c.base ?? 0) + first.start;
    const sel = block;
    const push = (message) => {
      const line = lineOf(first.c.starts, at);
      violations.push({
        file: first.c.file,
        line: line + 1,
        rule: "nowrap",
        message,
        fragment: sel,
        snippet: `${sel} { ... }`,
        key: `${sel} ${message}`,
      });
    };
    if (bad) push(`${block} lets commands wrap (white-space: ${bad.value})`);
    if (!ok) push(`${block} needs white-space: nowrap or pre so commands do not wrap`);
    if (!scroll) push(`${block} needs overflow-x: auto so a long command scrolls`);
  }
}

// ---------------------------------------------------------------- allowlist, baseline, report

function readList(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((l, i) => ({ l, n: i + 1 }))
    .filter(({ l }) => l.trim() && !l.trim().startsWith("#"));
}

const allow = [];
const problems = [];
for (const { l, n } of readList(ALLOW_FILE)) {
  const cut = l.lastIndexOf(" # ");
  const reason = cut < 0 ? "" : l.slice(cut + 3).trim();
  const body = cut < 0 ? l : l.slice(0, cut);
  const colon = body.indexOf(":");
  if (!reason || colon < 0) {
    problems.push(`scripts/style-allow.txt:${n}: needs the form "path:pattern # reason"`);
    continue;
  }
  let pat = body.slice(colon + 1).trim();
  let rule = null;
  const r = pat.match(/^@([\w-]+)\s+(.*)$/);
  if (r) [, rule, pat] = r;
  try {
    allow.push({
      path: globToRe(body.slice(0, colon).trim()),
      rule,
      re: new RegExp(pat),
      used: 0,
      n,
    });
  } catch {
    problems.push(`scripts/style-allow.txt:${n}: bad pattern`);
  }
}

const allowed = [];
let remaining = violations.filter((v) => {
  const a = allow.find(
    (e) =>
      e.path.test(v.file) &&
      (!e.rule || e.rule === v.rule) &&
      e.re.test(`${v.snippet} ${v.fragment}`),
  );
  if (a) {
    a.used++;
    allowed.push(v);
    return false;
  }
  return true;
});

const baseKey = (v) => `${v.file}\t${v.rule}\t${v.key}`;
if (args.has("--write-baseline")) {
  const lines = remaining.map(baseKey).sort();
  writeFileSync(
    BASE_FILE,
    `# Known violations. CI tolerates these and fails on anything new. Fix one, delete its line.\n# path<TAB>rule<TAB>source line\n${lines.join("\n")}\n`,
  );
  console.log(`wrote ${lines.length} entries to scripts/style-baseline.txt`);
  process.exit(0);
}
const budget = new Map();
for (const { l } of readList(BASE_FILE)) budget.set(l, (budget.get(l) ?? 0) + 1);
let baselined = 0;
remaining = remaining.filter((v) => {
  const k = baseKey(v);
  const left = budget.get(k) ?? 0;
  if (left > 0) {
    budget.set(k, left - 1);
    baselined++;
    return false;
  }
  return true;
});
const stale = [...budget.values()].reduce((a, b) => a + b, 0);

if (args.has("--list-allowed")) {
  for (const v of allowed) console.log(`${v.file}:${v.line}  ${v.rule}  ${v.snippet}`);
  process.exit(0);
}

remaining.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
for (const v of remaining)
  console.log(`${v.file}:${v.line}  [${v.rule}] ${v.message}\n    ${v.snippet}`);
for (const p of problems) console.log(p);
for (const nt of notes) console.log(`note: ${nt}`);
for (const a of allow.filter((e) => e.used === 0))
  console.log(`note: scripts/style-allow.txt:${a.n} matched nothing, remove it`);
if (stale)
  console.log(
    `note: ${stale} baseline entries no longer match, remove them from scripts/style-baseline.txt`,
  );
const summary = `${remaining.length} violation(s), ${allowed.length} allowed, ${baselined} in the baseline`;
console.log(
  remaining.length || problems.length
    ? `\ncheck-style: ${summary}`
    : `check-style: ok (${summary})`,
);
process.exit(remaining.length || problems.length ? 1 : 0);
