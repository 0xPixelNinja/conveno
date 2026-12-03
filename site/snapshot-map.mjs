// Draws src/partials/map-static.html: the landing page's session map in its settled state, as
// plain SVG. The page shows it until map.js draws the live map, and in place of it with
// JavaScript off. Run it after changing map.js, from a folder where `playwright` resolves:
//   node /path/to/site/snapshot-map.mjs
// It builds the site, serves dist/ on port 4174, and rebuilds once the snapshot is written.

import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(join(process.cwd(), "noop.js"))("playwright");

execFileSync("node", [join(here, "build.mjs")], { stdio: "inherit" });
const server = spawn("node", [join(here, "preview.mjs"), "4174"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 600));

// Runs in the page: copy the live map, minus ids, focus stops and inline styles.
function capture(cls) {
  const stage = document.getElementById("stage");
  stage.snapshot();
  const live = document.getElementById("map");
  const svg = live.cloneNode(true);
  for (const n of svg.querySelectorAll("title, desc, .pk")) n.remove();
  for (const n of [svg, ...svg.querySelectorAll("*")]) {
    const style = n.getAttribute("style") ?? "";
    const t = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(style);
    if (t) n.setAttribute("transform", `translate(${t[1]} ${t[2]}) scale(${t[3]})`);
    for (const a of ["style", "id", "tabindex", "role", "aria-label", "aria-labelledby"])
      n.removeAttribute(a);
    if (n.getAttribute("class") === "") n.removeAttribute("class");
  }
  svg.setAttribute("class", `map-snap ${cls}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", live.querySelector("desc").textContent);
  return svg.outerHTML;
}

const browser = await chromium.launch();
const out = [];
for (const [width, cls] of [
  [1440, "snap-wide"],
  [390, "snap-tall"],
]) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.goto("http://127.0.0.1:4174/");
  await page.evaluate(() => document.fonts.ready);
  out.push(await page.evaluate(capture, cls));
  await page.close();
}
await browser.close();
server.kill();

writeFileSync(
  join(here, "src", "partials", "map-static.html"),
  `<!-- Written by snapshot-map.mjs from map.js. Do not edit by hand. -->\n${out.join("\n")}\n`,
);
execFileSync("node", [join(here, "build.mjs")], { stdio: "inherit" });
console.log("wrote src/partials/map-static.html");
