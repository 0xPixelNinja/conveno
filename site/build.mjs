// Builds the static site: src/pages/**/*.html (fragments with a small header comment) are wrapped
// in the shared layout and written to dist/, next to src/static, the brand assets, the sitemap
// and robots.txt. No dependencies. Run it with `pnpm --filter @conveno/site build`.

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "./src/commands.mjs";
import { DOCS_NAV, ORIGIN, SITE_NAV } from "./src/nav.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, "src");
const out = join(root, "dist");
const brandAssets = join(root, "..", "brand", "assets");

// Static CSS and JS keep their names, so each link carries a hash of the file. A deploy then
// changes the URL and no browser mixes a fresh page with a cached old stylesheet or script.
const versions = new Map();
function asset(name) {
  if (!versions.has(name)) {
    const hash = createHash("sha256")
      .update(readFileSync(join(src, "static", name)))
      .digest("hex");
    versions.set(name, `/${name}?v=${hash.slice(0, 10)}`);
  }
  return versions.get(name);
}

// Brand files the pages and the favicon set use. Copied from brand/, never edited here.
const BRAND_FILES = [
  "lockup-horizontal-light.svg",
  "lockup-horizontal-dark.svg",
  "mark-32-light.svg",
  "mark-32-dark.svg",
  "favicon.svg",
  "favicon.ico",
  "apple-touch-icon.png",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "social-preview.png",
  "site.webmanifest",
];

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const slug = (s) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files.push(...walk(p));
    else files.push(p);
  }
  return files;
}

function parsePage(file) {
  const text = readFileSync(file, "utf8");
  const m = /^<!--\n([\s\S]*?)\n-->\n/.exec(text);
  if (!m) throw new Error(`${file}: missing the header comment (title, description)`);
  const meta = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!meta.title || !meta.description) throw new Error(`${file}: title and description needed`);
  return { meta, body: text.slice(m[0].length) };
}

/** Give every h2 and h3 an id, so pages can link to sections. */
function addHeadingIds(html, file) {
  const seen = new Set();
  return html.replace(/<(h[23])(\s[^>]*)?>([\s\S]*?)<\/\1>/g, (all, tag, attrs = "", inner) => {
    const existing = /\sid="([^"]+)"/.exec(attrs);
    const id = existing ? existing[1] : slug(inner);
    if (!id) throw new Error(`${file}: heading without text: ${all}`);
    if (seen.has(id)) throw new Error(`${file}: duplicate heading id "${id}"`);
    seen.add(id);
    return existing ? all : `<${tag}${attrs} id="${id}">${inner}</${tag}>`;
  });
}

/** Copy each column head onto its cells as data-label, so CSS can stack a row as a card. */
function labelCells(table) {
  const heads = [...table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1]);
  return table.replace(/<tr>(?:(?!<\/tr>)[\s\S])*?<td[\s\S]*?<\/tr>/g, (row) => {
    let i = 0;
    return row.replace(/<td>/g, () => {
      const label = heads[i++] ?? "";
      return i === 1 ? "<td>" : `<td data-label="${escapeHtml(label)}">`;
    });
  });
}

/** Placeholders a page body can use to pull in generated content. */
function expand(html) {
  // A <pre> can scroll sideways, so a keyboard user must be able to focus it.
  const focusable = html
    .replace(/<pre(?![^>]*tabindex)/g, '<pre tabindex="0"')
    .replace(/<table class="cli-table">[\s\S]*?<\/table>/g, labelCells);
  return focusable.replace(/<!--\s*generate:([a-z-]+)\s*-->/g, (_, what) => {
    if (what === "commands") return renderCommands();
    // Shared fragments in src/partials. map-static is a snapshot of the live map, shown until
    // map.js draws the real one and with JS off; regenerate it with `node snapshot-map.mjs`.
    const partial = join(src, "partials", `${what}.html`);
    if (existsSync(partial)) return readFileSync(partial, "utf8");
    throw new Error(`unknown generate directive: ${what}`);
  });
}

