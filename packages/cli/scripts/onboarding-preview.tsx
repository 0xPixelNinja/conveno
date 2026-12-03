/**
 * Draws every onboarding step once, as plain frames on stdout, with fake tools. For screenshots.
 *
 *   pnpm --filter @conveno/cli onboarding-preview                 colour, Unicode, 100x30
 *   pnpm --filter @conveno/cli onboarding-preview -- --ascii      the ASCII fallback
 *   pnpm --filter @conveno/cli onboarding-preview -- --plain      no colour
 *   pnpm --filter @conveno/cli onboarding-preview -- --size 60x20 another window size
 *   pnpm --filter @conveno/cli onboarding-preview -- --only 1-welcome --out DIR
 *                                     one step; `--out` writes onboarding-<id>.txt files, no colour
 *
 * Colour needs a terminal that supports it: run with FORCE_COLOR=3 when piping to a recorder.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Kit, renderAt } from "../src/tui/kit/harness.js";
import { createManualTicker } from "../src/tui/kit/ticker.js";
import { scenes } from "../src/tui/onboarding/fakes.js";
import { OnboardingView } from "../src/tui/onboarding/onboarding.js";

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(name);
const value = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const ascii = flag("--ascii");
const out = value("--out");
const colour = !flag("--plain") && !out;
const [columns = 100, rows = 30] = (value("--size") ?? "100x30").split("x").map(Number);
const only = value("--only");
const suffix = value("--size") && out ? `-${columns}x${rows}` : "";

const turns = async (n = 10): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

for (const scene of scenes()) {
  if (only && !scene.id.startsWith(only)) continue;
  const ticker = createManualTicker(scene.at ?? 0);
  const r = renderAt(
    <Kit ascii={ascii} colour={colour} motion={scene.at !== undefined && !out} ticker={ticker}>
      <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
    </Kit>,
    columns,
    rows,
  );
  await turns();
  const frame = r.lastFrame() ?? "";
  r.unmount();
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(
      join(out, `onboarding-${scene.id}${suffix}.txt`),
      `${stripVTControlCharacters(frame)}\n`,
    );
    continue;
  }
  const rule = ascii ? "-" : "─";
  process.stdout.write(
    `\n${rule.repeat(3)} ${scene.title} ${rule.repeat(Math.max(0, 60 - scene.title.length))}\n\n`,
  );
  process.stdout.write(`${frame}\n`);
}
