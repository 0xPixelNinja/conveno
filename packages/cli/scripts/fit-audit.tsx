/**
 * Draws every screen and dialog at the window sizes people start with, and checks each frame for
 * text that is cut, runs past the window or breaks a box's border. For finding and fixing layout
 * bugs; the rules it checks are in src/tui/DESIGN.md ("Text that matters is never cut").
 *
 *   pnpm --filter @conveno/cli fit-audit                    every case at every size, a report
 *   pnpm --filter @conveno/cli fit-audit -- --out DIR       also write each frame to DIR/*.txt
 *   pnpm --filter @conveno/cli fit-audit -- --only signin   cases whose id starts with that
 *   pnpm --filter @conveno/cli fit-audit -- --size 80x25    one size
 *   pnpm --filter @conveno/cli fit-audit -- --strict        exit 1 if a frame at 120x30, 100x30,
 *                                                           80x25 or 80x24 has an issue (the
 *                                                           smaller sizes are reported but do not
 *                                                           fail)
 *
 * Sizes: 120x30 (Windows Terminal), 80x25 (the classic Windows console), 80x24, 160x40, 100x30, 60x20
 * and 40x15 (the smallest the app draws for). A case lists the strings that must show whole
 * (URLs, codes, commands, paths, reasons): the check joins wrapped rows, so wrapping is fine and
 * cutting is not. It also reports a sentence that wraps onto one or two short words ("orphan") and
 * a path or URL broken between two letters ("split").
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { LinkRequest, LinkStatus, Session } from "@conveno/protocol";
import { Box, Text } from "ink";
import { type ReactNode, useEffect } from "react";
import type { AppActions, AppState } from "../src/tui/contract.js";
import { AccountScreen } from "../src/tui/home/account.js";
import { ComputersScreen } from "../src/tui/home/computers.js";
import type { HomeDeps } from "../src/tui/home/deps.js";
import {
  fakeRequest,
  fakeSession,
  fakeStore,
  fleet,
  fleetActivity,
  sid,
} from "../src/tui/home/fixtures.js";
import { Home } from "../src/tui/home/Home.js";
import { DialogProvider, useDialog } from "../src/tui/kit/dialog.js";
import { checkFrame, type FrameIssue, readable } from "../src/tui/kit/fit-check.js";
import { Kit, renderAt } from "../src/tui/kit/harness.js";
import { createManualTicker } from "../src/tui/kit/ticker.js";
import { scenes } from "../src/tui/onboarding/fakes.js";
import { OnboardingView } from "../src/tui/onboarding/onboarding.js";
import type { LinkView } from "../src/tui/pair.js";

const argv = process.argv.slice(2);
const value = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = value("--out");
const only = value("--only");
const ascii = argv.includes("--ascii");
const strict = argv.includes("--strict");
// The sizes people really start with. --strict fails only on these.
const DEFAULT_SIZES = new Set(["120x30", "100x30", "80x25", "80x24"]);
const SIZES: [number, number][] = value("--size")
  ? [value("--size")?.split("x").map(Number) as [number, number]]
  : [
      [120, 30],
      [80, 25],
      [80, 24],
      [160, 40],
      [100, 30],
      [60, 20],
      [40, 15],
    ];

/**
 * Cuts that are on purpose. Each rule names the screens and the region of the frame it covers; the
 * checker still reports every other "…". "missing:" issues are never allowed.
 */
const PROGRESS =
  /\b(Checking your tools|Setting things up|updating|installing|reconnecting|connecting)…/g;
interface AllowRule {
  why: string;
  screens: RegExp;
  /** The row (trimmed) the "…" is on, and the whole frame. */
  row: (row: string, frame: string) => boolean;
}
const ALLOW: AllowRule[] = [
  {
    why: "docked detail, helpers list: a long name or state is shortened, the full text is in the row on the left",
    screens: /^(?!onboarding)/,
    row: (row) => /(│ │ [●○◉✗]|│ \S) \S[^│]*… [^│]* │$/.test(row),
  },
  {
    why: "a progress label ends in …, nothing is cut (the strings are in the app source)",
    screens: /./,
    row: (row) => !row.replace(PROGRESS, "").includes("…"),
  },
  {
    why: "session table cells: the full value is in peek. The words 'waiting for permission' are never cut",
    screens: /^(?!onboarding)/,
    row: (row) =>
      /^│ [› ] \S {1,2}\S/.test(row) &&
      (row.match(/waiting for p[a-z]*…/)?.[0] ?? "waiting for permission…") ===
        "waiting for permission…",
  },
  {
    why: "a session table row beside a dialog's bottom edge: the full value is in peek",
    screens: /^(?!onboarding)/,
    row: (row) => /╰─+╯ [^│]*…/.test(row),
  },
  {
    why: "Activity rows on home: the full text is in the entry itself (a)",
    screens: /^(?!onboarding)/,
    row: (row) => /│ [A-Z][a-z]{2} \d/.test(row),
  },
  {
    why: "the docked detail: a helper's state in its Helpers list and a line of Last messages, whole in its own detail and in the activity",
    screens: /^(?!onboarding)/,
    row: (row) => /[│╮╯][^│…]{1,70}… │$/.test(row) && !/\bmissing\b/.test(row),
  },
  {
    why: "a session name in a dialog title",
    screens: /^(?!onboarding)/,
    row: (row) => /╭─ [^╮]*\([^)╮]*… ─+╮/.test(row),
  },
  {
    why: "the list says how many more rows there are",
    screens: /^(?!onboarding)/,
    row: (row) => /│ … \d+/.test(row),
  },
  {
    why: "Your tools: the selected line is shown whole under the list",
    screens: /^check/,
    row: (row, frame) => {
      const head = row
        .match(/([^│…]{12,}?)…/)?.[1]
        ?.trim()
        .slice(-20);
      return head ? readable(frame).split(head).length > 2 : false;
    },
  },
];
const turns = async (n = 10): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/* ---------- data ---------- */

