/**
 * The window size and the breakpoint it falls in. Full-screen pages use the whole window: there is
 * no maximum width. Pick the layout from the breakpoint, then lay out to the exact columns.
 */

import { useStdout } from "ink";
import { useEffect, useState } from "react";

export const TOO_NARROW = "Make the window a bit wider";
export const TOO_SHORT = "Make the window a bit taller";

/** Columns and rows of the terminal, updated on resize. Rows is undefined without a TTY. */
export function useTerminalSize(): { columns: number; rows: number | undefined } {
  const { stdout } = useStdout();
  const tty = stdout as unknown as { columns?: number; rows?: number };
  const read = () => ({ columns: tty.columns || 80, rows: tty.rows || undefined });
  const [size, setSize] = useState(read);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` only closes over `stdout`
  useEffect(() => {
    const on = () => setSize(read());
    stdout.on("resize", on);
    return () => {
      stdout.off("resize", on);
    };
  }, [stdout]);
  return size;
}

/**
 * - `tiny` (under 40): too small, ask for a wider window.
 * - `narrow` (40-59): no boxes, one column, optional columns dropped.
 * - `medium` (60-99): titled boxes, one column.
 * - `wide` (100-139): every table column; the detail panel opens as an overlay.
 * - `xwide` (140 and up): the detail panel is docked on the right.
 */
export type Breakpoint = "tiny" | "narrow" | "medium" | "wide" | "xwide";

const ORDER: readonly Breakpoint[] = ["tiny", "narrow", "medium", "wide", "xwide"];

/** Lowest column count of each breakpoint. */
export const BREAKPOINTS: Readonly<Record<Breakpoint, number>> = {
  tiny: 0,
  narrow: 40,
  medium: 60,
  wide: 100,
  xwide: 140,
};

export function breakpointOf(columns: number): Breakpoint {
  if (columns >= BREAKPOINTS.xwide) return "xwide";
  if (columns >= BREAKPOINTS.wide) return "wide";
  if (columns >= BREAKPOINTS.medium) return "medium";
  if (columns >= BREAKPOINTS.narrow) return "narrow";
  return "tiny";
}

/** True when `bp` is `min` or wider: `atLeast(bp, "wide")`. */
export const atLeast = (bp: Breakpoint, min: Breakpoint): boolean =>
  ORDER.indexOf(bp) >= ORDER.indexOf(min);

export interface Viewport {
  columns: number;
  /** Rows of the window; 24 when there is no TTY to ask. */
  rows: number;
  breakpoint: Breakpoint;
}

/** Live columns, rows and breakpoint of the terminal. Re-renders on resize. */
export function useViewport(): Viewport {
  const { columns, rows } = useTerminalSize();
  return { columns, rows: rows ?? 24, breakpoint: breakpointOf(columns) };
}

/**
 * Split `total` rows between parts, top to bottom. Each part gets its `min` (or exactly `fixed`);
 * what is left goes to the parts with `grow`, by weight. When even the minimums do not fit, parts
 * are shrunk from the last one up, so the sum never exceeds `total` and nothing overlaps.
 */
export function budgetRows(
  total: number,
  parts: readonly { fixed?: number; min?: number; grow?: number; max?: number }[],
): number[] {
  const out = parts.map((p) => Math.max(0, p.fixed ?? p.min ?? 0));
  let left = Math.max(0, total) - out.reduce((a, b) => a + b, 0);
  for (let i = out.length - 1; left < 0 && i >= 0; i--) {
    const take = Math.min(out[i] as number, -left);
    out[i] = (out[i] as number) - take;
    left += take;
  }
  // Hand out the rest by weight, one round at a time, so `max` caps are respected.
  for (let round = 0; left > 0 && round < 8; round++) {
    const open = parts
      .map((p, i) => ({ i, w: p.fixed === undefined ? (p.grow ?? 0) : 0, max: p.max }))
      .filter((p) => p.w > 0 && (p.max === undefined || (out[p.i] as number) < p.max));
    const weight = open.reduce((a, p) => a + p.w, 0);
    if (weight === 0) break;
    let given = 0;
    open.forEach((p, n) => {
      const share = n === open.length - 1 ? left - given : Math.floor((left * p.w) / weight);
      const room = p.max === undefined ? share : Math.min(share, p.max - (out[p.i] as number));
      out[p.i] = (out[p.i] as number) + room;
      given += room;
    });
    left -= given;
  }
  return out;
}
