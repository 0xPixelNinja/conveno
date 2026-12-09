/**
 * A one-row-per-item table. Columns have a minimum and an ideal width and a priority: when the
 * width is short, the column with the highest `drop` number goes first, then the rest share what
 * is left (ideal widths first, `eager` columns before the rest, then `grow` columns take the
 * remainder). Cells are cut with `…` by
 * terminal cells, so wide characters line up. The selected row gets a `›` marker and the
 * highlight. Heading rows (`heading(row)` returns text) span the whole width, for groups like
 * `this computer`. A click selects a row, a click on the selected row or a double-click opens it,
 * and the wheel moves the selection.
 */

import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { plain, ScrollList } from "../ui.js";
import type { Tone } from "./header-bar.js";
import { cellWidth, cutCells, padCells } from "./text.js";
import { strong, tint, useKit } from "./util.js";

export interface Cell {
  text: string;
  tone?: Tone;
  bold?: boolean;
  /**
   * Quiet words after `text`, longest first. The whole column shows the same step of them: the
   * longest one that fits every row, else the last (an empty last step shows nothing).
   */
  tail?: string[];
}

export interface Column<T> {
  id: string;
  /** Uppercase quiet head. Omit for a column with no head. */
  head?: string;
  min: number;
  ideal: number;
  /** Takes the width left over once every column has its ideal width. */
  grow?: boolean;
  /**
   * Gets its ideal width before the other columns get theirs: for a short column whose cut hides
   * what matters (a model's effort, say), while a long one has room to spare.
   */
  eager?: boolean;
  /** Higher drops out first when the width is short. 0 (the default) never drops. */
  drop?: number;
  align?: "left" | "right";
  cell(row: T): string | Cell;
}

export interface PlacedColumn<T> {
  col: Column<T>;
  width: number;
}

/** Cells between columns. */
const COL_GAP = 2;
/** Cells of the `› ` marker in front of every row. */
const MARKER_W = 2;

/** Which columns show at `width`, and how wide each one is. The widths plus gaps fit exactly. */
export function placeColumns<T>(
  columns: readonly Column<T>[],
  width: number,
  gap = COL_GAP,
): PlacedColumn<T>[] {
  let cols = [...columns];
  const need = (cs: Column<T>[]): number =>
    cs.reduce((a, c) => a + c.min, 0) + gap * Math.max(0, cs.length - 1);
  while (cols.length > 1 && need(cols) > width) {
    let worst = -1;
    cols.forEach((c, i) => {
      const d = c.drop ?? 0;
      if (d > 0 && (worst < 0 || d >= ((cols[worst] as Column<T>).drop ?? 0))) worst = i;
    });
    if (worst < 0) break;
    cols = cols.filter((_, i) => i !== worst);
  }
  const widths = cols.map((c) => c.min);
  let left = width - need(cols);
  if (left < 0) {
    // Even the columns that never drop do not fit: shrink from the right.
    for (let i = widths.length - 1; i >= 0 && left < 0; i--) {
      const take = Math.min((widths[i] as number) - 1, -left);
      widths[i] = (widths[i] as number) - take;
      left += take;
    }
  }
  // Ideal widths, in order of importance (eager first, then lowest drop, then left to right).
  const order = cols
    .map((c, i) => ({ i, e: c.eager ? 0 : 1, d: c.drop ?? 0 }))
    .sort((a, b) => a.e - b.e || a.d - b.d || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    const c = cols[i] as Column<T>;
    const add = Math.min(left, Math.max(0, c.ideal - (widths[i] as number)));
    widths[i] = (widths[i] as number) + add;
    left -= add;
  }
  const growers = cols.map((c, i) => (c.grow ? i : -1)).filter((i) => i >= 0);
  growers.forEach((i, n) => {
    const share = n === growers.length - 1 ? left : Math.floor(left / (growers.length - n));
    widths[i] = (widths[i] as number) + share;
    left -= share;
  });
  return cols.map((col, i) => ({ col, width: widths[i] as number }));
}

