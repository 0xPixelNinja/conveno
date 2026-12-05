/**
 * Draws the home screen with a small made-up team and writes it as two SVGs for the README:
 * brand/assets/readme-home-dark.svg and readme-home-light.svg. Both show the app on a dark
 * terminal; only the window frame around it follows the page theme.
 *
 * Run from packages/cli after `pnpm build`:
 *
 *   pnpm exec tsdown -c false scripts/readme-shot.tsx -d node_modules/.readme-shot \
 *     --platform node --target node24 --no-dts --clean && node node_modules/.readme-shot/readme-shot.js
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

process.env.TZ = "UTC";
const NOW = Date.parse("2026-12-05T10:30:00.000Z");
Date.now = () => NOW;

const COLUMNS = 88;
const ROWS = 18;
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const by = (n: number): Session["id"] => sid(n) as Session["id"];

const sessions: Session[] = [
  fakeSession(1, {
    name: "boss",
    isOrchestrator: true,
    status: "busy",
    statusText: "planning the work",
    model: "opus · high",
    cwd: "/code/shop",
    startedAt: ago(42),
  }),
  fakeSession(2, {
    cli: "codex",
    name: "api",
    status: "busy",
    statusText: "fixing auth tests",
    model: "gpt-5 · high",
    spawned: true,
    spawnedBy: by(1),
    startedAt: ago(31),
  }),
  fakeSession(3, {
    cli: "opencode",
    name: "login-page",
    status: "busy",
    statusText: "building the form",
    model: "kimi-k2",
    spawned: true,
    spawnedBy: by(1),
    startedAt: ago(29),
  }),
  fakeSession(4, {
    cli: "antigravity",
    name: "styles",
    unreadCount: 1,
    model: "gemini-3",
    spawned: true,
    spawnedBy: by(1),
    startedAt: ago(12),
  }),
  fakeSession(5, {
    cli: "grok",
    name: "docs",
    status: "waiting_on_question",
    statusText: "waiting for you: publish now?",
    model: "grok-4",
    cwd: "/code/docs",
    startedAt: ago(55),
  }),
];

const lines = [
  'Claude Code (boss) → Codex (api) "fix the failing auth tests"',
  'Claude Code (boss) → OpenCode (login-page) "build the login form"',
  'Codex (api) → Claude Code (boss) "2 of 3 fixed, one to go"',
  'Claude Code (boss) → Antigravity (styles) "match the new colours"',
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

const r = renderAt(
  <Kit colour>
    <DialogProvider>
      <Home
        store={fakeStore({ sessions, activity })}
        deps={{
          signIn: async () => undefined,
          signOut: async () => undefined,
          stopService: async () => undefined,
          removeSetup: async () => undefined,
        }}
        onSetup={() => undefined}
        onQuit={() => undefined}
      />
    </DialogProvider>
  </Kit>,
  COLUMNS,
  ROWS,
);
await flush();
const frame = r.lastFrame() ?? "";
r.unmount();

/* ---------- ANSI to cells ---------- */

const INK = "#E4EAF1";
const GROUND = "#0B121C";

interface Cell {
  ch: string;
  fg: string;
  bg?: string;
  bold: boolean;
}

const hex = (r: number, g: number, b: number): string =>
  `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`.toUpperCase();