const WINPATH = "C:\\Users\\Alexandra.Whitfield\\AppData\\Roaming\\npm\\node_modules\\conveno";
const WINPROJ = "C:\\Users\\Alexandra.Whitfield\\Documents\\GitHub\\payments-service\\api";
const URL_FULL = "https://app.conveno.dev/device?user_code=56PD79JH";
const CODE = "56PD-79JH";

const neverDone = (): Promise<never> => new Promise(() => undefined);

function deps(over: Partial<HomeDeps> = {}): HomeDeps {
  return {
    signIn: async () => undefined,
    signOut: async () => undefined,
    stopService: async () => undefined,
    startService: async () => undefined,
    restartService: async () => undefined,
    loginStart: async () => true,
    removeSetup: async () => undefined,
    ...over,
  };
}
const codeDeps = deps({
  signIn: (onCode) => {
    onCode({ url: URL_FULL, page: "https://app.conveno.dev/device", code: CODE } as never);
    return neverDone();
  },
});
const failDeps = deps({
  signIn: async () => {
    throw new Error(
      `Couldn't reach https://api.conveno.dev (ECONNREFUSED). Check your connection and try again.`,
    );
  },
});

const team = (n: number): Partial<AppState> => ({
  sessions: fleet(n),
  activity: fleetActivity(),
  relay: { state: "connected" } as AppState["relay"],
  setup: {
    clis: [
      { cli: "claude", label: "Claude Code", status: "ready" },
      { cli: "codex", label: "Codex", status: "needs-update" },
    ],
    health: [{ level: "warn", text: "Codex needs an update", fixId: "init:codex" }],
  },
});

const by = (n: number, name = "main"): Partial<Session> => ({
  startedBy: sid(n) as Session["id"],
  startedByName: name as never,
});
const helperOf = (n: number, name = "main"): Partial<Session> => ({
  helper: true,
  deliveryTier: "acp",
  spawned: true,
  ...by(n, name),
});
const longTeam = (): Partial<AppState> => ({
  ...team(5),
  sessions: [
    fakeSession(1, {
      name: "refactor-the-authentication-module-for-windows-users",
      status: "busy",
      statusText: "reading C:\\Users\\Alexandra.Whitfield\\Documents\\GitHub\\payments-service",
      model: "claude-opus-4-1-20250805 · high reasoning",
      cwd: WINPROJ,
    }),
    fakeSession(2, {
      name: "write-integration-tests-for-the-payment-webhooks",
      cli: "codex",
      status: "idle",
      model: "gpt-5.1-codex-max · xhigh",
      cwd: WINPROJ,
      ...helperOf(1, "refactor-the-authentication-module-for-windows-users"),
      spawnDepth: 1,
    }),
    fakeSession(3, {
      name: "opencode-docs",
      cli: "opencode",
      model: "kimi-k2-thinking-turbo",
      cwd: WINPROJ,
    }),
  ],
});

