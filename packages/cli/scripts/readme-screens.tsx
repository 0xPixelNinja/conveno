/**
 * Draws three screens for the README's feature list, with a small made-up team, and writes each as
 * two SVGs in brand/assets: readme-setup-*.svg (the first run, setting things up, with details),
 * readme-helper-*.svg (starting a helper) and readme-computers-*.svg (other computers).
 * The home screen comes from readme-shot.tsx. Like there, the app sits on a dark terminal and only
 * the window frame follows the page theme.
 *
 * Run from packages/cli after `pnpm build`:
 *
 *   pnpm exec tsdown -c false scripts/readme-screens.tsx -d node_modules/.readme-screens \
 *     --platform node --target node24 --no-dts --clean \
 *     && FORCE_COLOR=3 node node_modules/.readme-screens/readme-screens.js
 *
 * Add `--txt` to also print the plain frames.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliKind, Session } from "@conveno/protocol";
import type { ReactNode } from "react";
import type { AppActions, AppState } from "../src/tui/contract.js";
import type { HomeDeps } from "../src/tui/home/deps.js";
import { type FakeStore, fakeSession, fakeStore, sid } from "../src/tui/home/fixtures.js";
import { Home } from "../src/tui/home/Home.js";
import { DialogProvider } from "../src/tui/kit/dialog.js";
import { Kit, renderAt } from "../src/tui/kit/harness.js";
import { tool } from "../src/tui/onboarding/fakes.js";
import { OnboardingView } from "../src/tui/onboarding/onboarding.js";
import { type Action, initialState, reduce, type State } from "../src/tui/onboarding/state.js";
import { assertColour, type Cell, document, parse, rowSvg } from "./terminal-svg.js";

process.env.TZ = "UTC";
const NOW = Date.parse("2026-12-05T10:30:00.000Z");
Date.now = () => NOW;

const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const startedBy = (n: number, name: string): Partial<Session> => ({
  helper: true,
  deliveryTier: "acp",
  spawned: true,
  startedBy: sid(n) as Session["id"],
  startedByName: name as never,
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/* ---------- the first run ---------- */

const play = (s: State, ...a: Action[]): State => a.reduce(reduce, s);
const picked: CliKind[] = ["claude", "codex", "opencode"];
const done = (cli: CliKind, lines: string[]): Action[] => [
  { type: "rowStart", cli },
  ...lines.map((line): Action => ({ type: "rowLine", cli, line })),
  { type: "rowDone", cli, result: { ok: true } },
];
const BACKUPS = "Backups go to ~/.local/share/conveno/backups/<timestamp>/";
const setup = play(
  initialState("welcome"),
  {
    type: "loaded",
    tools: picked.map((id) => tool(id)),
    signedIn: false,
    chosen: [],
  },
  { type: "begin" },
  { type: "pick", ids: picked },
  { type: "submitTools" },
  { type: "chooseAccess", access: "edit" },
  ...done("claude", [
    "changes ~/.claude.json: add the conveno MCP server",
    "changes ~/.claude/settings.json: add the Conveno hooks",
    BACKUPS,
  ]),
  ...done("codex", [
    "changes ~/.codex/config.toml: add the conveno MCP server",
    "creates ~/.codex/hooks.json: add the Conveno hooks",
    BACKUPS,
  ]),
  ...done("opencode", [
    "changes ~/.config/opencode/opencode.json: add the conveno MCP server",
    "creates ~/.config/opencode/plugins/conveno.js: add the plugin",
    BACKUPS,
  ]),
  { type: "toggleDetails" },
);

async function drawSetup(COLUMNS: number): Promise<string> {
  const r = renderAt(
    <Kit colour>
      <OnboardingView s={setup} dispatch={() => {}} signIn={() => {}} />
    </Kit>,
    COLUMNS,
    COLUMNS < 60 ? 28 : 25,
  );
  await flush();
  const frame = r.lastFrame() ?? "";
  r.unmount();
  return frame;
}

/* ---------- the home screen, driven by keys ---------- */

const team = (): Session[] => [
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
    cwd: "/code/shop",
    ...startedBy(1, "main"),
    startedAt: ago(31),
  }),
  fakeSession(3, {
    cli: "opencode",
    name: "login-page",
    status: "busy",
    statusText: "building the form",
    cwd: "/code/shop",
    ...startedBy(1, "main"),
    startedAt: ago(29),
  }),
];
const lines = [
  'Claude Code (main) → Codex (api) "fix the failing auth tests"',
  'Claude Code (main) → OpenCode (login-page) "build the login form"',
  'Codex (api) → Claude Code (main) "2 of 3 fixed, one to go"',
];
const activity = lines.map((text, i) => ({
  id: i + 1,
  at: NOW - (lines.length - i) * 60_000,
  text,
}));
const deps: HomeDeps = {
  signIn: async () => undefined,
  signOut: async () => undefined,
  stopService: async () => undefined,
  startService: async () => undefined,
  restartService: async () => undefined,
  loginStart: async () => true,
  removeSetup: async () => undefined,
};
const homeTree = (store: FakeStore): ReactNode => (
  <Kit colour>
    <DialogProvider>
      <Home store={store} deps={deps} onSetup={() => undefined} onQuit={() => undefined} />
    </DialogProvider>
  </Kit>
);