/**
 * The tree prefix of a nested row. `lasts[i]` says whether the row's ancestor at depth i+1 (the
 * row itself for the last entry) is the last of its siblings. Depth 0 (an empty array) has no
 * prefix. `compact` uses two cells per level for narrow windows.
 *
 *   treePrefix([false])        "├─ "      treePrefix([false, true])   "│  └─ "
 */
export function treePrefix(
  lasts: readonly boolean[],
  opts: { ascii?: boolean; compact?: boolean } = {},
): string {
  const g = opts.ascii
    ? { pipe: "|", tee: "+", end: "`", dash: "-" }
    : { pipe: "│", tee: "├", end: "└", dash: "─" };
  return lasts
    .map((last, i) => {
      const final = i === lasts.length - 1;
      if (opts.compact) return final ? `${last ? g.end : g.tee} ` : last ? "  " : `${g.pipe} `;
      return final ? `${last ? g.end : g.tee}${g.dash} ` : last ? "   " : `${g.pipe}  `;
    })
    .join("");
}

export interface TreeRow<T> {
  item: T;
  depth: number;
  /** Pass to `treePrefix`. */
  lasts: boolean[];
}

/**
 * Put items in tree order: each item followed by its children, siblings in the order given.
 * Items whose parent is missing are roots, and so are items caught in a parent cycle.
 */
export function flattenTree<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  parentOf: (item: T) => string | undefined,
): TreeRow<T>[] {
  const ids = new Set(items.map(idOf));
  const kids = new Map<string | undefined, T[]>();
  for (const it of items) {
    const p = parentOf(it);
    const key = p !== undefined && ids.has(p) ? p : undefined;
    const list = kids.get(key) ?? [];
    list.push(it);
    kids.set(key, list);
  }
  const out: TreeRow<T>[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | undefined, lasts: boolean[]): void => {
    const list = kids.get(parent) ?? [];
    list.forEach((it, i) => {
      const id = idOf(it);
      if (seen.has(id)) return;
      seen.add(id);
      const here = parent === undefined ? [] : [...lasts, i === list.length - 1];
      out.push({ item: it, depth: here.length, lasts: here });
      walk(id, here);
    });
  };
  walk(undefined, []);
  // Items in a parent cycle (their own parent, or a and b each other's) are reached by no walk
  // from a root: show them as roots, in the order given, with whatever hangs under them.
  for (const it of items) {
    const id = idOf(it);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ item: it, depth: 0, lasts: [] });
    walk(id, []);
  }
  return out;
}

export interface TableProps<T> {
  columns: readonly Column<T>[];
  rows: readonly T[];
  width: number;
  /** Rows the table may use, head included. Without it every row shows. */
  height?: number;
  selected?: number;
  keyOf(row: T, index: number): string;
  /** Text for a row that is a group heading, spanning the table. */
  heading?(row: T): string | undefined;
  /** Show the column heads. Default true. */
  heads?: boolean;
  /** Keep a `› ` marker column. Default true. */
  marker?: boolean;
  onSelect?(index: number): void;
  onActivate?(index: number): void;
  isActive?: boolean;
}

