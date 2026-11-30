// Checks the built site in dist/ without any network access:
// - every internal link, image, stylesheet, script and font points at a file that exists,
//   and every #fragment points at an id on the target page;
// - no page loads anything from another origin, and outbound links go only to known hosts;
// - nothing the strict CSP in _headers would block: inline scripts, inline styles, handlers;
// - each page has a title, a description, one h1, and alt text on every image.
// Run `node build.mjs` first (the `check:links` script does).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ORIGIN } from "./src/nav.mjs";

const dist = join(dirname(fileURLToPath(import.meta.url)), "dist");
if (!existsSync(dist)) {
  console.error("dist/ is missing: run `pnpm --filter @conveno/site build` first");
  process.exit(1);
}

const OUTBOUND_HOSTS = new Set([
  "github.com",
  "www.npmjs.com",
  // Cited by the privacy policy.
  "stripe.com",
  "docs.github.com",
  "www.edpb.europa.eu",
  "ico.org.uk",
]);
const problems = [];

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files.push(...walk(p));
    else files.push(p);
  }
  return files;
}

const files = walk(dist);
const pages = files.filter((f) => f.endsWith(".html"));
const idCache = new Map();

/** The built file for a site path such as /docs/ or /assets/x.svg, or null. */
function resolvePath(pathname) {
  const clean = decodeURIComponent(pathname);
  const candidates = clean.endsWith("/")
    ? [join(dist, clean, "index.html")]
    : [join(dist, clean), join(dist, clean, "index.html")];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

function idsOf(file) {
  if (!idCache.has(file)) {
    const html = readFileSync(file, "utf8");
    idCache.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  }
  return idCache.get(file);
}

for (const file of pages) {
  const rel = relative(dist, file).split(sep).join("/");
  const html = readFileSync(file, "utf8");
  const here = (n) => problems.push(`${rel}: ${n}`);

  if (!/<title>[^<]+<\/title>/.test(html)) here("no title");
  if (!/<meta name="description" content="[^"]{20,}"/.test(html)) here("no description");
  const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
  if (rel !== "index.html" && h1 !== 1) here(`expected one h1, found ${h1}`);
  if (rel === "index.html" && h1 !== 1) here(`expected one h1, found ${h1}`);

  if (/<style[\s>]/i.test(html)) here("inline <style> would be blocked by the CSP");
  if (/\sstyle="/i.test(html)) here("style attribute would be blocked by the CSP");
  if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html))
    here("inline <script> would be blocked by the CSP");
  if (/\son[a-z]+="/i.test(html)) here("inline event handler would be blocked by the CSP");
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    if (!/\salt="/.test(m[0])) here(`image without alt: ${m[0].slice(0, 80)}`);
  }

  const refs = [];
  for (const m of html.matchAll(/<(a|link|img|script|source|meta)\b([^>]*)>/g)) {
    const [, tag, attrs] = m;
    for (const a of attrs.matchAll(/\s(href|src|srcset|content)="([^"]*)"/g)) {
      if (tag === "meta" && !/^https?:|^\//.test(a[2])) continue;
      if (
        tag === "meta" &&
        a[1] === "content" &&
        !/property="(og:(url|image)|twitter:image)"|name="twitter:image"/.test(attrs)
      )
        continue;
      refs.push({ tag, attr: a[1], value: a[2] });
    }
  }

  for (const { tag, attr, value } of refs) {
    if (value.startsWith("mailto:")) continue;
    let url;
    try {
      url = new URL(
        value,
        `${ORIGIN}/${rel === "index.html" ? "" : rel.replace(/index\.html$/, "")}`,
      );
    } catch {
      here(`bad URL: ${value}`);
      continue;
    }
    if (url.origin !== ORIGIN) {
      const navigates = tag === "a";
      if (!navigates) here(`loads ${value} from another origin (${tag} ${attr})`);
      else if (!OUTBOUND_HOSTS.has(url.hostname)) here(`outbound link to unknown host: ${value}`);
      continue;
    }
    const target = resolvePath(url.pathname);
    if (!target) {
      here(`broken ${tag} ${attr}: ${value}`);
      continue;
    }
    if (url.hash && target.endsWith(".html")) {
      const id = decodeURIComponent(url.hash.slice(1));
      if (!idsOf(target).has(id)) here(`no #${id} on ${url.pathname}: ${value}`);
    }
  }
}

// The sitemap lists only pages that exist.
const sitemap = readFileSync(join(dist, "sitemap.xml"), "utf8");
for (const m of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
  const u = new URL(m[1]);
  if (!resolvePath(u.pathname)) problems.push(`sitemap.xml lists a missing page: ${m[1]}`);
}

if (problems.length > 0) {
  console.error(`check-links found ${problems.length} problem(s):\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`check-links ok: ${pages.length} pages`);