function renderCommands() {
  return COMMANDS.map((c) => {
    const id = `conveno-${c.name}`;
    const flags = c.flags?.length
      ? `<dl class="flags">${c.flags
          .map(([f, d]) => `<dt><code>${escapeHtml(f)}</code></dt><dd>${d}</dd>`)
          .join("")}</dl>`
      : "";
    const hidden = c.hidden ? `<p class="note">${c.hidden}</p>` : "";
    return `<section class="command" aria-labelledby="${id}">
<h2 class="command-h" id="${id}"><code>conveno ${c.name}</code></h2>
<p class="usage"><code>${escapeHtml(c.usage)}</code></p>
${c.body}
${flags}${hidden}
</section>`;
  }).join("\n");
}

// The horizontal lockup, inlined so it follows the theme toggle. The file in brand/ is the
// source; only its two fills are swapped for the theme's ink and entry colours.
function lockup() {
  const svg = readFileSync(join(brandAssets, "lockup-horizontal-dark.svg"), "utf8").trim();
  const out = svg
    .replace(/ width="\d+" height="\d+"/, "")
    .replace(
      ' role="img" aria-label="Conveno"',
      ' class="lockup" aria-hidden="true" focusable="false"',
    )
    .replace('fill="#E4EAF1"', 'fill="currentColor"')
    .replace('fill="#8CA6FF"', 'class="lockup-point"');
  if (!out.includes('fill="currentColor"') || !out.includes("lockup-point") || out.includes("#"))
    throw new Error("brand/assets/lockup-horizontal-dark.svg changed shape; update lockup()");
  return out;
}
const LOCKUP = lockup();

const THEME_BUTTON = `<button class="iconbtn needs-js" type="button" id="theme" aria-label="Switch theme" title="Theme">
<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="7"/><path d="M12 5a7 7 0 0 1 0 14Z" fill="currentColor"/></svg>
</button>`;

function header(path) {
  const links = SITE_NAV.map((l) => {
    const current = l.href === "/" ? path === "/" : path.startsWith(l.href);
    const cls = l.wide ? ' class="wide-only"' : "";
    return `<li${cls}><a href="${l.href}"${current ? ' aria-current="page"' : ""}>${l.title}</a></li>`;
  }).join("");
  return `<header class="site-header">
<div class="wrap top">
<a class="brand" href="/" aria-label="Conveno, home">${LOCKUP}</a>
<nav aria-label="Main"><ul>${links}</ul></nav>
${THEME_BUTTON}
<a class="btn small-btn install-btn" href="/#start">Install</a>
</div>
</header>`;
}

const footer = `<footer class="site-footer">
<div class="wrap">
<div class="foot">
<div class="foot-brand">
<a class="brand" href="/" aria-label="Conveno, home">${LOCKUP}</a>
<p>Your AI coding sessions, working as a team.</p>
</div>
<nav aria-label="Product"><h2 class="foot-h">Product</h2><ul>
<li><a href="/#how">How it works</a></li>
<li><a href="/pricing/">Pricing</a></li>
<li><a href="/security/">Security</a></li>
</ul></nav>
<nav aria-label="Docs"><h2 class="foot-h">Docs</h2><ul>
<li><a href="/docs/getting-started/">Quickstart</a></li>
<li><a href="/docs/commands/">Commands</a></li>
<li><a href="/docs/clis/">Supported CLIs</a></li>
<li><a href="/docs/troubleshooting/">Troubleshooting</a></li>
</ul></nav>
<nav aria-label="Source"><h2 class="foot-h">Source</h2><ul>
<li><a href="https://github.com/0xPixelNinja/conveno">GitHub</a></li>
<li><a href="https://www.npmjs.com/package/@conveno/cli">npm</a></li>
<li><a href="https://github.com/0xPixelNinja/conveno/issues">Issues</a></li>
</ul></nav>
</div>
<div class="legal">
<span>0.2.0 release candidate</span>
<span>Core: <a href="https://github.com/0xPixelNinja/conveno/blob/main/LICENSE">Apache-2.0</a></span>
<span>Relay: AGPL-3.0</span>
<span><a href="/privacy/">Privacy</a></span>
<span><a href="/terms/">Terms</a></span>
<p class="aff">Security reports: <a href="mailto:security@conveno.dev">security@conveno.dev</a>. Code of conduct: <a href="mailto:conduct@conveno.dev">conduct@conveno.dev</a>.</p>
<p class="aff">Claude Code, Codex, OpenCode, Antigravity and Grok are products of their makers. Conveno is not affiliated with any of them. The Conveno name and brand assets are not covered by the code license.</p>
</div>
</div>
</footer>`;

