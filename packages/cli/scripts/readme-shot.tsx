/**
 * Draws the home screen with a small made-up team and writes it as SVGs for the README:
 * brand/assets/readme-home-dark.svg and readme-home-light.svg, and readme-home-narrow-*.svg (the
 * app in a 52-column window, for phones). All show the app on a dark terminal; only the window
 * frame around it follows the page theme.
 *
 * Run from packages/cli after `pnpm build`:
 *
 *   pnpm exec tsdown -c false scripts/readme-shot.tsx -d node_modules/.readme-shot \
 *     --platform node --target node24 --no-dts --clean \
 *     && FORCE_COLOR=3 node node_modules/.readme-shot/readme-shot.js
 *
 * Add `--txt` to also print the plain frame.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "@conveno/protocol";
import type { ActivityEntry } from "../src/tui/contract.js";
import { fakeSession, fakeStore, sid } from "../src/tui/home/fixtures.js";
import { Home } from "../src/tui/home/Home.js";
import { DialogProvider } from "../src/tui/kit/dialog.js";
import { Kit, renderAt } from "../src/tui/kit/harness.js";
import { assertColour, document, parse, rowSvg } from "./terminal-svg.js";

process.env.TZ = "UTC";
const NOW = Date.parse("2026-12-05T10:30:00.000Z");
Date.now = () => NOW;

const ROWS = 18;
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const startedBy = (n: number, name: string): Partial<Session> => ({
  helper: true,
  deliveryTier: "acp",
  spawned: true,
  startedBy: sid(n) as Session["id"],
  startedByName: name as never,
});

const sessions: Session[] = [
  fakeSession(1, {
    name: "main",
    status: "busy",
    statusText: "planning the work",
    cwd: "/code/shop",
    startedAt: ago(42),
  }),
  fakeSession(2, {
    cli: "codex",
    name: "api",
    status: "busy",
    statusText: "fixing auth tests",
    ...startedBy(1, "main"),
    startedAt: ago(31),
  }),
  fakeSession(3, {
    cli: "opencode",
    name: "login-page",
    status: "busy",
    statusText: "building the form",
    ...startedBy(1, "main"),
    startedAt: ago(29),
  }),
  fakeSession(4, {
    cli: "antigravity",
    name: "styles",
    unreadCount: 1,
    ...startedBy(1, "main"),
    startedAt: ago(12),
  }),
  fakeSession(5, {
    cli: "grok",
    name: "docs",
    status: "waiting_on_question",
    statusText: "waiting for you: publish now?",
    cwd: "/code/docs",
    startedAt: ago(55),
  }),
];

const lines = [
  'Claude Code (main) → Codex (api) "fix the failing auth tests"',
  'Claude Code (main) → OpenCode (login-page) "build the login form"',
  'Codex (api) → Claude Code (main) "2 of 3 fixed, one to go"',
  'Claude Code (main) → Antigravity (styles) "match the new colours"',
  "Antigravity (styles) woke up",
];
const activity: ActivityEntry[] = lines.map((text, i) => ({
  id: i + 1,
  at: NOW - (lines.length - i) * 60_000,
  text,
}));

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

async function draw(columns: number): Promise<string> {
  const r = renderAt(
    <Kit colour>
      <DialogProvider>
        <Home
          store={fakeStore({ sessions, activity })}
          deps={{
            signIn: async () => undefined,
            signOut: async () => undefined,
            stopService: async () => undefined,
            startService: async () => undefined,
            restartService: async () => undefined,
            loginStart: async () => true,
            removeSetup: async () => undefined,
          }}
          onSetup={() => undefined}
          onQuit={() => undefined}
        />
      </DialogProvider>
    </Kit>,
    columns,
    ROWS,
  );
  await flush();
  const frame = r.lastFrame() ?? "";
  r.unmount();
  assertColour(frame);
  return frame;
}

const ALT =
  "The Conveno home screen in a terminal. Claude Code session main is planning the work. Under it, Codex api and OpenCode login-page, helpers it started, are working and Antigravity styles is waking up. Grok Build docs is waiting for you, in amber, asking: publish now? An activity box below lists the messages the sessions sent each other.";

function svg(frame: string, page: "light" | "dark"): string {
  const cells = parse(frame);
  const cols = Math.max(...cells.map((r) => r.length));
  const body = cells.map((row, y) => rowSvg(row, y)).join("");
  return document({ page, cols, rows: cells.length, alt: ALT, body });
}

const out = join(process.cwd(), "../../brand/assets");
for (const [suffix, columns] of [
  ["", 88],
  ["-narrow", 52],
] as const) {
  const frame = await draw(columns);
  writeFileSync(join(out, `readme-home${suffix}-dark.svg`), svg(frame, "dark"));
  writeFileSync(join(out, `readme-home${suffix}-light.svg`), svg(frame, "light"));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips colour codes.
  if (process.argv.includes("--txt")) console.log(frame.replace(/\x1b\[[0-9;]*m/g, ""));
}
console.log(`Wrote readme-home and readme-home-narrow (light and dark) to ${out}`);