export function Table<T>({
  columns,
  rows,
  width,
  height,
  selected = -1,
  keyOf,
  heading,
  heads = true,
  marker = true,
  onSelect,
  onActivate,
  isActive,
}: TableProps<T>) {
  const k = useKit();
  const mw = marker ? MARKER_W : 0;
  const placed = placeColumns(columns, Math.max(1, width - mw));
  const showHeads = heads && placed.some((p) => p.col.head);
  const bodyH = Math.max(1, (height ?? rows.length + 1) - (showHeads ? 1 : 0));
  const pointer = k.ascii ? ">" : "›";

  const line = (cells: ReactNode[]): ReactNode => (
    <>
      {cells.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional.
        <Text key={i}>
          {i > 0 ? " ".repeat(COL_GAP) : ""}
          {c}
        </Text>
      ))}
    </>
  );

  const tailSteps = placed.map(({ col, width: w }) => {
    const cells = rows.flatMap((r) => {
      const raw = heading?.(r) === undefined ? col.cell(r) : "";
      return typeof raw === "string" || !raw.tail?.length ? [] : [raw];
    });
    const steps = Math.max(0, ...cells.map((c) => c.tail?.length ?? 0));
    for (let step = 0; step < steps - 1; step++) {
      const fits = cells.every((c) => {
        const t = plain(c.tail?.[Math.min(step, (c.tail?.length ?? 1) - 1)] ?? "", k.ascii);
        return cellWidth(t) <= w - cellWidth(plain(c.text, k.ascii)) - 2;
      });
      if (fits) return step;
    }
    return Math.max(0, steps - 1);
  });

  const renderRow = (row: T, isSel: boolean): ReactNode => {
    const head = heading?.(row);
    const bg = isSel && k.c.select ? { backgroundColor: k.c.select } : {};
    if (head !== undefined) {
      return (
        <Box width={width} flexShrink={0}>
          <Text wrap="truncate" {...strong(k)} {...k.ink}>
            {padCells(plain(head, k.ascii), width, { ascii: k.ascii })}
          </Text>
        </Box>
      );
    }
    return (
      <Box width={width} flexShrink={0} {...bg}>
        <Text wrap="truncate">
          {marker ? <Text {...tint(k.c.entry)}>{isSel ? `${pointer} ` : "  "}</Text> : null}
          {line(
            placed.map(({ col, width: w }, ci) => {
              const raw = col.cell(row);
              const c = typeof raw === "string" ? { text: raw } : raw;
              const align = col.align ?? "left";
              const body = plain(c.text, k.ascii);
              const room = w - cellWidth(body) - 2;
              const tailAt = c.tail?.[Math.min(tailSteps[ci] ?? 0, (c.tail?.length ?? 1) - 1)];
              const wanted = tailAt === undefined ? "" : plain(tailAt, k.ascii);
              const tail = cellWidth(wanted) <= room ? wanted : "";
              return (
                <Text key={col.id}>
                  <Text
                    {...(c.tone ? tint(k.c[c.tone]) : k.ink)}
                    {...(c.bold || (isSel && !c.tone) ? strong(k) : {})}
                  >
                    {tail
                      ? cutCells(body, w, k.ascii)
                      : padCells(body, w, { ascii: k.ascii, align })}
                  </Text>
                  {tail ? (
                    <Text {...k.quiet}>
                      {padCells(`  ${tail}`, Math.max(0, w - cellWidth(body)), { ascii: k.ascii })}
                    </Text>
                  ) : null}
                </Text>
              );
            }),
          )}
        </Text>
      </Box>
    );
  };

  return (
    <Box flexDirection="column" width={width} overflow="hidden" {...(height ? { height } : {})}>
      {showHeads ? (
        <Text wrap="truncate" {...k.quiet}>
          {" ".repeat(mw)}
          {placed
            .map(({ col, width: w }) =>
              padCells((col.head ?? "").toUpperCase(), w, {
                ascii: k.ascii,
                align: col.align ?? "left",
              }),
            )
            .join(" ".repeat(COL_GAP))}
        </Text>
      ) : null}
      <ScrollList
        items={[...rows]}
        selected={selected}
        height={bodyH}
        keyOf={keyOf}
        skip={(i) => heading?.(rows[i] as T) !== undefined}
        renderItem={(row, isSel) => renderRow(row, isSel)}
        {...(onSelect ? { onSelect } : {})}
        {...(onActivate ? { onActivate } : {})}
        {...(isActive !== undefined ? { isActive } : {})}
      />
    </Box>
  );
}
