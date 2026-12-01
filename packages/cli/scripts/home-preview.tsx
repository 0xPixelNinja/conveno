/**
 * Draws the home screen once per case, as plain frames on stdout, with fake data. For screenshots.
 *
 *   pnpm --filter @conveno/cli home-preview            colour, Unicode
 *   pnpm --filter @conveno/cli home-preview -- --ascii the ASCII fallback
 *   pnpm --filter @conveno/cli home-preview -- --plain no colour
 *
 * Cases: empty, one session, three with a lead and a dot mid-wire, twelve, and narrow. Colour needs
 * a terminal that supports it: run with FORCE_COLOR=3 when piping to a recorder.
 */

import type { Session } from "@conveno/protocol";
import { render } from "ink-testing-library";
import type { ActivityEntry, AppState } from "../src/tui/contract.js";
import { fakeSession, fakeStore, sid } from "../src/tui/home/fixtures.js";
import { Home } from "../src/tui/home/Home.js";
import { Kit } from "../src/tui/kit/harness.js";
import { createManualTicker } from "../src/tui/kit/ticker.js";

const args = new Set(process.argv.slice(2));
const ascii = args.has("--ascii");
const colour = !args.has("--plain");

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

const at = (h: number, m: number): number => new Date(2026, 10, 27, h, m).getTime();
const log = (lines: [number, number, string][]): ActivityEntry[] =>
  lines.map(([h, m, text], i) => ({ id: i + 1, at: at(h, m), text }));

interface Case {
  title: string;
  state: Partial<AppState>;
  columns?: number;
  rows?: number;
  /** A message to send once drawn, and how many ticks the dot has travelled. */
  dot?: { from: number; to: number; steps: number };
}

async function show(c: Case): Promise<void> {
  const store = fakeStore(c.state);
  const ticker = createManualTicker();
  const r = render(
    <Kit ascii={ascii} colour={colour} motion ticker={ticker}>
      <Home
        store={store}
        deps={{
          signIn: async () => undefined,
          signOut: async () => undefined,
          stopService: async () => undefined,
          removeSetup: async () => undefined,
        }}
        size={{ columns: c.columns ?? 100, rows: c.rows ?? 30 }}
        onSetup={() => undefined}
        onQuit={() => undefined}
      />
    </Kit>,
  );
  await flush();
  if (c.dot) {
    store.set({ lastMessage: { id: "preview", from: sid(c.dot.from), to: sid(c.dot.to), at: 0 } });
    await flush();
    ticker.step(c.dot.steps);
    await flush();
  }
  const rule = ascii ? "-" : "─";
  process.stdout.write(
    `\n${rule.repeat(3)} ${c.title} ${rule.repeat(Math.max(0, 70 - c.title.length))}\n\n`,
  );
  process.stdout.write(`${r.lastFrame()}\n`);
  r.unmount();
}

const lead = (n: number, over: Partial<Session> = {}): Session =>
  fakeSession(n, { isOrchestrator: true, status: "busy", ...over });

const three: Session[] = [
  lead(1, { name: "boss" }),
  fakeSession(2, { cli: "codex", name: "api-fix", status: "busy" }),
  fakeSession(3, { cli: "grok", name: "docs", unreadCount: 1 }),
];

const tools = ["claude", "codex", "grok", "opencode", "cursor", "copilot", "antigravity"];
const twelve: Session[] = [
  lead(1, { name: "boss" }),
  ...Array.from({ length: 11 }, (_, i) =>
    fakeSession(i + 2, {
      cli: tools[(i + 1) % tools.length] as Session["cli"],
      name: `job-${i + 2}`,
      status: i % 3 === 0 ? "busy" : "idle",
      ...(i % 4 === 3 ? { remote: true, deviceName: "work-laptop" } : {}),
    } as Partial<Session>),
  ),
];

await show({ title: "Empty", state: {}, rows: 24 });
await show({
  title: "One session, no one in charge",
  state: { sessions: [fakeSession(1, { cli: "codex", name: "api-fix" })] },
  rows: 24,
});
await show({
  title: "Three, with a lead, a message running from Codex to Grok Build",
  state: {
    sessions: three,
    activity: log([
      [12, 3, "Grok Build joined"],
      [12, 4, 'Claude Code → Codex "run the tests in api/"'],
      [12, 4, "Codex woke up"],
      [12, 5, 'Codex → Grok Build "the api tests pass, please update the docs"'],
    ]),
  },
  dot: { from: 2, to: 3, steps: 9 },
});
await show({
  title: "Three, with a problem to fix",
  state: {
    sessions: three,
    setup: {
      clis: [{ cli: "codex", label: "Codex", status: "needs-update" }],
      health: [{ level: "warn", text: "Codex needs an update", fixId: "init:codex" }],
    },
  },
  rows: 24,
});
await show({
  title: "Twelve, a short window: the list scrolls",
  state: {
    sessions: twelve,
    activity: log([
      [9, 41, "Cursor joined"],
      [9, 42, 'Claude Code → Cursor "start on the login page"'],
    ]),
  },
  rows: 24,
});
await show({
  title: "Narrow (70 columns), cards stacked",
  state: { sessions: three, activity: log([[12, 4, 'Claude Code → Codex "run the tests"']]) },
  columns: 70,
  rows: 34,
  dot: { from: 1, to: 3, steps: 4 },
});
await show({ title: "Too narrow (50 columns)", state: { sessions: three }, columns: 50, rows: 10 });