const relay = {
  state: "connected",
  device: { deviceId: "desk", name: "desk", fingerprint: "ab:cd" },
  peers: [],
} as never;
const device = (name: string, self: boolean, over: Record<string, unknown> = {}) => ({
  addedAt: "2026-12-01T10:00:00.000Z",
  deviceId: name,
  name,
  fingerprint: "ab:cd",
  self,
  online: true,
  sessions: 2,
  ...over,
});
const linked: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "pro" },
  relay,
  devices: {
    devices: [
      device("desk", true),
      device("alexandras-surface-laptop-studio-2-work", false),
      device("old-tower", false, { online: false }),
    ],
  } as never,
};
const alone: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 9 },
  relay,
  devices: { devices: [device("desk", true)] } as never,
};
const free: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "free" },
  relay: { ...(relay as object), state: "unpaired" } as never,
  devices: { devices: [device("Dev-PC", true, { addedAt: undefined })] } as never,
};
const webOn: Partial<AppState> = {
  ...linked,
  devices: {
    devices: [device("Office laptop", true), device("Home PC", false, { via: "web" })],
    approvers: [{ approverId: "p1", name: "Passkey", addedAt: "2026-12-02T10:00:00.000Z" }],
  } as never,
};
const asking = (over: Partial<LinkRequest> = {}): LinkRequest =>
  fakeRequest("r1", { name: "Dev-PC", platform: "windows", ...over });
const withRequests = (list: LinkRequest[]): Partial<AppState> => ({ ...linked, requests: list });
const held: Partial<AppState> = {
  ...team(5),
  account: { signedIn: true, checked: true, plan: "pro" },
  relay,
  devices: {
    devices: [
      device("Office laptop", true),
      device("Dev-PC", false, {
        via: "web",
        held: true,
        addedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      }),
    ],
  } as never,
};
const view = (status: Omit<LinkStatus, "linkId">, sawNumber = false): LinkView => ({
  status: { linkId: "l1", ...status },
  sawNumber,
});
const linkPeer = { deviceId: "01KB0000000000000000000002" as never, name: "Office laptop" };
/** The new computer's link, as the daemon would report it: one view, then it waits. */
const linkAs = (v: LinkView): Partial<AppActions> => ({
  startLink: async (onView) => {
    onView(v);
  },
});
const conflicted: Partial<AppState> = {
  ...linked,
  devices: {
    devices: [device("desk", true), device("laptop", false)],
    conflict: {
      kind: "not_prefix",
      detail: "x",
      relay: { head: `1a2b3c4d5e6f7a8b${"0".repeat(48)}`, length: 3 },
    },
  } as never,
};
const WEB_SETUP = "https://approve.conveno.dev/setup?ticket=3f9a1c52d7";

const checkup: Partial<AppActions> = {
  getCheckup: async () => ({
    groups: [
      { title: "Conveno", lines: [{ level: "ok" as const, text: "Conveno is running" }] },
      {
        title: "Codex",
        note: "0.5.0",
        lines: [
          {
            level: "warn" as const,
            text: `Codex's settings file has an error: ${"C:\\Users\\Alexandra.Whitfield\\.codex\\config.toml"} line 12`,
            fixId: "init:codex",
          },
        ],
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
        title: "OpenCode",
        lines: [
          {
            level: "error" as const,
            text: "Not found. Install it with: npm install -g @opencode/cli",
          },
        ],
      },
    ],
  }),
};

const helperTeam = (): Partial<AppState> => ({
  ...team(5),
  setup: {
    clis: [
      { cli: "claude", label: "Claude Code", status: "ready" },
      { cli: "codex", label: "Codex", status: "ready" },
      { cli: "opencode", label: "OpenCode", status: "not-installed" },
      { cli: "grok", label: "Grok Build", status: "blocked", note: "needs a newer version" },
    ] as never,
    health: [],
  },
});

/* ---------- needs you ---------- */

const SINCE = "2026-11-27T14:05:00.000Z";
const permission = {
  id: "n1",
  kind: "permission" as const,
  text: `pnpm test --filter payments --reporter verbose in ${WINPROJ}, then print every failing case with its stack trace`,
  tool: "Bash",
  options: [
    { id: "deny", label: "No, tell it to stop", effect: "deny" as const },
    { id: "once", label: "Yes, just this once", effect: "allow_once" as const },
    {
      id: "always",
      label: "Yes, and don't ask again for this command",
      effect: "allow_always" as const,
    },
  ],
  allowText: false,
  answerable: "here" as const,
  expiresAt: "2999-11-27T14:07:00.000Z",
  since: SINCE,
};
const question = {
  id: "n2",
  kind: "question" as const,
  text: "Which database should the new login page use for sessions? The old one is Postgres but the staging copy is slow and has been failing its backups for a week.",
  options: [
    { id: "pg", label: "Postgres (the old one)", effect: "other" as const },
    { id: "redis", label: "Redis, with a one hour expiry", effect: "other" as const },
  ],
  allowText: true,
  answerable: "here" as const,
  since: SINCE,
};
const inWindow = {
  id: "n3",
  kind: "permission" as const,
  text: "Edit src/auth/session.ts",
  tool: "Edit",
  allowText: false,
  answerable: "in-window" as const,
  since: SINCE,
};
const needsOf = (...needs: Session["needsYou"] & object): Partial<AppState> => ({
  ...team(2),
  sessions: [
    fakeSession(1, { name: "main", status: "busy", model: "sonnet · high" }),
    fakeSession(2, {
      cli: "codex",
      name: "api-fix",
      status: "waiting_on_question",
      ...helperOf(1),
      needsYou: needs,
    }),
  ],
});
const needsRows = (): Partial<AppState> => ({
  ...team(2),
  sessions: [
    fakeSession(1, { name: "main", status: "busy", model: "sonnet · high" }),
    fakeSession(2, {
      cli: "codex",
      name: "api-fix",
      status: "waiting_on_question",
      ...helperOf(1),
      needsYou: [permission, question, inWindow],
    }),
    fakeSession(3, {
      cli: "opencode",
      name: "login-page",
      status: "waiting_on_question",
      ...helperOf(1),
      needsYou: [question],
    }),
    fakeSession(4, {
      name: "docs-writer",
      ...helperOf(1),
      wakeStopped: { reason: "quick_wakes", since: SINCE },
    }),
    fakeSession(5, {
      cli: "grok",
      name: "job-9",
      ...helperOf(1),
      wakeStopped: { reason: "hourly", since: SINCE },
    }),
  ],
});

