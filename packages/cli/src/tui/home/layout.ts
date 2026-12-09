/**
 * Where everything on the home screen goes, and the order of the session rows. Pure numbers and
 * lists: Home draws what this says.
 *
 *   header            1 row
 *   Sessions          a titled box with the session table, one row a session (rows go here first)
 *   Activity          a titled box with the rows left, at most 10 with its border; hidden when
 *                     fewer than 3 lines would show (the status line and `a` stand in for it)
 *   status line       1 row: the message box, a toast, the problem line or a hint (a toast
 *                     that does not fit in one row takes up to 3, from the Sessions box)
 *   key bar           1 row
 *
 * At xwide the detail panel is docked on the right, beside both boxes.
 */
import type { Session } from "@conveno/protocol";
import { type Breakpoint, detailDocked, detailWidth, flattenTree } from "../kit/index.js";
import { needsYou, wasDenied } from "./util.js";

/** Lines inside the Activity box below which it is hidden. */
export const ACTIVITY_MIN_LINES = 3;
/** Rows of the Activity box at most, border included. */
export const ACTIVITY_MAX_ROWS = 10;

export interface HomeLayout {
  breakpoint: Breakpoint;
  boxed: boolean;
  /** The detail panel is docked on the right. */
  docked: boolean;
  /** Width of the column with the two boxes. */
  mainW: number;
  /** Width of the docked detail panel; 0 when not docked. */
  detailW: number;
  sessionsH: number;
  /** 0 when the Activity box is hidden. */
  activityH: number;
}

/** The fewest rows home fits in: header, the Sessions box at its smallest, status line, key bar. */
export function minHomeRows(breakpoint: Breakpoint): number {
  const boxed = breakpoint !== "narrow" && breakpoint !== "tiny";
  return boxed ? 3 + (2 + 1) + 3 : 3 + (1 + 1) + 2;
}

/**
 * Split the window. `contentW` is the width inside the side margins, `tableRows` the rows the
 * session table wants (heads, group headings and sessions). Sessions get their rows first, then
 * Activity the rest up to its cap, or nothing when fewer than its least lines are left; what is
 * left stays in Sessions.
 */
export function layoutHome(
  contentW: number,
  rows: number,
  breakpoint: Breakpoint,
  tableRows: number,
  /** Rows of the status line: more than 1 while a long toast shows. */
  statusRows = 1,
): HomeLayout {
  const boxed = breakpoint !== "narrow" && breakpoint !== "tiny";
  const docked = detailDocked(breakpoint);
  const detailW = docked ? detailWidth(contentW) : 0;
  const mainW = detailW > 0 ? contentW - detailW - 1 : contentW;
  const frame = boxed ? 2 : 1;
  const actMin = frame + ACTIVITY_MIN_LINES;
  // Header and key bar take one row each, the status line its rows.
  const room = Math.max(0, rows - 2 - statusRows);
  const base = Math.min(room, Math.max(frame + 1, tableRows + frame));
  const activityH = room - base >= actMin ? Math.min(ACTIVITY_MAX_ROWS, room - base) : 0;
  return {
    breakpoint,
    boxed,
    docked,
    mainW,
    detailW,
    sessionsH: room - activityH,
    activityH,
  };
}

/* ---------- the session rows ---------- */

export type SessionRow =
  | { kind: "head"; key: string; text: string }
  | {
      kind: "session";
      key: string;
      session: Session;
      lasts: boolean[];
    };

/** The computer a session runs on. */
function computerOf(s: Session): string {
  return s.remote ? (s.deviceName ?? "another computer") : "this computer";
}

/** The folder a session works in: its repository's root, else its own folder. */
export const folderOf = (s: Session): string => s.repo?.root ?? s.cwd;

const asks = (s: Session): boolean => needsYou(s) || wasDenied(s);

/** Where a session sorts in its folder: waiting for you, then working, then idle, then closed. */
const rank = (s: Session): number =>
  asks(s) ? 0 : s.status === "offline" ? 3 : s.status === "busy" ? 1 : 2;

const byState = (a: Session, b: Session): number =>
  rank(a) - rank(b) || a.startedAt.localeCompare(b.startedAt) || a.name.localeCompare(b.name);

/**
 * The session a helper is indented under: the session that started it. A session in a window that
 * another session started is not a helper and is not indented (D-073).
 */
export const parentOf = (s: Session): string | undefined => (s.helper ? s.startedBy : undefined);

/**
 * The table's rows: this computer first, then each other computer under its own heading. In a
 * computer the sessions group by folder (a repository's root, else the folder itself); a folder
 * with something waiting for you comes first, then the folders in name order. In a folder the
 * sessions that need you (or were denied) come first, then the working ones, the idle ones and the
 * closed ones, oldest first within each. A helper sits directly under the session that started it.
 * Computer headings show when there is more than one computer or the one is another's; folder
 * headings when a computer has more than one folder.
 */
export function sessionRows(sessions: readonly Session[]): SessionRow[] {
  const computers = new Map<string, Map<string, Session[]>>();
  const sorted = [...sessions].sort(
    (a, b) => Number(Boolean(a.remote)) - Number(Boolean(b.remote)) || byState(a, b),
  );
  for (const s of sorted) {
    const folders = computers.get(computerOf(s)) ?? new Map<string, Session[]>();
    const folder = folderOf(s);
    folders.set(folder, [...(folders.get(folder) ?? []), s]);
    computers.set(computerOf(s), folders);
  }
  const computerHeads = computers.size > 1 || sorted[0]?.remote === true;
  const out: SessionRow[] = [];
  for (const [computer, folders] of computers) {
    if (computerHeads) out.push({ kind: "head", key: `head:${computer}`, text: computer });
    const waiting = (list: Session[] | undefined): number => Number(!(list ?? []).some(asks));
    const names = [...folders.keys()].sort(
      (a, b) => waiting(folders.get(a)) - waiting(folders.get(b)) || a.localeCompare(b),
    );
    for (const folder of names) {
      if (names.length > 1) {
        out.push({ kind: "head", key: `head:${computer}:${folder}`, text: folder });
      }
      const list = folders.get(folder) ?? [];
      for (const t of flattenTree(list, (s) => s.id, parentOf)) {
        out.push({ kind: "session", key: t.item.id, session: t.item, lasts: t.lasts });
      }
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
