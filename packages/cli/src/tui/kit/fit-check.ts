/**
 * Checks a drawn frame (colour codes stripped) for the ways text goes wrong in a small window:
 * a row wider than the window, more rows than the window, a box border broken by text running
 * through it, text cut with an ellipsis, and strings that must show whole but don't. Used by the
 * tests and by `scripts/fit-audit.tsx`. Not exported from the kit.
 */

import stringWidth from "string-width";

export interface FrameIssue {
  kind: "overflow" | "rows" | "border" | "ellipsis" | "missing";
  detail: string;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One entry per cell; a wide character's second cell is "". */
function cells(line: string): string[] {
  const out: string[] = [];
  for (const { segment } of graphemes.segment(line)) {
    const w = stringWidth(segment);
    if (w === 0) continue;
    out.push(segment);
    for (let i = 1; i < w; i++) out.push("");
  }
  return out;
}

interface BoxAt {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

function boxesOf(grid: string[][]): BoxAt[] {
  const boxes: BoxAt[] = [];
  grid.forEach((row, top) => {
    row.forEach((ch, left) => {
      if (ch !== "╭") return;
      const right = row.indexOf("╮", left + 1);
      if (right < 0) return;
      let bottom = grid.length - 1;
      for (let r = top + 1; r < grid.length; r++) {
        if (grid[r]?.[left] === "╰") {
          bottom = r;
          break;
        }
      }
      boxes.push({ top, left, right, bottom });
    });
  });
  return boxes;
}

const LEFT = new Set(["│", "├", "╰"]);
const RIGHT = new Set(["│", "┤", "╯"]);

/** Text with the box borders taken out, wrapped rows joined: what a person reads. */
export function readable(frame: string): string {
  return frame
    .split("\n")
    .flatMap((l) => l.split(/[│╭╮╰╯]/))
    .map((s) => s.replace(/─{2,}/g, " ").trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * Whether `text` shows whole in the frame: joined across wrapped rows, borders taken out. Each box
 * is read on its own too, so a dialog over the page reads without the page's text beside it.
 */
export function showsWhole(frame: string, text: string): boolean {
  const squash = (s: string): string => s.replace(/\s+/g, "");
  const want = squash(text);
  if (squash(readable(frame)).includes(want)) return true;
  const grid = frame.split("\n").map(cells);
  return boxesOf(grid).some((b) => {
    const inside: string[] = [];
    for (let r = b.top + 1; r < b.bottom; r++) {
      inside.push((grid[r] ?? []).slice(b.left + 1, b.right).join(""));
    }
    return squash(readable(inside.join("\n"))).includes(want);
  });
}

export function checkFrame(
  frame: string,
  opts: { columns: number; rows: number; must?: string[] },
): FrameIssue[] {
  const issues: FrameIssue[] = [];
  const lines = frame.split("\n");
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  if (lines.length > opts.rows) {
    issues.push({ kind: "rows", detail: `${lines.length} rows in a ${opts.rows}-row window` });
  }
  const grid = lines.map(cells);
  grid.forEach((row, i) => {
    if (row.length > opts.columns) {
      issues.push({
        kind: "overflow",
        detail: `row ${i + 1} is ${row.length} wide: ${lines[i]?.trim()}`,
      });
    }
  });
  const boxes = boxesOf(grid);
  for (const b of boxes) {
    // A box drawn over this one (a dialog over the page) may cover its border.
    const covered = (r: number, c: number): boolean =>
      boxes.some(
        (o) =>
          o !== b &&
          o.top > b.top &&
          r >= o.top &&
          r <= o.bottom &&
          c >= o.left &&
          c <= o.right + 1,
      );
    for (let r = b.top + 1; r < b.bottom; r++) {
      const row = grid[r] ?? [];
      const l = row[b.left] ?? " ";
      const rt = row[b.right] ?? " ";
      if ((!LEFT.has(l) && !covered(r, b.left)) || (!RIGHT.has(rt) && !covered(r, b.right))) {
        issues.push({ kind: "border", detail: `row ${r + 1}: ${lines[r]?.trim()}` });
      }
    }
  }
  lines.forEach((l, i) => {
    if (l.includes("…") || /\w\.\.\.(\s|$)/.test(l)) {
      issues.push({ kind: "ellipsis", detail: `row ${i + 1}: ${l.trim()}` });
    }
  });
  for (const m of opts.must ?? []) {
    if (!showsWhole(frame, m)) issues.push({ kind: "missing", detail: m });
  }
  return issues;
}