const LONG_ANSWER = {
  text: [
    "I looked at the login flow and found two problems.",
    "",
    "1. The session cookie is set without an expiry, so it lasts until the browser closes. Staging keeps its sessions in Postgres and the copy there is slow, so a user who signs in twice in a row can land on a stale session.",
    "2. The reset link works twice. The token is checked, but it is only deleted after the new password is saved, so a second click inside that window goes through.",
    "",
    "I fixed both in src/auth/session.ts and src/auth/reset.ts, and added three tests in api/auth. All 41 tests in api/ pass.",
    "",
    "One thing I did not change: the old sessions table still has no index on user_id. It is fine at today's size, but it will get slow past about 100,000 rows.",
    "",
    "Next I would move sessions to Redis with a one hour expiry, as the question box asked, and drop the sessions table once nothing reads it.",
  ].join("\n"),
  outcome: "completed" as const,
  at: "2026-11-27T14:12:00.000Z",
};

const waitingRemote = (): Partial<AppState> => ({
  ...team(2),
  sessions: [
    fakeSession(1, { name: "main", status: "busy", model: "sonnet · high" }),
    fakeSession(2, {
      cli: "codex",
      name: "studio-linux:api-fix",
      status: "waiting_on_question",
      model: "gpt-5 · high",
      remote: true,
      deviceName: "studio-linux",
      waitingForYou: true,
    } as Partial<Session>),
  ],
});

/* ---------- cases ---------- */

interface Case {
  id: string;
  /** What to draw, or Home with this state. */
  node?: () => ReactNode;
  state?: Partial<AppState>;
  actions?: Partial<AppActions>;
  deps?: HomeDeps;
  keys?: (string | "WAIT")[];
  /** Strings that must show whole. */
  must?: string[];
  /** The clock of the screen, in epoch milliseconds. */
  now?: number;
  /** A change of state after the first draw. */
  after?: Partial<AppState>;
}

function Opener({ node, title, size }: { node: ReactNode; title: string; size?: "medium" }) {
  const dialog = useDialog();
  // biome-ignore lint/correctness/useExhaustiveDependencies: open once, on mount
  useEffect(() => {
    dialog.push(node, { title, size: size ?? "large", dismissable: false, label: "esc back" });
  }, []);
  return (
    <Box>
      <Text> </Text>
    </Box>
  );
}
const screen =
  (
    kind: "computers" | "account",
    state: Partial<AppState>,
    a: Partial<AppActions> = {},
    d = deps(),
  ) =>
  (): ReactNode => {
    const store = fakeStore(state, a);
    return (
      <DialogProvider>
        {kind === "computers" ? (
          <Opener
            title="Other computers"
            node={<ComputersScreen store={store} deps={d} onBack={() => undefined} />}
          />
        ) : (
          <Opener
            title="Account"
            size="medium"
            node={<AccountScreen store={store} deps={d} onBack={() => undefined} />}
          />
        )}
      </DialogProvider>
    );
  };

const DOWN = "\x1b[B";
const menu = (label: string): string[] => ["/", ...label, "\r"];

