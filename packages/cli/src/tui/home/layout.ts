/**
 * Where everything on the home screen goes, and the order of the session rows. Pure numbers and
 * lists: Home draws what this says.
 *
 *   header            1 row
 *   Sessions          a titled box with the session table, as tall as it needs (rows go here first)
 *   Activity          a titled box, the rows left (at least 3)
 *   status line       1 row: the message box, a toast, the problem line or a hint
 *   key bar           1 row
 *
 * At xwide the detail panel is docked on the right, beside both boxes.
 */
import type { Session } from "@conveno/protocol";
import {
  type Breakpoint,
  budgetRows,
  type DetailMode,
  detailModeFor,
  detailWidth,
  flattenTree,
} from "../kit/index.js";
import { needsYou, wasDenied } from "./util.js";

/** Rows of the Activity box, border included, when there is room for nothing else. */
export const ACTIVITY_MIN = 3;

export interface HomeLayout {
  breakpoint: Breakpoint;
  boxed: boolean;
  detail: DetailMode;
  /** Width of the column with the two boxes. */
  mainW: number;
  /** Width of the docked detail panel; 0 when not docked. */
  detailW: number;
  sessionsH: number;
  activityH: number;
}

/** The fewest rows home fits in: header, each box at its smallest, status line and key bar. */
export function minHomeRows(breakpoint: Breakpoint): number {
  const boxed = breakpoint !== "narrow" && breakpoint !== "tiny";
  return boxed ? 3 + (2 + 1) + ACTIVITY_MIN : 3 + (1 + 1) + 2;
}

/**
 * Split the window. `contentW` is the width inside the side margins, `tableRows` the rows the
 * session table wants (heads, group headings and sessions).
 */
export function layoutHome(
  contentW: number,
  rows: number,
  breakpoint: Breakpoint,
  tableRows: number,
): HomeLayout {
  const boxed = breakpoint !== "narrow" && breakpoint !== "tiny";
  const detail = detailModeFor(breakpoint);
  const detailW = detail === "docked" ? detailWidth(contentW, "docked") : 0;
  const mainW = detailW > 0 ? contentW - detailW - 1 : contentW;
  const frame = boxed ? 2 : 1;
  const actMin = boxed ? ACTIVITY_MIN : 2;
  // Header, status line and key bar take one row each.
  const room = Math.max(0, rows - 3);
  const want = Math.max(frame + 1, tableRows + frame);
  const sessionsH = Math.max(Math.min(frame + 1, room), Math.min(want, room - actMin));
  const [, s = 0, a = 0] = budgetRows(rows, [
    { fixed: 1 },
    { fixed: sessionsH },
    { min: actMin, grow: 1 },
    { fixed: 1 },
    { fixed: 1 },
  ]);
  return { breakpoint, boxed, detail, mainW, detailW, sessionsH: s, activityH: a };
}

/* ---------- the session rows ---------- */

export type SessionRow =
  | { kind: "head"; key: string; text: string }
  | { kind: "session"; key: string; session: Session; lasts: boolean[] };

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
    for (const t of flattenTree(
      list,
      (s) => s.id,
      (s) => s.spawnedBy,
    )) {
      out.push({ kind: "session", key: t.item.id, session: t.item, lasts: t.lasts });
    }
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
