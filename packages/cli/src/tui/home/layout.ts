/** Where everything on the switchboard goes. Pure numbers: the board draws what this says. */
import type { BusGeometry } from "../kit/index.js";

/** Rows of one card: border, tool name, session name, state, border. */
export const CARD_H = 5;
/** Home never gets wider than this, whatever the window. Goes away with the redesign: new pages use the whole width. */
export const MAX_WIDTH = 120;
const GAP = 11;
const TRUNK = 5;
const GUTTER = 4;

export type Mode = "full" | "compact" | "tiny";

/** 80 columns and up: full. 60-79: compact, cards stacked. Under 60: asks for a wider window. */
export function modeFor(columns: number): Mode {
  if (columns >= 80) return "full";
  if (columns >= 60) return "compact";
  return "tiny";
}

export interface BoardInput {
  columns: number;
  /** Rows the board may use. */
  rows: number;
  /** Open sessions other than the lead. */
  others: number;
  hasLead: boolean;
  /** Index of the first other session shown. */
  start: number;
}

export interface BoardLayout {
  mode: "full" | "compact";
  hasLead: boolean;
  cardW: number;
  /** Width of the wire area between the lead and the others. */
  gutter: number;
  start: number;
  shown: number;
  above: number;
  below: number;
  /** A "+3 more" line sits under the cards. */
  indicator: boolean;
  /** Top row of the lead card (full mode: centred on the cards). */
  leadY: number;
  bus?: BusGeometry;
  height: number;
}

/** How many cards fit in `rows`, and whether a "+N more" line is needed. */
export function capacityFor(
  mode: "full" | "compact",
  rows: number,
  hasLead: boolean,
  total: number,
): { shown: number; indicator: boolean } {
  // Compact stacks the lead above the others, with one row of wire between.
  const avail = mode === "compact" && hasLead ? rows - CARD_H - 1 : rows;
  if (total * CARD_H <= avail) return { shown: total, indicator: false };
  return { shown: Math.max(1, Math.floor((avail - 1) / CARD_H)), indicator: true };
}

/** Keep the selected card on screen, moving the window as little as possible. */
export function windowStart(
  selected: number | undefined,
  start: number,
  shown: number,
  total: number,
): number {
  let s = Math.min(start, Math.max(0, total - shown));
  if (selected !== undefined) {
    if (selected < s) s = selected;
    else if (selected >= s + shown) s = selected - shown + 1;
  }
  return Math.max(0, Math.min(s, Math.max(0, total - shown)));
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

export function layoutBoard(input: BoardInput): BoardLayout {
  const { columns, rows, others, hasLead } = input;
  const mode = modeFor(columns) === "full" ? "full" : "compact";
  const usable = Math.max(0, Math.min(columns, MAX_WIDTH) - 2);
  const { shown, indicator } = capacityFor(mode, rows, hasLead, others);
  const start = windowStart(undefined, input.start, shown, others);
  const above = start;
  const below = Math.max(0, others - start - shown);
  const gutter = !hasLead ? 0 : mode === "full" ? GAP : GUTTER;
  const cardW =
    mode === "full"
      ? clamp(Math.floor((usable - (hasLead ? GAP : 0)) / 2), 24, 38)
      : Math.min(usable - gutter, 50);
  const base = { mode, hasLead, cardW, gutter, start, shown, above, below, indicator } as const;
  const more = indicator ? 1 : 0;

  if (!hasLead) {
    return { ...base, leadY: 0, height: Math.max(0, shown * CARD_H) + more };
  }
  if (mode === "full") {
    const column = shown * CARD_H;
    const leadY = shown > 0 ? Math.floor((column - CARD_H) / 2) : 0;
    const leadAt = leadY + Math.floor(CARD_H / 2);
    const branches = Array.from({ length: shown }, (_, i) => i * CARD_H + Math.floor(CARD_H / 2));
    const out: BoardLayout = { ...base, leadY, height: Math.max(CARD_H, column) + more };
    if (shown > 0) {
      out.bus = {
        width: GAP,
        height: column,
        trunkX: TRUNK,
        top: Math.min(leadAt, branches[0] as number),
        bottom: Math.max(leadAt, branches[branches.length - 1] as number),
        leftAt: leadAt,
        branches,
      };
    }
    return out;
  }
  // Compact: the lead on top, a short wire down its left side, the others below.
  const out: BoardLayout = {
    ...base,
    leadY: 0,
    height: CARD_H + (shown > 0 ? 1 + shown * CARD_H : 0) + more,
  };
  if (shown > 0) {
    const branches = Array.from(
      { length: shown },
      (_, i) => 1 + i * CARD_H + Math.floor(CARD_H / 2),
    );
    out.bus = {
      width: GUTTER,
      height: 1 + shown * CARD_H,
      trunkX: 1,
      top: 0,
      bottom: branches[branches.length - 1] as number,
      topIn: true,
      branches,
    };
  }
  return out;
}