const cases: Case[] = [
  // Home
  { id: "home-empty", state: {} },
  { id: "home-14", state: team(14) },
  { id: "home-long", state: longTeam(), must: [] },
  { id: "home-update", state: { ...team(5), update: { current: "0.2.1", latest: "0.2.2" } } },
  {
    id: "home-daemon-down",
    state: {
      ...team(0),
      sessions: [],
      connection: "daemon-down",
      connectionDetail: `Couldn't start the background part: EACCES ${WINPATH}\\dist\\daemon.js`,
    },
  },
  {
    id: "home-stopped",
    state: { ...team(0), sessions: [], connection: "stopped" },
    must: ["stopped"],
  },
  { id: "home-folders", state: team(6) },
  { id: "home-helper-peek", state: team(6), keys: [DOWN, " "] },
  {
    id: "helper-answer",
    state: team(6),
    actions: { lastAnswer: async () => LONG_ANSWER },
    keys: [DOWN, "\r", "WAIT"],
  },
  {
    id: "helper-answer-scrolled",
    state: team(6),
    actions: { lastAnswer: async () => LONG_ANSWER },
    keys: [DOWN, "\r", "WAIT", DOWN, DOWN, DOWN, DOWN, DOWN, DOWN],
  },
  {
    id: "helper-answer-none",
    state: team(6),
    actions: { lastAnswer: async () => undefined },
    keys: [DOWN, "\r", "WAIT"],
  },
  { id: "window-started-peek", state: team(6), keys: [DOWN, DOWN, DOWN, DOWN, " "] },
  { id: "waiting-remote", state: waitingRemote(), keys: [DOWN] },
  { id: "waiting-remote-peek", state: waitingRemote(), keys: [DOWN, " "] },
  { id: "waiting-remote-answer", state: waitingRemote(), keys: [DOWN, "y"] },
  { id: "home-needs", state: needsRows() },
  { id: "peek-needs", state: needsRows(), keys: [DOWN, " "] },
  { id: "need-permission", state: needsOf(permission), keys: [DOWN, "y"], must: [WINPROJ] },
  { id: "need-permission-down", state: needsOf(permission), keys: [DOWN, "y", DOWN, DOWN] },
  { id: "need-question", state: needsOf(question), keys: [DOWN, "y"] },
  {
    id: "need-question-text",
    state: needsOf(question),
    keys: [DOWN, "y", DOWN, DOWN, ..."use postgres"],
  },
  { id: "need-window", state: needsOf(inWindow), keys: [DOWN, "y"] },
  {
    id: "need-error",
    state: needsOf(permission),
    actions: {
      answerNeed: async () => {
        throw new Error("It was already answered or timed out.");
      },
    },
    keys: [DOWN, "y", "\r", "WAIT"],
  },
  { id: "need-menu", state: needsOf(permission), keys: [DOWN, "/", ..."answer"] },
  {
    id: "helpers-access",
    state: helperTeam(),
    keys: [...menu("helper settings"), "\r", DOWN, DOWN, DOWN],
  },
  { id: "peek-long", state: longTeam(), keys: [" "], must: [WINPROJ] },
  { id: "menu", state: team(14), keys: ["/"] },
  { id: "menu-empty", state: {}, keys: ["/"] },
  { id: "menu-helper", state: helperTeam(), keys: [DOWN, "/"] },
  {
    id: "menu-update",
    state: { ...team(5), update: { current: "0.2.1", latest: "0.2.2" } },
    keys: ["/"],
  },
  { id: "menu-filter", state: team(14), keys: ["/", ..."re"] },
  { id: "keys", state: team(14), keys: ["?"] },
  { id: "activity", state: team(14), keys: ["a"] },
  { id: "message", state: longTeam(), keys: ["m", ..."run the tests"] },
  { id: "rename", state: team(14), keys: [DOWN, "r"] },
  { id: "remove", state: longTeam(), keys: ["x"] },
  { id: "stop", state: helperTeam(), keys: [DOWN, "s"] },
  { id: "stop-window", state: helperTeam(), keys: [DOWN, DOWN, DOWN, DOWN, "s"] },
  {
    id: "send-error",
    state: longTeam(),
    actions: {
      send: async () => {
        throw new Error(`Couldn't write to ${WINPATH}\\state\\inbox.db: EPERM`);
      },
    },
    keys: ["m", ..."hi", "\r", "WAIT"],
    must: [`${WINPATH}\\state\\inbox.db`],
  },
  { id: "start", state: helperTeam(), keys: ["n"] },
  { id: "start-task", state: helperTeam(), keys: ["n", "\r", ..."check the tests in api/"] },
  {
    id: "start-where",
    state: helperTeam(),
    actions: { canOpenWindow: () => true, workFolder: () => WINPROJ },
    keys: ["n", "\r", ..."check the tests", "\r"],
    must: [WINPROJ],
  },
  {
    id: "start-error",
    state: helperTeam(),
    actions: {
      workFolder: () => WINPROJ,
      spawn: async () => {
        throw new Error(`Codex didn't start: spawn ${WINPATH}\\codex.cmd ENOENT`);
      },
    },
    keys: ["n", "\r", ..."check the tests", "\r", "\r", "WAIT"],
    must: [`${WINPATH}\\codex.cmd`],
  },
  {
    id: "start-effort",
    state: helperTeam(),
    keys: ["n", "\r", ..."check the tests", "\r", DOWN, DOWN, DOWN, "\r"],
  },
  {
    id: "start-folder",
    state: helperTeam(),
    actions: { workFolder: () => WINPROJ },
    keys: ["n", "\r", ..."check the tests", "\r", DOWN, DOWN, DOWN, DOWN, "\r"],
    must: [WINPROJ],
  },
  {
    id: "start-folder-error",
    state: helperTeam(),
    actions: {
      resolveFolder: async () => {
        throw new Error(`There is no folder called ${WINPROJ}\\nope.`);
      },
    },
    keys: [
      "n",
      "\r",
      ..."check the tests",
      "\r",
      DOWN,
      DOWN,
      DOWN,
      DOWN,
      "\r",
      ..."nope",
      "\r",
      "WAIT",
    ],
  },
  {
    id: "service-running",
    state: { ...team(5), service: { version: "0.2.1", startedAt: "2026-11-27T09:12:00.000Z" } },
    now: Date.parse("2026-11-29T15:30:00.000Z"),
    keys: menu("background service"),
  },
  {
    id: "service-confirm",
    state: { ...team(5), service: { version: "0.2.1" } },
    keys: [...menu("background service"), "s"],
  },
  {
    id: "service-stopped",
    state: { ...team(5), connection: "stopped", service: { heldStopped: true } },
    keys: menu("background service"),
  },
  {
    id: "service-failed",
    state: { ...team(5), service: { version: "0.2.1" } },
    deps: deps({
      stopService: async () => {
        throw new Error(`Conveno wouldn't stop. Close your AI tools and try again. ${WINPATH}`);
      },
    }),
    keys: [...menu("background service"), "s", "y", "WAIT"],
    must: [WINPATH],
  },
  {
    id: "check",
    state: helperTeam(),
    actions: checkup,
    keys: ["c"],
    must: ["npm install -g @opencode/cli", "C:\\Users\\Alexandra.Whitfield\\.codex\\config.toml"],
  },
  {
    id: "fix-failed",
    state: team(5),
    actions: {
      applyFix: async () => {
        throw new Error(
          "Codex's settings file is locked: C:\\Users\\Alexandra.Whitfield\\.codex\\config.toml",
        );
      },
    },
    keys: ["f", "WAIT"],
    must: ["C:\\Users\\Alexandra.Whitfield\\.codex\\config.toml"],
  },
  {
    id: "fix-done",
    state: team(5),
    actions: { applyFix: async () => undefined },
    keys: ["f", "WAIT"],
  },
  { id: "downloads", state: helperTeam(), keys: [...menu("helper settings"), DOWN, DOWN, "\r"] },
  { id: "models", state: helperTeam(), keys: [...menu("helper settings"), DOWN, "\r"] },
  { id: "workers", state: helperTeam(), keys: [...menu("helper settings"), "\r"] },
  { id: "helper-settings", state: helperTeam(), keys: menu("helper settings") },
  { id: "limits-turns", state: helperTeam(), keys: [...menu("limits"), "WAIT"] },
  { id: "limits-hops", state: helperTeam(), keys: [...menu("limits"), "WAIT", "\r"] },
  {
    id: "limits-saved",
    state: helperTeam(),
    keys: [...menu("limits"), "WAIT", "\r", DOWN, DOWN, DOWN, "\r"],
  },
  {
    id: "helpers-wait-until",
    state: helperTeam(),
    keys: [...menu("helper settings"), "\r", "\r", DOWN, DOWN, DOWN, DOWN, DOWN],
    must: ["Waits until you answer"],
  },
  { id: "uninstall", state: team(5), keys: menu("uninstall") },
  { id: "uninstall-done", state: team(5), keys: [...menu("uninstall"), "y", "WAIT"] },
  {
    id: "update-dialog",
    state: { ...team(5), update: { current: "0.2.1", latest: "0.2.2" } },
    keys: ["u"],
  },
  {
    id: "update-failed",
    state: { ...team(5), update: { current: "0.2.1", latest: "0.2.2" } },
    actions: {
      checkUpdate: async () => ({ current: "0.2.1", latest: "0.2.2" }) as never,
      installUpdate: async () => ({
        kind: "failed",
        reason: `npm couldn't write to ${WINPATH} (EPERM)`,
        command: "npm install -g conveno@latest",
      }),
    },
    keys: ["u", "WAIT", "\r", "WAIT"],
    must: ["npm install -g conveno@latest", WINPATH],
  },
  {
    id: "update-manual",
    state: { ...team(5), update: { current: "0.2.1", latest: "0.2.2" } },
    actions: {
      checkUpdate: async () => ({ current: "0.2.1", latest: "0.2.2" }) as never,
      installUpdate: async () => ({ kind: "manual", command: "pnpm add -g conveno@latest" }),
    },
    keys: ["u", "WAIT"],
    must: ["pnpm add -g conveno@latest"],
  },
  // Account (through home, as the menu opens it)
  {
    id: "account-out",
    state: { ...team(5), account: { signedIn: false, checked: true } },
    keys: menu("account"),
  },
  {
    id: "signin-code",
    state: { ...team(5), account: { signedIn: false, checked: true } },
    deps: codeDeps,
    keys: [...menu("account"), "\r", "WAIT"],
    must: [CODE, "https://app.conveno.dev/device"],
  },
  {
    id: "signin-error",
    state: { ...team(5), account: { signedIn: false, checked: true } },
    deps: failDeps,
    keys: [...menu("account"), "\r", "WAIT"],
    must: ["https://api.conveno.dev", "ECONNREFUSED"],
  },
  {
    id: "account-expired",
    node: screen("account", { account: { signedIn: false, checked: true, expired: true } }),
  },
  {
    id: "account-unknown",
    node: screen("account", { account: { signedIn: true, checked: false } }),
  },
  { id: "account-free", node: screen("account", free) },
  { id: "signout", node: screen("account", linked), keys: ["\x1b[C", "\r"] },
  { id: "account-trial", node: screen("account", alone) },
  { id: "account-pro", node: screen("account", linked) },
  // Other computers
  {
    id: "computers-out",
    node: screen("computers", { account: { signedIn: false, checked: true } }),
  },
  { id: "computers-free", node: screen("computers", free) },
  { id: "computers-alone", node: screen("computers", alone) },
  { id: "computers-linked", node: screen("computers", linked) },
  {
    id: "computers-signin-code",
    node: screen("computers", { account: { signedIn: false, checked: true } }, {}, codeDeps),
    keys: ["\r", "WAIT"],
    must: [CODE, "https://app.conveno.dev/device"],
  },
  { id: "add-hint", node: screen("computers", linked), keys: ["a"] },
  {
    id: "link-wait",
    node: screen("computers", free, linkAs(view({ state: "waiting", online: 2 }))),
    keys: ["l"],
  },
  {
    id: "link-wait-web",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "waiting", online: 2, web: true, webCode: "123 456" })),
    ),
    keys: ["l"],
  },
  {
    id: "link-none-online",
    node: screen("computers", free, linkAs(view({ state: "waiting", online: 0 }))),
    keys: ["l"],
  },
  {
    id: "link-none-online-web",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "waiting", online: 0, web: true, webCode: "123 456" })),
    ),
    keys: ["l"],
  },
  {
    id: "link-compare",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "confirm", sas: "4821 0937", peer: linkPeer }, true)),
    ),
    keys: ["l"],
    must: ["4821 0937"],
  },
  {
    id: "link-waiting-peer",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "waiting_peer", sas: "4821 0937", peer: linkPeer }, true)),
    ),
    keys: ["l"],
  },
  {
    id: "link-done",
    node: screen("computers", free, linkAs(view({ state: "done", peer: linkPeer }, true))),
    keys: ["l"],
  },
  {
    id: "link-done-web",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "done", via: "web", peer: linkPeer }, true)),
    ),
    keys: ["l"],
  },
  {
    id: "link-declined",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "failed", reason: "declined", peer: linkPeer })),
    ),
    keys: ["l"],
  },
  {
    id: "link-mismatch",
    node: screen(
      "computers",
      free,
      linkAs(view({ state: "failed", reason: "mismatch", peer: linkPeer }, true)),
    ),
    keys: ["l"],
  },
  {
    id: "link-checked",
    node: screen("computers", free, linkAs(view({ state: "failed", reason: "failed" }, true))),
    keys: ["l"],
  },
  {
    id: "link-limit",
    node: screen("computers", free, linkAs(view({ state: "failed", reason: "device_limit" }))),
    keys: ["l"],
  },
  { id: "computers-requests", node: screen("computers", withRequests([asking()])) },
  { id: "computers-web-on", node: screen("computers", webOn) },
  { id: "web-ask", node: screen("computers", linked), keys: ["w"] },
  {
    id: "web-waiting",
    node: screen("computers", linked, {
      webApproval: async () => ({ state: "waiting", url: WEB_SETUP, approvers: [] }),
    }),
    keys: ["w", "y", "WAIT"],
    must: [WEB_SETUP],
  },
  {
    id: "web-confirm",
    node: screen("computers", linked, {
      webApproval: async (action) =>
        action === "start"
          ? { state: "waiting", url: WEB_SETUP, approvers: [] }
          : { state: "confirm", approvers: [] },
    }),
    keys: ["w", "y", "WAIT"],
  },
  { id: "web-turn-off", node: screen("computers", webOn), keys: ["w"] },
  { id: "remove-ask", node: screen("computers", linked), keys: [DOWN, "x"] },
  // The dialogs a linked computer gets over whatever is open
  { id: "request-new", state: withRequests([asking()]) },
  { id: "request-new-system-less", state: withRequests([asking({ platform: undefined })]) },
  {
    id: "request-limit",
    state: withRequests([asking({ reason: "device_limit" })]),
  },
  { id: "request-checking", state: withRequests([asking({ state: "checking" })]) },
  {
    id: "request-number",
    state: withRequests([asking({ state: "confirm", sas: "4821 0937" })]),
    must: ["4821 0937"],
  },
  {
    id: "request-waiting-peer",
    state: withRequests([asking({ state: "waiting_peer", sas: "4821 0937" })]),
  },
  { id: "request-linked", state: withRequests([asking({ state: "done" })]) },
  {
    id: "request-stopped",
    state: withRequests([asking({ state: "failed", reason: "cancelled" })]),
  },
  { id: "request-taken", state: withRequests([asking({ state: "taken" })]) },
  {
    id: "request-refused-warning",
    state: withRequests([asking()]),
    actions: {
      answerRequest: async () => asking({ state: "failed", reason: "declined", warning: true }),
    },
    keys: [...Array(8).fill("WAIT"), "\r", "WAIT"],
    must: ["sign out everywhere"],
  },
  { id: "request-over-screen", state: { ...withRequests([asking()]), ...team(5) } },
  { id: "web-notice", state: held },
  { id: "rename-computer", node: screen("computers", linked), keys: ["r"] },
  { id: "conflict", node: screen("computers", conflicted) },
  { id: "conflict-fix", node: screen("computers", conflicted), keys: ["f"] },
  { id: "conflict-choices", node: screen("computers", conflicted), keys: ["f", "\r"] },
  {
    id: "conflict-startover",
    node: screen("computers", conflicted),
    keys: ["f", "\r", DOWN, "\r"],
  },
];

