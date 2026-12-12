/**
 * Checks a drawn frame (colour codes stripped) for the ways text goes wrong in a small window:
 * a row wider than the window, more rows than the window, a box border broken by text running
 * through it, text cut with an ellipsis, strings that must show whole but don't, a sentence that
 * wraps onto a row of one or two short words, and a path or URL broken in the middle of a name. Used by the
 * tests and by `scripts/fit-audit.tsx`. Not exported from the kit.
 */

import stringWidth from "string-width";

export interface FrameIssue {
  kind: "overflow" | "rows" | "border" | "ellipsis" | "missing" | "orphan" | "split";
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

const BORDERS = new Set(["│", "╭", "╮", "╰", "╯", "├", "┤"]);

/** The stretches of a row between box borders, by the cells they start and end at. */
function stretches(row: string[]): Map<string, string> {
  const out = new Map<string, string>();
  let start = 0;
  for (let i = 0; i <= row.length; i++) {
    const ch = row[i];
    if (ch === undefined || BORDERS.has(ch)) {
      if (i > start) out.set(`${start}:${i}`, row.slice(start, i).join(""));
      start = i + 1;
    }
  }
  return out;
}

const lead = (s: string): number => s.length - s.trimStart().length;
const trail = (s: string): number => s.length - s.trimEnd().length;

/**
 * Rows where wrapped text reads badly: a sentence whose last one or two short words sit alone on
 * the next row ("orphan"), and a long path or URL broken between two letters rather than after a
 * separator ("split"). A row counts as wrapped when the next row's first word would not have fit
 * in the space left at its end.
 */
export function wrapIssues(lines: string[]): FrameIssue[] {
  const issues: FrameIssue[] = [];
  const grid = lines.map(cells);
  for (let r = 0; r + 1 < grid.length; r++) {
    const above = stretches(grid[r] ?? []);
    const below = stretches(grid[r + 2] ?? []);
    for (const [at, t2] of stretches(grid[r + 1] ?? [])) {
      const t1 = above.get(at);
      if (t1 === undefined) continue;
      const c1 = t1.trim();
      const c2 = t2.trim();
      if (!c1 || !c2 || /─/.test(c1 + c2) || lead(t1) !== lead(t2)) continue;
      const w2 = c2.split(/\s+/);
      if (trail(t1) > (w2[0]?.length ?? 0) + 3) continue;
      const last = c1.split(/\s+/).at(-1) ?? "";
      if (last.length >= 16 && /[\\/:.]/.test(last) && trail(t1) <= 3) {
        if (/[A-Za-z0-9]$/.test(c1) && /^[A-Za-z0-9]/.test(c2)) {
          issues.push({
            kind: "split",
            detail: `row ${r + 2}: ${c1.slice(-24)} | ${c2.slice(0, 24)}`,
          });
        }
        continue;
      }
      if (/[.:?!)\]…]$/.test(c1) || /…/.test(c2) || w2.length > 2 || c2.length > 20) continue;
      if (c1.split(/\s+/).length < 3 || /^[›✓✗●○◉•·\-[(]/.test(c2) || / {2}/.test(c1.trim()))
        continue;
      const next = below.get(at) ?? "";
      if (next.trim() && lead(next) === lead(t2)) continue;
      issues.push({ kind: "orphan", detail: `row ${r + 2}: ${c1.slice(-24)} | ${c2}` });
    }
  }
  return issues;
}

export function checkFrame(
  frame: string,
  opts: { columns: number; rows: number; must?: string[]; wraps?: boolean },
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
  if (opts.wraps) issues.push(...wrapIssues(lines));
  for (const m of opts.must ?? []) {
    if (!showsWhole(frame, m)) issues.push({ kind: "missing", detail: m });
  }
  return issues;
}