function parse(text: string): Cell[][] {
  const out: Cell[][] = [];
  for (const line of text.split("\n")) {
    const row: Cell[] = [];
    let fg = INK;
    let bg: string | undefined;
    let bold = false;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reads colour codes.
    const re = /\x1b\[([0-9;]*)m|([^\x1b])/gu;
    for (const m of line.matchAll(re)) {
      if (m[2] !== undefined) {
        row.push({ ch: m[2], fg, ...(bg ? { bg } : {}), bold });
        continue;
      }
      const p = (m[1] || "0").split(";").map(Number);
      for (let i = 0; i < p.length; i++) {
        const n = p[i];
        if (n === 0) {
          fg = INK;
          bg = undefined;
          bold = false;
        } else if (n === 1) bold = true;
        else if (n === 22) bold = false;
        else if (n === 39) fg = INK;
        else if (n === 49) bg = undefined;
        else if ((n === 38 || n === 48) && p[i + 1] === 2) {
          const c = hex(p[i + 2] ?? 0, p[i + 3] ?? 0, p[i + 4] ?? 0);
          if (n === 38) fg = c;
          else bg = c;
          i += 4;
        }
      }
    }
    out.push(row);
  }
  while (out.length > 0 && out[out.length - 1]?.length === 0) out.pop();
  return out;
}

/* ---------- cells to SVG ---------- */

const FS = 14;
const CW = 8.4;
const LH = 19;
const PAD_X = 20;
const PAD_TOP = 18;
const PAD_BOTTOM = 14;
const BOX = "─│╭╮╰╯├└┬┴┼┤┌┐┘";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n = (v: number): string => String(Math.round(v * 100) / 100);

/** One box-drawing character as path segments in its cell. Rounded corners get an arc. */
function boxPath(ch: string, x: number, y: number): string {
  const cx = x + CW / 2;
  const cy = y + LH / 2;
  const r = Math.min(CW, LH) / 2;
  const L = `M${n(x)} ${n(cy)}H${n(cx)}`;
  const R = `M${n(cx)} ${n(cy)}H${n(x + CW)}`;
  const U = `M${n(cx)} ${n(y)}V${n(cy)}`;
  const D = `M${n(cx)} ${n(cy)}V${n(y + LH)}`;
  switch (ch) {
    case "─":
      return `M${n(x)} ${n(cy)}H${n(x + CW)}`;
    case "│":
      return `M${n(cx)} ${n(y)}V${n(y + LH)}`;
    case "╭":
      return `M${n(x + CW)} ${n(cy)}H${n(cx + r)}A${n(r)} ${n(r)} 0 0 0 ${n(cx)} ${n(cy + r)}V${n(y + LH)}`;
    case "╮":
      return `M${n(x)} ${n(cy)}H${n(cx - r)}A${n(r)} ${n(r)} 0 0 1 ${n(cx)} ${n(cy + r)}V${n(y + LH)}`;
    case "╰":
      return `M${n(cx)} ${n(y)}V${n(cy - r)}A${n(r)} ${n(r)} 0 0 0 ${n(cx + r)} ${n(cy)}H${n(x + CW)}`;
    case "╯":
      return `M${n(cx)} ${n(y)}V${n(cy - r)}A${n(r)} ${n(r)} 0 0 1 ${n(cx - r)} ${n(cy)}H${n(x)}`;
    case "├":
      return `M${n(cx)} ${n(y)}V${n(y + LH)}${R}`;
    case "┤":
      return `M${n(cx)} ${n(y)}V${n(y + LH)}${L}`;
    case "└":
      return `${U}${R}`;
    case "┘":
      return `${U}${L}`;
    case "┌":
      return `${D}${R}`;
    case "┐":
      return `${D}${L}`;
    case "┬":
      return `M${n(x)} ${n(cy)}H${n(x + CW)}${D}`;
    case "┴":
      return `M${n(x)} ${n(cy)}H${n(x + CW)}${U}`;
    default:
      return `M${n(x)} ${n(cy)}H${n(x + CW)}M${n(cx)} ${n(y)}V${n(y + LH)}`;
  }
}

function terminal(cells: Cell[][]): { body: string; w: number; h: number } {
  const cols = Math.max(...cells.map((r) => r.length));
  const w = PAD_X * 2 + cols * CW;
  const h = PAD_TOP + PAD_BOTTOM + cells.length * LH;
  const parts: string[] = [];
  const paths = new Map<string, string[]>();
  cells.forEach((row, y) => {
    const top = PAD_TOP + y * LH;
    const base = top + LH / 2 + FS * 0.36;
    // Backgrounds.
    for (let x = 0; x < row.length; ) {
      const bg = row[x]?.bg;
      let e = x + 1;
      while (e < row.length && row[e]?.bg === bg) e++;
      if (bg) {
        parts.push(
          `<rect x="${n(PAD_X + x * CW)}" y="${n(top)}" width="${n((e - x) * CW)}" height="${LH}" fill="${bg}"/>`,
        );
      }
      x = e;
    }
    // Text: plain ASCII in runs, anything else one cell at a time, centred.
    for (let x = 0; x < row.length; ) {
      const c = row[x] as Cell;
      if (c.ch === " ") {
        x++;
        continue;
      }
      if (BOX.includes(c.ch)) {
        const list = paths.get(c.fg) ?? [];
        list.push(boxPath(c.ch, PAD_X + x * CW, top));
        paths.set(c.fg, list);
        x++;
        continue;
      }
      const weight = c.bold ? ' font-weight="700"' : "";
      if (c.ch.charCodeAt(0) > 126) {
        parts.push(
          `<text x="${n(PAD_X + x * CW + CW / 2)}" y="${n(base)}" fill="${c.fg}" text-anchor="middle"${weight}>${esc(c.ch)}</text>`,
        );
        x++;
        continue;
      }
      let e = x + 1;
      let s = c.ch;
      while (e < row.length) {
        const d = row[e] as Cell;
        if (d.fg !== c.fg || d.bold !== c.bold || d.ch.charCodeAt(0) > 126 || BOX.includes(d.ch))
          break;
        // Stop at a gap of two spaces, so columns start where the app put them.
        if (d.ch === " " && row[e + 1]?.ch === " ") break;
        s += d.ch;
        e++;
      }
      s = s.trimEnd();
      parts.push(
        `<text x="${n(PAD_X + x * CW)}" y="${n(base)}" fill="${c.fg}" textLength="${n(s.length * CW)}"${weight}>${esc(s)}</text>`,
      );
      x = e;
    }
  });
  for (const [colour, list] of paths) {
    parts.unshift(
      `<path d="${list.join("")}" stroke="${colour}" stroke-width="1.2" fill="none" stroke-linecap="square"/>`,
    );
  }
  return { body: parts.join(""), w, h };
}

const ALT =
  "The Conveno home screen in a terminal. Claude Code session boss is the lead and is planning the work. Under it, Codex api and OpenCode login-page are working and Antigravity styles is waking up. Grok Build docs is waiting for you, in amber, asking: publish now? An activity box below lists the messages the sessions sent each other.";

function svg(page: "light" | "dark"): string {
  const t = terminal(parse(frame));
  const m = 1;
  const W = t.w + m * 2;
  const H = t.h + m * 2;
  const border = page === "dark" ? "#2A384A" : "#C9D1DB";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(W)} ${n(H)}" width="${n(W)}" height="${n(H)}" role="img" aria-label="${esc(ALT)}">`,
    `<title>${esc(ALT)}</title>`,
    `<rect x="${m}" y="${m}" width="${n(t.w)}" height="${n(t.h)}" rx="10" fill="${GROUND}" stroke="${border}" stroke-width="1"/>`,
    `<g transform="translate(${m} ${m})" font-family="ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace" font-size="${FS}" xml:space="preserve">`,
    t.body,
    "</g></svg>",
    "",
  ].join("\n");
}

const out = join(process.cwd(), "../../brand/assets");
writeFileSync(join(out, "readme-home-dark.svg"), svg("dark"));
writeFileSync(join(out, "readme-home-light.svg"), svg("light"));
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips colour codes.
if (process.argv.includes("--txt")) console.log(frame.replace(/\x1b\[[0-9;]*m/g, ""));
console.log(`Wrote readme-home-dark.svg and readme-home-light.svg to ${out}`);