/* ---------- run ---------- */

interface Result {
  id: string;
  size: string;
  issues: FrameIssue[];
}
const results: Result[] = [];

async function draw(
  id: string,
  node: ReactNode,
  keys: (string | "WAIT")[],
  columns: number,
  rows: number,
  must: string[],
  after?: () => void,
) {
  const r = renderAt(node, columns, rows);
  await turns();
  if (after) {
    after();
    await turns();
  }
  for (const key of keys) {
    if (key === "WAIT") await new Promise((res) => setTimeout(res, 120));
    else r.stdin.write(key);
    await turns();
  }
  await turns();
  const frame = stripVTControlCharacters(r.lastFrame() ?? "");
  r.unmount();
  const issues = checkFrame(frame, { columns, rows, must, wraps: true }).filter(
    (i) =>
      i.kind !== "ellipsis" ||
      !ALLOW.some((a) => {
        const row = i.detail.replace(/^row \d+: /, "");
        return a.screens.test(id) && a.row(row, frame);
      }),
  );
  results.push({ id, size: `${columns}x${rows}`, issues });
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${id}-${columns}x${rows}.txt`), `${frame}\n`);
  }
}

for (const [columns, rows] of SIZES) {
  for (const scene of scenes()) {
    const id = `onboarding-${scene.id}`;
    if (only && !id.startsWith(only)) continue;
    const ticker = createManualTicker(scene.at ?? 0);
    await draw(
      id,
      <Kit ascii={ascii} ticker={ticker}>
        <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
      </Kit>,
      [],
      columns,
      rows,
      [],
    );
  }
  for (const c of cases) {
    if (only && !c.id.startsWith(only)) continue;
    const store = fakeStore(
      c.state ?? {},
      c.actions,
      c.now === undefined ? undefined : () => c.now as number,
    );
    const node = c.node ? (
      c.node()
    ) : (
      <DialogProvider>
        <Home
          store={store}
          deps={c.deps ?? deps()}
          onSetup={() => undefined}
          onQuit={() => undefined}
        />
      </DialogProvider>
    );
    const after = c.after;
    await draw(
      c.id,
      <Kit ascii={ascii}>{node}</Kit>,
      c.keys ?? [],
      columns,
      rows,
      c.must ?? [],
      after ? () => store.set(after) : undefined,
    );
  }
}

let bad = 0;
let badAtDefault = 0;
for (const r of results) {
  if (r.issues.length === 0) continue;
  bad++;
  if (DEFAULT_SIZES.has(r.size)) badAtDefault++;
  process.stdout.write(`${r.id} @ ${r.size}\n`);
  for (const i of r.issues) process.stdout.write(`  ${i.kind}: ${i.detail}\n`);
}
process.stdout.write(`\n${results.length} frames, ${bad} with issues\n`);
if (strict && badAtDefault > 0) {
  process.stdout.write(`${badAtDefault} frames with issues at the default sizes\n`);
  process.exitCode = 1;
}
