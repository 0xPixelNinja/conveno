/**
 * Draws the home screen once per case, as plain frames on stdout, with fake data. For screenshots.
 *
 *   pnpm --filter @conveno/cli home-preview                  colour, Unicode
 *   pnpm --filter @conveno/cli home-preview -- --ascii       the ASCII fallback
 *   pnpm --filter @conveno/cli home-preview -- --plain       no colour
 *   pnpm --filter @conveno/cli home-preview -- --save <dir>  also write each frame, colour
 *                                                            stripped, to <dir>/home-*.txt, and
 *                                                            with its colour codes to *.ansi
 *   pnpm --filter @conveno/cli home-preview -- --colours 16  a 16-colour terminal (no backdrop);
 *                                                            run with FORCE_COLOR=1, files end -16
 *
 * Cases: empty, 5 and 12 sessions at 120x30, then 14 sessions at 60x20, 80x24, 100x30 (with
 * space: the detail as a dialog), 120x30, 140x40 and 200x55 (the detail docked), then at 100x30
 * the dialogs: the menu, the activity log (a), a message (m) with the focus in the box and on
 * Send, rename (r) and rename from the menu (Back), remove (x), and the add-a-computer hint over Other
 * computers; and a window too small.
 * Colour needs a terminal that supports it: run with FORCE_COLOR=3 when piping to a recorder.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppActions, AppState } from "../src/tui/contract.js";
import { fakeStore, fleet, fleetActivity } from "../src/tui/home/fixtures.js";
import { Home } from "../src/tui/home/Home.js";
import { DialogProvider } from "../src/tui/kit/dialog.js";
import { Kit, renderAt } from "../src/tui/kit/harness.js";
import { makeUiTheme, ThemeProvider } from "../src/tui/ui.js";

const argv = process.argv.slice(2);
const args = new Set(argv);
const ascii = args.has("--ascii");
const colour = !args.has("--plain");
const saveAt = argv.indexOf("--save");
const saveDir = saveAt >= 0 ? argv[saveAt + 1] : undefined;
if (saveDir) mkdirSync(saveDir, { recursive: true });
const sixteen = argv[argv.indexOf("--colours") + 1] === "16" && args.has("--colours");
const theme = sixteen ? makeUiTheme({}, { colourLevel: 1, unicode: !ascii }) : undefined;
const suffix = sixteen ? "-16" : "";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips colour codes.
const strip = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

interface Case {
  title: string;
  file?: string;
  state: Partial<AppState>;
  columns: number;
  rows: number;
  /** Keys to type once drawn. */
  keys?: string[];
  actions?: Partial<AppActions>;
}

async function show(c: Case): Promise<void> {
  const store = fakeStore(c.state, c.actions);
  const home = (
    <DialogProvider>
      <Home
        store={store}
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
  );
  const r = renderAt(
    <Kit ascii={ascii} colour={colour}>
      {theme ? <ThemeProvider theme={theme}>{home}</ThemeProvider> : home}
    </Kit>,
    c.columns,
    c.rows,
  );
  await flush();
  for (const key of c.keys ?? []) {
    r.stdin.write(key);
    await flush();
  }
  const frame = r.lastFrame() ?? "";
  const rule = ascii ? "-" : "─";
  process.stdout.write(
    `\n${rule.repeat(3)} ${c.title} ${rule.repeat(Math.max(0, 70 - c.title.length))}\n\n`,
  );
  process.stdout.write(`${frame}\n`);
  if (saveDir && c.file) {
    const base = c.file.replace(/\.txt$/, suffix);
    writeFileSync(join(saveDir, `${base}.txt`), `${strip(frame)}\n`);
    writeFileSync(join(saveDir, `${base}.ansi`), `${frame}\n`);
  }
  r.unmount();
}

const team = (n: number): Partial<AppState> => ({
  sessions: fleet(n),
  activity: fleetActivity(),
  relay: { state: "connected" } as AppState["relay"],
  setup: {
    clis: [{ cli: "codex", label: "Codex", status: "needs-update" }],
    health: [{ level: "warn", text: "Codex needs an update", fixId: "init:codex" }],
  },
});

