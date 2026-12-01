/**
 * A bus: one vertical trunk with wires that join it from the side. The switchboard draws the lead
 * on one end of the trunk and every other session on a branch. Cells are `width` wide and `height`
 * tall; `dot` puts the entry-blue point on one cell, and `busPath` lists the cells a message takes
 * from one end to the other.
 */

import { Box, Text } from "ink";
import { tint, useKit } from "./util.js";

export interface BusGeometry {
  width: number;
  height: number;
  /** Column of the trunk. Wires left of it run to the lead, wires right of it to the branches. */
  trunkX: number;
  /** First and last row of the trunk. */
  top: number;
  bottom: number;
  /** The trunk also continues above `top`: the lead sits right over it. */
  topIn?: boolean;
  /** Row where the lead's wire comes in from the left edge. */
  leftAt?: number;
  /** Rows where a branch leaves to the right edge. */
  branches: number[];
}

export interface BusProps extends BusGeometry {
  /** The cell `[row, column]` that holds the point. */
  dot?: readonly [number, number] | null;
}

const UNICODE: Record<string, string> = {
  "1111": "┼",
  "1101": "├",
  "1110": "┤",
  "0101": "╭",
  "1001": "╰",
  "0110": "╮",
  "1010": "╯",
  "1100": "│",
  "0011": "─",
  "0111": "┬",
  "1011": "┴",
};

/** The grid of glyphs, `height` rows of `width` cells. Exported for tests. */
export function busCells(b: BusGeometry, ascii: boolean): string[][] {
  const straight = ascii ? "-" : "─";
  const upright = ascii ? "|" : "│";
  const rows: string[][] = [];
  for (let y = 0; y < b.height; y++) {
    const row: string[] = [];
    for (let x = 0; x < b.width; x++) {
      let g = " ";
      if (x === b.trunkX && y >= b.top && y <= b.bottom) {
        const up = y > b.top || (b.topIn === true && y === b.top);
        const down = y < b.bottom;
        const left = y === b.leftAt;
        const right = b.branches.includes(y);
        const key = `${up ? 1 : 0}${down ? 1 : 0}${left ? 1 : 0}${right ? 1 : 0}`;
        if (ascii) g = left || right ? (up || down ? "+" : "-") : up || down ? "|" : " ";
        else g = UNICODE[key] ?? upright;
      } else if (x < b.trunkX && y === b.leftAt) g = straight;
      else if (x > b.trunkX && b.branches.includes(y)) g = straight;
      row.push(g);
    }
    rows.push(row);
  }
  return rows;
}

/** The end of the bus a message starts or ends at: the lead, or branch `n` (0-based). */
export type BusNode = "lead" | number;

type Cell = [number, number];

/**
 * The cells a point crosses going from one node to another, in order. Between two branches it goes
 * through the lead's junction, as the wires do. Empty when a node is not on the bus.
 */
export function busPath(b: BusGeometry, from: BusNode, to: BusNode): Cell[] {
  if (from === to) return [];
  const attach = (n: BusNode): Cell[] | undefined => {
    if (n === "lead") {
      if (b.leftAt === undefined) return b.topIn ? [[b.top, b.trunkX]] : undefined;
      return Array.from({ length: b.trunkX + 1 }, (_, x): Cell => [b.leftAt as number, x]);
    }
    const y = b.branches[n];
    if (y === undefined) return undefined;
    return Array.from({ length: b.width - b.trunkX }, (_, i): Cell => [y, b.width - 1 - i]);
  };
  const a = attach(from);
  const z = attach(to)?.reverse();
  if (!a || !z || a.length === 0 || z.length === 0) return [];
  const junction = b.leftAt ?? b.top;
  const walk = (y1: number, y2: number): Cell[] => {
    const out: Cell[] = [];
    const step = y2 >= y1 ? 1 : -1;
    for (let y = y1; y !== y2 + step; y += step) out.push([y, b.trunkX]);
    return out;
  };
  const ya = (a[a.length - 1] as Cell)[0];
  const yz = (z[0] as Cell)[0];
  const all = [...a, ...walk(ya, junction), ...walk(junction, yz), ...z];
  return all.filter((c, i) => i === 0 || c[0] !== all[i - 1]?.[0] || c[1] !== all[i - 1]?.[1]);
}

export function Bus({ dot = null, ...geometry }: BusProps) {
  const k = useKit();
  const rows = busCells(geometry, k.ascii);
  const point = k.ascii ? "*" : "●";
  return (
    <Box flexDirection="column">
      {rows.map((row, y) => {
        const hit = dot && dot[0] === y ? dot[1] : -1;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows, position is identity
          <Text key={y} wrap="truncate">
            {hit < 0 ? (
              <Text {...k.quiet}>{row.join("")}</Text>
            ) : (
              <>
                <Text {...k.quiet}>{row.slice(0, hit).join("")}</Text>
                <Text {...tint(k.c.entry)}>{point}</Text>
                <Text {...k.quiet}>{row.slice(hit + 1).join("")}</Text>
              </>
            )}
          </Text>
        );
      })}
    </Box>
  );
}
