// Warns when a translated README was made from an older README.md.
//
// Each translation starts with a marker such as
//   <!-- source: README.md sha256:<hash> synced: 2026-12-05 -->
// This recomputes README.md's hash and lists the files whose marker differs. It always exits 0:
// a stale translation is a reminder, not a failure.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = [
  "README.zh-CN.md",
  "README.zh-TW.md",
  "README.ja.md",
  "README.ko.md",
  "README.de.md",
  "README.es.md",
  "README.fr.md",
  "README.id.md",
  "README.it.md",
  "README.pt-BR.md",
  "README.ru.md",
];
const hash = createHash("sha256")
  .update(readFileSync(join(root, "README.md")))
  .digest("hex");

const stale = [];
for (const file of files) {
  let text;
  try {
    text = readFileSync(join(root, file), "utf8");
  } catch {
    stale.push(`${file} (missing)`);
    continue;
  }
  const marker = /<!-- source: README\.md sha256:([0-9a-f]{64})/.exec(text);
  if (!marker) stale.push(`${file} (no source marker)`);
  else if (marker[1] !== hash) stale.push(file);
}

if (stale.length === 0) {
  console.log("Translations match README.md.");
} else {
  console.warn("These translations were made from an older README.md and may need an update:");
  for (const s of stale) console.warn(`  ${s}`);
  console.warn(`README.md sha256: ${hash}`);
}
