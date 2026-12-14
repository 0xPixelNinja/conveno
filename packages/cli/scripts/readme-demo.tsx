/**
 * The animated demo at the top of the README: brand/assets/readme-demo-{dark,light}.svg, and
 * readme-demo-narrow-{dark,light}.svg for phones. It is the real home screen, drawn by the app's own components with a
 * made-up team, driven step by step: the main session sends out work, idle sessions wake up, one asks you
 * a question, and you answer it with real key presses (down arrow, enter, typing, enter).
 *
 * Each step is one frame. Rows that look the same in several frames are written once and shown
 * at the right times with CSS, so the file stays small. It plays in a loop; with reduced motion
 * it shows one still frame: docs, in amber, waiting for your answer.
 *
 * Run from packages/cli after `pnpm build`:
 *
 *   pnpm exec tsdown -c false scripts/readme-demo.tsx -d node_modules/.readme-demo \
 *     --platform node --target node24 --no-dts --clean \
 *     && FORCE_COLOR=3 node node_modules/.readme-demo/readme-demo.js
 *
 * Add `--txt` to also print every frame as plain text.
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

const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const startedBy = (n: number, name: string): Partial<Session> => ({
  startedBy: sid(n) as Session["id"],
  startedByName: name as never,
  spawned: true,
});

/* ---------- the team ---------- */

type Look = Partial<Pick<Session, "status" | "statusText" | "unreadCount">>;
const idle: Look = { status: "idle", unreadCount: 0 };
const waking: Look = { status: "idle", unreadCount: 1 };
const working = (statusText: string): Look => ({ status: "busy", statusText, unreadCount: 0 });

const base = {
  main: { n: 1, cli: "claude", age: 18 },
  api: { n: 2, cli: "codex", age: 16 },
  login: { n: 3, cli: "opencode", age: 16 },
  styles: { n: 4, cli: "antigravity", age: 15 },
  docs: { n: 5, cli: "grok", age: 14 },
} as const;
type Name = keyof typeof base;

const team = (looks: Partial<Record<Name, Look>>): Session[] =>
  (Object.keys(base) as Name[]).map((name) => {
    const b = base[name];
    return fakeSession(b.n, {
      name,
      cli: b.cli,
      cwd: "/code/shop",
      ...(name === "main" ? {} : startedBy(1, "main")),
      ...(name === "main" || name === "docs" ? {} : { helper: true, deliveryTier: "acp" }),
      startedAt: ago(b.age),
      ...idle,
      ...looks[name],
    } as Partial<Session>);
  });

interface Frame {
  text: string;
  /** Seconds on screen. */
  hold: number;
}

/* ---------- the story ---------- */

/** Plays the story in a terminal of this size and keeps a frame at each step. */
async function play(columns: number, height: number): Promise<{ frames: Frame[]; still: number }> {
  let minute = 12;
  const log: ActivityEntry[] = [];
  const say = (...lines: string[]): ActivityEntry[] => {
    for (const text of lines) {
      log.push({ id: log.length + 1, at: NOW - (30 - minute) * 60_000, text });
      minute++;
    }
    return [...log];
  };

  const store = fakeStore({
    sessions: team({ main: working("planning") }),
    activity: say('you → Claude Code (main) "add a login page, then ship the release notes"'),
  });

  const r = renderAt(
    <Kit colour>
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
    </Kit>,
    columns,
    height,
  );

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await new Promise((res) => setImmediate(res));
  };
  const press = async (...keys: string[]): Promise<void> => {
    for (const k of keys) {
      r.stdin.write(k);
      await flush();
    }
  };
  const ENTER = "\r";

  const frames: Frame[] = [];
  let still = -1;
  const snap = async (hold: number): Promise<void> => {
    await flush();
    frames.push({ text: r.lastFrame() ?? "", hold });
  };

  await snap(2.4);

  store.set({
    sessions: team({ main: working("handing out work"), api: waking, login: waking }),
    activity: say(
      'Claude Code (main) → Codex (api) "fix the failing auth tests"',
      'Claude Code (main) → OpenCode (login) "build the login form"',
    ),
  });
  await snap(1.6);

  store.set({
    sessions: team({
      main: working("handing out work"),
      api: working("fixing auth tests"),
      login: working("building the form"),
      styles: waking,
    }),
    activity: say(
      "Codex (api) woke up",
      "OpenCode (login) woke up",
      'Claude Code (main) → Antigravity (styles) "match the new colours"',
    ),
  });
  await snap(1.6);

  const busy = {
    main: working("reviewing"),
    api: working("fixing auth tests"),
    login: working("building the form"),
    styles: working("updating the theme"),
  };
  store.set({
    sessions: team({ ...busy, docs: waking }),
    activity: say(
      "Antigravity (styles) woke up",
      'Claude Code (main) → Grok Build (docs) "write the release notes"',
    ),
  });
  await snap(1.6);

  store.set({
    sessions: team({ ...busy, docs: working("writing notes") }),
    activity: say("Grok Build (docs) woke up"),
  });
  await snap(1.4);

  store.set({
    sessions: team({
      ...busy,
      docs: { status: "waiting_on_question", statusText: "waiting for you: publish now?" },
    }),
  });
  await snap(2.2);

  // Docs went to the top when it asked, so it is already selected. You answer it.
  await snap(0.8);
  still = frames.length - 1;
  await press(ENTER);
  await snap(0.7);
  for (const chunk of ["yes", ", pub", "lish it"]) {
    await press(...chunk);
    await snap(0.28);
  }
  frames[frames.length - 1] = { ...(frames[frames.length - 1] as Frame), hold: 1 };
  await press(ENTER);
  store.set({
    sessions: team({ ...busy, docs: working("publishing") }),
    activity: say('you → Grok Build (docs) "yes, publish it"'),
  });
  await snap(2);

  store.set({
    sessions: team({ ...busy, api: idle, docs: working("publishing") }),
    activity: say('Codex (api) → Claude Code (main) "all auth tests pass"'),
  });
  await snap(3.2);
  r.unmount();
  return { frames, still };
}