async function drive(
  store: FakeStore,
  cols: number,
  rows: number,
  keys: string[],
): Promise<string> {
  const r = renderAt(homeTree(store), cols, rows);
  await flush();
  for (const k of keys) {
    r.stdin.write(k);
    await flush();
  }
  const frame = r.lastFrame() ?? "";
  r.unmount();
  return frame;
}

const NAMES: Record<CliKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  grok: "Grok Build",
};
const setupOf = (): AppState["setup"] => ({
  clis: (Object.keys(NAMES) as CliKind[]).map((cli) => ({
    cli,
    label: NAMES[cli],
    status: "ready",
  })),
  health: [],
});

const KEY = { down: "\u001b[B", right: "\u001b[C", enter: "\r" };

async function drawHelper(cols: number): Promise<string> {
  const store = fakeStore({ sessions: team(), activity, setup: setupOf() }, {
    spawn: () => new Promise(() => undefined),
    workFolder: () => "~/code/shop",
    canOpenWindow: () => true,
  } as Partial<AppActions>);
  return drive(store, cols, cols < 60 ? 15 : 20, [
    "n",
    KEY.down,
    KEY.enter,
    ..."write tests for the cart",
    KEY.enter,
  ]);
}

const device = (name: string, self: boolean, sessions: number) => ({
  deviceId: name,
  name,
  fingerprint: "ab:cd",
  self,
  online: true,
  sessions,
  addedAt: "2026-12-01T10:00:00.000Z",
});

async function drawComputers(cols: number): Promise<string> {
  const store = fakeStore({
    sessions: team(),
    activity,
    setup: setupOf(),
    account: { signedIn: true, checked: true, plan: "free" },
    relay: {
      state: "connected",
      device: { deviceId: "desk", name: "desk", fingerprint: "ab:cd" },
      peers: [],
    } as never,
    devices: { devices: [device("desk", true, 0), device("laptop", false, 2)] } as never,
  } as Partial<AppState>);
  return drive(store, cols, cols < 60 ? 15 : 20, ["/", ..."oth", KEY.enter]);
}

/* ---------- SVG ---------- */

const SHOTS: { file: string; draw: (cols: number) => Promise<string>; alt: string }[] = [
  {
    file: "readme-setup",
    draw: drawSetup,
    alt: "Conveno's first run, setting things up. Claude Code, Codex and OpenCode each show a check mark and connected. The details below list every file it changed for each tool, such as ~/.claude/settings.json and ~/.codex/config.toml, and where the backups went.",
  },
  {
    file: "readme-helper",
    draw: drawHelper,
    alt: "Starting a helper from the Conveno home screen. A dialog asks you to check the details: a Codex session in ~/code/shop, in the background, allowed to edit, with the task: write tests for the cart.",
  },
  {
    file: "readme-computers",
    draw: drawComputers,
    alt: "The Other computers screen in Conveno. Two computers are linked: desk, the one you are on, and laptop, which has two sessions in the team.",
  },
];
// Wide for the page, narrow (the app in a 52-column window) for phones.
const SIZES = [
  { suffix: "", cols: 88 },
  { suffix: "-narrow", cols: 52 },
];
const shots: { file: string; frame: string; alt: string }[] = [];
for (const s of SHOTS) {
  for (const z of SIZES)
    shots.push({ file: s.file + z.suffix, frame: await s.draw(z.cols), alt: s.alt });
}

const out = join(process.cwd(), "../../brand/assets");
for (const s of shots) {
  assertColour(s.frame);
  // The first run centres its card in the window: drop the empty rows around it.
  const cells = parse(s.frame);
  const blank = (row: Cell[] | undefined): boolean => row?.every((c) => c.ch === " ") ?? false;
  while (blank(cells[0])) cells.shift();
  while (blank(cells[cells.length - 1])) cells.pop();
  const cols = Math.max(...cells.map((r) => r.length));
  const body = cells.map((row, y) => rowSvg(row, y)).join("");
  for (const page of ["light", "dark"] as const) {
    writeFileSync(
      join(out, `${s.file}-${page}.svg`),
      document({ page, cols, rows: cells.length, alt: s.alt, body }),
    );
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips colour codes.
  if (process.argv.includes("--txt")) console.log(s.frame.replace(/\x1b\[[0-9;]*m/g, ""));
}
console.log(`Wrote ${shots.map((s) => s.file).join(", ")} (light and dark) to ${out}`);
