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
 * of a row (Ink's own `wrap` keeps one when a word ends right at the edge). A word longer than the
 * row is left for Ink to break.
 */
export function wrapWords(text: string, width: number): string {
  return text
    .split("\n")
    .map((line) => {
      const rows: string[] = [];
      let row = "";
      for (const [, gap = "", word = ""] of line.matchAll(/( *)([^ ]+)/g)) {
        if (row && stringWidth(row + gap + word) > width) {
          rows.push(row);
          row = word;
        } else row += gap + word;
      }
      return [...rows, row].join("\n");
    })
    .join("\n");
}

/**
 * The rows `text` takes in `width` cells: word-wrapped like `wrapWords`, and a word longer than a
 * row (a URL, a path, a command) broken across rows instead of cut. Nothing is ever left out, so
 * the number of rows is exact for layout.
 */
export function wrapRows(text: string, width: number): string[] {
  const w = Math.max(1, width);
  return wrapWords(text, w)
    .split("\n")
    .flatMap((row) => {
      if (stringWidth(row) <= w) return [row];
      const out: string[] = [];
      let cur = "";
      for (const { segment } of graphemes.segment(row)) {
        if (cur && stringWidth(cur + segment) > w) {
          out.push(cur);
          cur = segment === " " ? "" : segment;
        } else cur += segment;
      }
      return cur ? [...out, cur] : out;
    });
}