function docsSidebar(path) {
  const groups = DOCS_NAV.map((g) => {
    const items = g.items
      .map(
        (i) =>
          `<li><a href="${i.href}"${i.href === path ? ' aria-current="page"' : ""}>${i.title}</a></li>`,
      )
      .join("");
    return `<div class="side-group"><p class="side-title">${g.title}</p><ul>${items}</ul></div>`;
  }).join("");
  return `<nav class="docs-side" aria-label="Documentation">${groups}</nav>`;
}

function layout({ path, meta, body }) {
  const url = `${ORIGIN}${path}`;
  const title = path === "/" ? meta.title : `${meta.title} | Conveno`;
  const isDocs = path.startsWith("/docs");
  const main = isDocs
    ? `<div class="wrap docs">${docsSidebar(path)}<article class="prose" id="content">${body}</article></div>`
    : `<div class="wrap"><article class="prose page" id="content">${body}</article></div>`;
  const landing = meta.layout === "landing";
  const scripts = (meta.scripts ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((f) => `<script src="${asset(f)}" defer></script>\n`)
    .join("");
  const notFound = path === "/404";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(meta.description)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F3F5F7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0D1520" media="(prefers-color-scheme: dark)">
${notFound ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url}">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="Conveno">
<meta property="og:title" content="${escapeHtml(meta.title)}">
<meta property="og:description" content="${escapeHtml(meta.description)}">
${notFound ? "" : `<meta property="og:url" content="${url}">\n`}<meta property="og:image" content="${ORIGIN}/assets/social-preview.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Conveno. Every AI coding session, in one meeting.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(meta.title)}">
<meta name="twitter:description" content="${escapeHtml(meta.description)}">
<meta name="twitter:image" content="${ORIGIN}/assets/social-preview.png">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/favicon.ico" sizes="48x48">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="manifest" href="/assets/site.webmanifest">
<link rel="preload" href="/fonts/bricolage-grotesque-latin-variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/martian-mono-latin-variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset("site.css")}">
<script src="${asset("theme.js")}"></script>
</head>
<body${landing ? ' class="landing"' : ""}>
<a class="skip" href="#content">Skip to content</a>
${header(path)}
<main${landing ? ' id="content"' : ""}>
${landing ? body : main}
</main>
${footer}
<script src="${asset("site.js")}" defer></script>
${scripts}
</body>
</html>
`;
}

function build() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(src, "static"), out, { recursive: true });

  mkdirSync(join(out, "assets"), { recursive: true });
  for (const f of BRAND_FILES) {
    const from = join(brandAssets, f);
    if (!existsSync(from)) throw new Error(`brand file missing: ${from}`);
    cpSync(from, join(out, "assets", f));
  }

  const urls = [];
  for (const file of walk(join(src, "pages"))) {
    const rel = relative(join(src, "pages"), file).split(sep).join("/");
    const { meta, body } = parsePage(file);
    const html = addHeadingIds(expand(body), rel);
    let path;
    let target;
    if (rel === "404.html") {
      path = "/404";
      target = join(out, "404.html");
    } else if (rel === "index.html") {
      path = "/";
      target = join(out, "index.html");
    } else {
      const dir = rel.replace(/(\/index)?\.html$/, "");
      path = `/${dir}/`;
      target = join(out, dir, "index.html");
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, layout({ path, meta, body: html }));
    if (rel !== "404.html") urls.push({ path, lastmod: meta.updated });
  }

  urls.sort((a, b) => a.path.localeCompare(b.path));
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `<url><loc>${ORIGIN}${u.path}</loc></url>`).join("\n")}
</urlset>
`;
  writeFileSync(join(out, "sitemap.xml"), sitemap);
  writeFileSync(
    join(out, "robots.txt"),
    `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`,
  );
  console.log(`built ${urls.length} pages into ${relative(process.cwd(), out) || "dist"}`);
}

build();
