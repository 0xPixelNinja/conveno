/**
 * Where everything on the home screen goes, and the order of the session rows. Pure numbers and
 * lists: Home draws what this says.
 *
 *   header            1 row
 *   Sessions          a titled box with the session table: one row a session first, then a quiet
 *                     second line (the latest message) for as many as fit, in `secondLineOrder`
 *   Activity          a titled box with the rows left, at most 10 with its border; hidden when
 *                     fewer than 3 lines would show (the status line and `a` stand in for it)
 *   status line       1 row: the message box, a toast, the problem line or a hint
 *   key bar           1 row
 *
 * At xwide the detail panel is docked on the right, beside both boxes.
 */
import type { Session } from "@conveno/protocol";
import {
  type Breakpoint,
  type DetailMode,
  detailModeFor,
  detailWidth,
  flattenTree,
} from "../kit/index.js";
import { needsYou, wasDenied } from "./util.js";

/** Lines inside the Activity box below which it is hidden. */
export const ACTIVITY_MIN_LINES = 3;
/** Rows of the Activity box at most, border included. */
export const ACTIVITY_MAX_ROWS = 10;

export interface HomeLayout {
  breakpoint: Breakpoint;
  boxed: boolean;
  detail: DetailMode;
  /** Width of the column with the two boxes. */
  mainW: number;
  /** Width of the docked detail panel; 0 when not docked. */
  detailW: number;
  sessionsH: number;
  /** 0 when the Activity box is hidden. */
  activityH: number;
  /** How many sessions get their second line. */
  lines2: number;
}

/** The fewest rows home fits in: header, the Sessions box at its smallest, status line, key bar. */
export function minHomeRows(breakpoint: Breakpoint): number {
  const boxed = breakpoint !== "narrow" && breakpoint !== "tiny";
  return boxed ? 3 + (2 + 1) + 3 : 3 + (1 + 1) + 2;
}

/**
 * Split the window. `contentW` is the width inside the side margins, `tableRows` the rows the
 * session table wants at one row a session (heads, group headings and sessions), `seconds` how
 * many sessions have a second line to show. Sessions get their rows first, then Activity its
 * smallest box, then the second lines, then Activity the rest up to its cap; what is left stays
 * in Sessions. Unboxed (narrow) rows stay one line.
 */
export function layoutHome(
  contentW: number,
  rows: number,
  breakpoint: Breakpoint,
  tableRows: number,
  seconds = 0,
): HomeLayout {
  const boxed = breakpoint !== "narrow" && breakpoint !== "tiny";
  const detail = detailModeFor(breakpoint);
  const detailW = detail === "docked" ? detailWidth(contentW, "docked") : 0;
  const mainW = detailW > 0 ? contentW - detailW - 1 : contentW;
  const frame = boxed ? 2 : 1;
  const actMin = frame + ACTIVITY_MIN_LINES;
  const wanted = boxed ? Math.max(0, seconds) : 0;
  // Header, status line and key bar take one row each.
  const room = Math.max(0, rows - 3);
  const base = Math.min(room, Math.max(frame + 1, tableRows + frame));
  let activityH = 0;
  let lines2: number;
  if (room - base >= actMin) {
    lines2 = Math.min(wanted, room - base - actMin);
    activityH = Math.min(ACTIVITY_MAX_ROWS, room - base - lines2);
  } else {
    lines2 = Math.min(wanted, room - base);
  }
  return {
    breakpoint,
    boxed,
    detail,
    mainW,
    detailW,
    sessionsH: room - activityH,
    activityH,
    lines2,
  };
}

/**
 * Which sessions get a second line when not all of them can: the selected one, then the ones
 * that wait for you or were denied, then the leads, then the rest in table order. `has` says
 * whether a session has anything to show.
 */
export function secondLineOrder(
  rows: readonly SessionRow[],
  selectedId: string | undefined,
  has: (s: Session) => boolean,
  count: number,
): Set<string> {
  const list = rows.flatMap((r) => (r.kind === "session" && has(r.session) ? [r.session] : []));
  const rank = (s: Session): number =>
    s.id === selectedId ? 0 : needsYou(s) || wasDenied(s) ? 1 : s.isOrchestrator ? 2 : 3;
  const order = list.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i);
  return new Set(order.slice(0, Math.max(0, count)).map((o) => o.s.id));
}

/* ---------- the session rows ---------- */

export type SessionRow =
  | { kind: "head"; key: string; text: string }
  | {
      kind: "session";
      key: string;
      session: Session;
      lasts: boolean[];
      /** Workers hang under it, so its tree line goes on below the row. */
      kids: boolean;
    };

/** The group a session belongs to: this computer, or the computer it runs on. */
export function groupOf(s: Session): string {
  return s.remote ? (s.deviceName ?? "another computer") : "this computer";
}

const byNeed = (a: Session, b: Session): number =>
  Number(b.isOrchestrator) - Number(a.isOrchestrator) ||
  Number(needsYou(b) || wasDenied(b)) - Number(needsYou(a) || wasDenied(a)) ||
  a.startedAt.localeCompare(b.startedAt) ||
  a.name.localeCompare(b.name);

/**
 * The table's rows: this computer first, then each other computer under its own heading. In a
 * group the lead comes first, then the sessions that need you, then the rest, oldest first; each
 * worker sits under the session that started it (`spawnedBy`). Headings show only when there is
 * more than one group, or the one group is another computer's.
 */
export function sessionRows(sessions: readonly Session[]): SessionRow[] {
  const groups = new Map<string, Session[]>();
  const sorted = [...sessions].sort(
    (a, b) => Number(Boolean(a.remote)) - Number(Boolean(b.remote)) || byNeed(a, b),
  );
  for (const s of sorted) {
    const g = groupOf(s);
    groups.set(g, [...(groups.get(g) ?? []), s]);
  }
  const heads = groups.size > 1 || sorted[0]?.remote === true;
  const out: SessionRow[] = [];
  for (const [name, list] of groups) {
    if (heads) out.push({ kind: "head", key: `head:${name}`, text: name });
    const tree = flattenTree(
      list,
      (s) => s.id,
      (s) => s.spawnedBy,
    );
    tree.forEach((t, i) => {
      const kids = (tree[i + 1]?.depth ?? 0) > t.depth;
      out.push({ kind: "session", key: t.item.id, session: t.item, lasts: t.lasts, kids });
    });
  }
  return out;
}

/** "now", "9m", "3h", "2d": how long ago `iso` was. */
export function age(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.max(0, Math.floor((now - t) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}
