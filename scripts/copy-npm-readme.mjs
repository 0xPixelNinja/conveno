// Prepack step: writes the root README.md into the package being packed (the cwd) as README.md,
// so the npm page is the same text as the GitHub page. Relative links and image sources are
// rewritten to absolute GitHub URLs, because npm has no repository files to resolve them against.
// The copy is not committed (see .gitignore).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAW = "https://raw.githubusercontent.com/0xPixelNinja/conveno/main/";
const BLOB = "https://github.com/0xPixelNinja/conveno/blob/main/";

const isRelative = (url) => url !== "" && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url);
const clean = (url) => url.replace(/^\.\//, "");
const image = (url) =>
  isRelative(url) ? `${RAW}${clean(url)}${url.endsWith(".svg") ? "?sanitize=true" : ""}` : url;
const link = (url) => (isRelative(url) ? `${BLOB}${clean(url)}` : url);

export function toNpmReadme(text) {
  return text
    .replace(/\b(src|srcset)="([^"]*)"/g, (_, attr, url) => `${attr}="${image(url)}"`)
    .replace(/\bhref="([^"]*)"/g, (_, url) => `href="${link(url)}"`)
    .replace(
      /(!?)\]\(([^)\s]+)\)/g,
      (_, bang, url) => `${bang}](${bang ? image(url) : link(url)})`,
    );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  writeFileSync(
    join(process.cwd(), "README.md"),
    toNpmReadme(readFileSync(join(root, "README.md"), "utf8")),
  );
}