await show({ title: "Empty", state: {}, columns: 100, rows: 24 });
for (const n of [5, 12]) {
  await show({
    title: `${n} sessions at 120x30`,
    file: `home-120x30-${n}.txt`,
    state: team(n),
    columns: 120,
    rows: 30,
  });
}
for (const [columns, rows] of [
  [60, 20],
  [80, 24],
  [100, 30],
  [120, 30],
  [140, 40],
  [200, 55],
] as const) {
  await show({
    title: `14 sessions at ${columns}x${rows}`,
    file: `home-${columns}x${rows}.txt`,
    state: team(14),
    columns,
    rows,
  });
}
await show({
  title: "80x24, an update waits",
  file: "home-80x24-update.txt",
  state: { ...team(5), setup: undefined, update: { current: "0.2.1", latest: "0.2.2" } },
  columns: 80,
  rows: 24,
});
await show({
  title: "100x30, the update dialog after u",
  file: "home-100x30-update.txt",
  state: { ...team(5), setup: undefined, update: { current: "0.2.1", latest: "0.2.2" } },
  columns: 100,
  rows: 30,
  keys: ["u"],
});
await show({
  title: "100x30, Where (a window can open)",
  file: "home-100x30-where.txt",
  state: {
    ...team(5),
    setup: { clis: [{ cli: "codex", label: "Codex", status: "ready", chosen: true }], health: [] },
  },
  columns: 100,
  rows: 30,
  actions: { canOpenWindow: () => true },
  keys: ["n", "\r", ..."check the tests", "\r"],
});
await show({
  title: "100x30, space: the detail as a dialog",
  file: "home-100x30-peek.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["\x1b[B", " "],
});
await show({
  title: "100x30, the menu open",
  file: "home-100x30-menu.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["/"],
});
await show({
  title: "100x30, the activity log open (a)",
  file: "home-100x30-activity.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["a"],
});
await show({
  title: "100x30, a message (m)",
  file: "home-100x30-message.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["\x1b[B", "m", ..."run the tests"],
});
await show({
  title: "100x30, a message, the focus on Send (down)",
  file: "home-100x30-message-send.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["\x1b[B", "m", ..."run the tests", "\x1b[B"],
});
await show({
  title: "100x30, rename (r)",
  file: "home-100x30-rename.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["\x1b[B", "r"],
});
await show({
  title: "100x30, rename from the menu (Back)",
  file: "home-100x30-rename-menu.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["\x1b[B", "/", ..."rename", "\r"],
});
await show({
  title: "100x30, remove (x)",
  file: "home-100x30-remove.txt",
  state: team(14),
  columns: 100,
  rows: 30,
  keys: ["\x1b[B", "x"],
});
await show({
  title: "100x30, the add-a-computer hint over Other computers",
  file: "home-100x30-pairing.txt",
  state: {
    ...team(14),
    account: { signedIn: true, checked: true, plan: "pro" },
    relay: {
      state: "connected",
      device: { deviceId: "d1", name: "desk", fingerprint: "ab:cd" },
      peers: [],
    } as unknown as AppState["relay"],
    devices: {
      devices: [
        {
          deviceId: "d1",
          name: "desk",
          fingerprint: "ab:cd",
          self: true,
          online: true,
          sessions: 0,
          addedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      revoked: [],
      approvers: [],
    } as unknown as AppState["devices"],
  },
  columns: 100,
  rows: 30,
  keys: ["/", ..."other", "\r", "a"],
});
const helperTeam = (): Partial<AppState> => ({
  ...team(5),
  setup: {
    clis: [
      { cli: "claude", label: "Claude Code", status: "ready" },
      { cli: "codex", label: "Codex", status: "ready" },
    ],
    health: [],
  },
});
const checkup = {
  getCheckup: async () => ({
    groups: [
      { title: "Conveno", lines: [{ level: "ok" as const, text: "Conveno is running" }] },
      {
        title: "Codex",
        note: "0.5.0",
        lines: [{ level: "warn" as const, text: "Needs a quick update", fixId: "init:codex" }],
      },
      {
        title: "Claude Code",
        note: "2.1.0",
        lines: [
          { level: "ok" as const, text: "Set up and working" },
          { level: "info" as const, text: "It wakes up when a message comes in." },
        ],
      },
      {
        title: "Helpers",
        lines: [{ level: "info" as const, text: "Helpers may: read and edit" }],
      },
    ],
  }),
};
for (const [columns, rows] of [
  [80, 24],
  [60, 20],
] as const) {
  await show({
    title: `${columns}x${rows}, start a helper (n), the task`,
    file: `home-${columns}x${rows}-start.txt`,
    state: helperTeam(),
    columns,
    rows,
    keys: ["n", "\r", ..."check the tests in api/"],
  });
  await show({
    title: `${columns}x${rows}, start a helper, the details`,
    file: `home-${columns}x${rows}-start-options.txt`,
    state: helperTeam(),
    columns,
    rows,
    keys: ["n", "\r", ..."check the tests in api/", "\r"],
  });
  await show({
    title: `${columns}x${rows}, check setup (c)`,
    file: `home-${columns}x${rows}-check.txt`,
    state: helperTeam(),
    columns,
    rows,
    keys: ["c"],
    actions: checkup,
  });
}
await show({
  title: "80x24, stop (s)",
  file: "home-80x24-stop.txt",
  state: helperTeam(),
  columns: 80,
  rows: 24,
  keys: ["\x1b[B", "s"],
});
await show({
  title: "80x24, helper downloads (menu)",
  file: "home-80x24-downloads.txt",
  state: helperTeam(),
  columns: 80,
  rows: 24,
  keys: ["/", ..."downloads", "\r"],
});
await show({ title: "Too small (36 columns)", state: team(6), columns: 36, rows: 10 });
