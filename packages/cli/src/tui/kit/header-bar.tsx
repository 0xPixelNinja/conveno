/**
 * The thin top bar of a full-screen page, one row, no border:
 *
 *   c● conveno        daemon up 3h · relay connected        14 open · 2 need you · 1 denied
 *
 * The mark stays whatever the width. When the row is short, counts go first from the end (the
 * first `keep` stay), then the middle, then the rest of the counts, then the word `conveno`.
 */

import { Text } from "ink";
import { plain } from "../ui.js";
import { cellWidth, cutCells } from "./text.js";
import { strong, tint, useKit } from "./util.js";

export type Tone = "ink" | "quiet" | "entry" | "stamp" | "ok" | "warn" | "error" | "info";

export interface HeaderCount {
  text: string;
  /** Colour role. Default quiet. Colour is never the only signal: the words say it too. */
  tone?: Tone;
}

export interface HeaderBarProps {
  width: number;
  /** Daemon and relay state, centred when there is room. */
  middle?: string;
  /** Right-hand counts, most important first. */
  counts?: (string | HeaderCount)[];
  /** Counts kept before the middle is dropped. Default 2. */
  keep?: number;
}

export interface HeaderPlan {
  word: boolean;
  middle: string;
  counts: HeaderCount[];
  /** Spaces before the middle and before the counts. */
  gapMiddle: number;
  gapCounts: number;
}

/** Decide what fits. Pure, so it can be tested without rendering. */
export function planHeader(
  width: number,
  middle: string | undefined,
  counts: HeaderCount[],
  ascii: boolean,
  keep = 2,
): HeaderPlan {
  const sep = plain(" · ", ascii);
  const countsW = (cs: HeaderCount[]): number =>
    cs.reduce((a, c, i) => a + cellWidth(c.text) + (i ? cellWidth(sep) : 0), 0);
  const MARK = 2;
  const WORD = cellWidth(" conveno");
  let word = true;
  let mid = middle ?? "";
  let cs = counts;
  const need = (): number =>
    MARK + (word ? WORD : 0) + (mid ? 3 + cellWidth(mid) : 0) + (cs.length ? 3 + countsW(cs) : 0);
  while (need() > width && cs.length > keep) cs = cs.slice(0, -1);
  if (need() > width) mid = "";
  while (need() > width && cs.length > 0) cs = cs.slice(0, -1);
  if (need() > width) word = false;
  if (cs.length === 0 && mid === "" && middle && need() + 3 < width) {
    mid = cutCells(middle, width - need() - 3, ascii);
  }
  const left = MARK + (word ? WORD : 0);
  const right = cs.length ? countsW(cs) : 0;
  const midW = cellWidth(mid);
  let gapMiddle = 0;
  let gapCounts = Math.max(0, width - left - right);
  if (mid) {
    // Centre the middle in the window, then move it so it keeps 3 cells from each side.
    const ideal = Math.floor((width - midW) / 2);
    const lo = left + 3;
    const hi = width - right - (right ? 3 : 0) - midW;
    const at = Math.max(lo, Math.min(ideal, hi));
    gapMiddle = at - left;
    gapCounts = Math.max(0, width - at - midW - right);
  }
  return { word, middle: mid, counts: cs, gapMiddle, gapCounts };
}

export function HeaderBar({ width, middle, counts = [], keep = 2 }: HeaderBarProps) {
  const k = useKit();
  const items = counts.map((c) =>
    typeof c === "string" ? { text: plain(c, k.ascii) } : { ...c, text: plain(c.text, k.ascii) },
  );
  const plan = planHeader(width, middle && plain(middle, k.ascii), items, k.ascii, keep);
  const sep = plain(" · ", k.ascii);
  const colour = (t: Tone | undefined) => tint(k.c[t ?? "quiet"]);
  return (
    <Text wrap="truncate">
      <Text {...strong(k)} {...k.ink}>
        c
      </Text>
      <Text {...tint(k.c.entry)}>{k.ascii ? "*" : "●"}</Text>
      {plan.word ? (
        <Text {...strong(k)} {...k.ink}>
          {" conveno"}
        </Text>
      ) : null}
      {plan.middle ? (
        <>
          {" ".repeat(plan.gapMiddle)}
          <Text {...k.quiet}>{plan.middle}</Text>
        </>
      ) : null}
      {plan.counts.length ? " ".repeat(plan.gapCounts) : null}
      {plan.counts.map((c, i) => (
        <Text key={c.text}>
          {i > 0 ? <Text {...k.quiet}>{sep}</Text> : null}
          <Text {...colour(c.tone)}>{c.text}</Text>
        </Text>
      ))}
    </Text>
  );
}