/* ---------- frames to one SVG ---------- */

/** All frames as one SVG body and its CSS. */
function animate(frames: Frame[], still: number) {
  for (const f of frames) assertColour(f.text);
  const grids = frames.map((f) => parse(f.text));
  const rows = Math.max(...grids.map((g) => g.length));
  const cols = Math.max(...grids.flatMap((g) => g.map((row) => row.length)));
  const total = frames.reduce((s, f) => s + f.hold, 0);
  const starts: number[] = [];
  frames.reduce((t, f) => {
    starts.push(t);
    return t + f.hold;
  }, 0);

  // Each distinct row (its look and its line on screen) once, with the frames it shows in.
  const shown = new Map<string, Set<number>>();
  grids.forEach((grid, i) => {
    grid.forEach((row, y) => {
      const svg = rowSvg(row, y);
      if (!svg) return;
      const set = shown.get(svg) ?? new Set<number>();
      set.add(i);
      shown.set(svg, set);
    });
  });

  const pct = (s: number): string => String(Math.round((s / total) * 100000) / 1000);
  /** A step function: 1 while one of the frames is on screen, else 0. */
  function keyframes(set: Set<number>): string {
    const stops: string[] = [];
    let on = false;
    for (let i = 0; i < frames.length; i++) {
      const want = set.has(i);
      if (want !== on || i === 0)
        stops.push(`${pct(starts[i] as number)}%{opacity:${want ? 1 : 0}}`);
      on = want;
    }
    return stops.join("");
  }

  const patterns = new Map<string, string>();
  const groups: string[] = [];
  for (const [svg, set] of shown) {
    if (set.size === frames.length) {
      groups.push(svg);
      continue;
    }
    const kf = keyframes(set);
    let cls = patterns.get(kf);
    if (!cls) {
      cls = `k${patterns.size}`;
      patterns.set(kf, cls);
    }
    // Without motion the still frame shows; with it the keyframes decide.
    const off = set.has(still) ? "" : " o";
    groups.push(`<g class="f ${cls}${off}">${svg}</g>`);
  }

  const style = [
    ".o{opacity:0}",
    `.f{animation:${total}s step-end infinite}`,
    ...[...patterns].map(([kf, cls]) => `.${cls}{animation-name:${cls}}@keyframes ${cls}{${kf}}`),
    "@media (prefers-reduced-motion:reduce){.f{animation:none}}",
  ].join("");
  return { cols, rows, total, body: groups.join("\n"), style };
}

const ALT =
  "A recording of the Conveno home screen. Claude Code session main started four sessions: Codex api, OpenCode login, Antigravity styles and Grok Build docs. Main sends each one a message, and each idle session wakes up and starts working. Grok Build docs turns amber and asks: publish now? You select it, type yes, publish it, and press enter. Docs gets back to work, and Codex api reports that all auth tests pass.";

// Wide for a desktop page, narrow for a phone: the app itself in a narrow terminal.
const SIZES = { "": [88, 18], "-narrow": [56, 18] } as const;
const out = join(process.cwd(), "../../brand/assets");
for (const [suffix, [columns, height]] of Object.entries(SIZES)) {
  const { frames, still } = await play(columns, height);
  const a = animate(frames, still);
  for (const page of ["dark", "light"] as const) {
    const file = `readme-demo${suffix}-${page}.svg`;
    writeFileSync(
      join(out, file),
      document({ page, cols: a.cols, rows: a.rows, alt: ALT, body: a.body, style: a.style }),
    );
  }
  if (process.argv.includes("--txt")) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips colour codes.
    for (const f of frames) console.log(`--- ${f.hold}s\n${f.text.replace(/\x1b\[[0-9;]*m/g, "")}`);
  }
  console.log(
    `Wrote readme-demo${suffix}-dark.svg and -light.svg: ${frames.length} frames, ${Math.round(a.total * 10) / 10}s.`,
  );
}
