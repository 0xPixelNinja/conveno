/**
 * Text measured in terminal cells, not code points: a CJK character or an emoji takes two cells,
 * a combining mark none. Everything that cuts or pads text for the screen goes through here.
 */

import stringWidth from "string-width";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Cells a string takes on screen. */
export const cellWidth = (text: string): number => stringWidth(text);

/** Cut to at most `width` cells, with an ellipsis (`…`, or `...` in ASCII) when anything is cut. */
export function cutCells(text: string, width: number, ascii = false): string {
  if (width <= 0) return "";
  if (stringWidth(text) <= width) return text;
  const dots = ascii ? "..." : "…";
  const room = width - dots.length;
  if (room <= 0) return dots.slice(0, width);
  let out = "";
  let used = 0;
  for (const { segment } of graphemes.segment(text)) {
    const w = stringWidth(segment);
    if (used + w > room) break;
    out += segment;
    used += w;
  }
  return out + dots;
}

/** Cut, then pad with spaces to exactly `width` cells. `align: "right"` pads on the left. */
export function padCells(
  text: string,
  width: number,
  opts: { ascii?: boolean; align?: "left" | "right" } = {},
): string {
  const t = cutCells(text, width, opts.ascii);
  const fill = " ".repeat(Math.max(0, width - stringWidth(t)));
  return opts.align === "right" ? fill + t : t + fill;
}

/**
 * Word-wrap to rows of at most `width` cells, breaking at spaces, with no space left at the start
 * of a row (Ink's own `wrap` keeps one when a word ends right at the edge). A last row of one or
 * two short words takes words from the row above, unless that row ends a clause, so a sentence
 * never ends on a lone word. A word
 * longer than the row is broken like `wrapRows` does.
 */
export const wrapWords = (text: string, width: number): string => wrapRows(text, width).join("\n");

function wordRows(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => {
    const rows: string[] = [];
    let row = "";
    for (const [, gap = "", word = ""] of line.matchAll(/( *)([^ ]+)/g)) {
      if (row && stringWidth(row + gap + word) > width) {
        rows.push(row);
        row = "";
      }
      if (!row && stringWidth(word) > width) {
        const parts = breakWord(word, width);
        rows.push(...parts.slice(0, -1));
        row = parts.at(-1) ?? "";
      } else row += (row || rows.length === 0 ? gap : "") + word;
    }
    rows.push(row);
    balanceLast(rows, width);
    return rows;
  });
}

function balanceLast(rows: string[], width: number): void {
  const n = rows.length;
  if (n < 2) return;
  const words = (r: string): string[] => r.split(" ").filter(Boolean);
  for (;;) {
    const last = rows[n - 1] ?? "";
    const prev = rows[n - 2] ?? "";
    if (words(last).length > 2 || stringWidth(last) >= Math.max(8, Math.floor(width / 2))) return;
    const cut = prev.lastIndexOf(" ");
    const rest = prev.slice(0, cut).trimEnd();
    if (cut <= 0 || / {2}/.test(prev) || /[,;:.]$/.test(prev)) return;
    if (words(rest).length < 3 && stringWidth(rest) < width / 2) return;
    const moved = `${prev.slice(cut + 1)} ${last}`;
    if (stringWidth(moved) > width) return;
    rows[n - 2] = rest;
    rows[n - 1] = moved;
  }
}

/** Where a word too long for a row may break: just after a separator in a path, URL or command. */
const BREAK_AFTER = /[\\/\-.?&=:,;]/;

/**
 * A word longer than a row, in rows: broken after a separator near the end of each row when that
 * takes no more rows than breaking it anywhere.
 */
function breakWord(word: string, width: number): string[] {
  const neat = breakAt(word, width, true);
  return neat.length <= Math.ceil(stringWidth(word) / width) ? neat : breakAt(word, width, false);
}

function breakAt(word: string, width: number, neat: boolean): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let used = 0;
  for (const { segment } of graphemes.segment(word)) {
    const sw = stringWidth(segment);
    if (cur.length > 0 && used + sw > width) {
      let at = cur.length;
      for (let i = cur.length - 1; neat && i >= Math.ceil(cur.length / 2); i--) {
        if (BREAK_AFTER.test(cur[i] ?? "")) {
          at = i + 1;
          break;
        }
      }
      out.push(cur.slice(0, at).join(""));
      cur = cur.slice(at);
      used = stringWidth(cur.join(""));
    }
    cur.push(segment);
    used += sw;
  }
  return [...out, cur.join("")];
}

/**
 * The rows `text` takes in `width` cells: word-wrapped like `wrapWords`, and a word longer than a
 * row (a URL, a path, a command) broken across rows instead of cut, after a separator such as `\`
 * or `/` when there is one. Nothing is ever left out, so the number of rows is exact for layout.
 */
export const wrapRows = (text: string, width: number): string[] =>
  wordRows(text, Math.max(1, width));

/** Offset just before the grapheme that ends at `pos` (0 at the start). Never inside a pair. */
export function prevBoundary(text: string, pos: number): number {
  let prev = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    if (index + segment.length >= pos) return index < pos ? index : prev;
    prev = index;
  }
  return Math.min(prev, pos);
}

/** Offset just after the grapheme that starts at `pos` (the text length at the end). */
export function nextBoundary(text: string, pos: number): number {
  for (const { index, segment } of graphemes.segment(text)) {
    if (index + segment.length > pos) return index + segment.length;
  }
  return text.length;
}

/** Start of the grapheme holding offset `pos`, so a cursor restored from old state lands whole. */
export function snapBoundary(text: string, pos: number): number {
  if (pos >= text.length) return text.length;
  for (const { index, segment } of graphemes.segment(text)) {
    if (index + segment.length > pos) return index;
  }
  return text.length;
}
