/**
 * A connector line (`─` across, `│` down) in the quiet colour, with corner joins at the ends and an
 * optional entry-blue point on one cell. `useTravel` moves that point along the wire.
 */

import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import { FINAL_TICK, useMotion, useTick } from "./ticker.js";
import { useKit } from "./util.js";

/** Which way the line turns at an end: it bends toward that side. `none` is a straight end. */
export type Join = "none" | "up" | "down" | "left" | "right";

export interface WireProps {
  /** Cells, corners included. */
  length: number;
  direction: "right" | "down";
  /** Index (0-based) of the cell that holds the point. */
  dotAt?: number | null;
  /** The start bends toward this side (`right` wire: `up` or `down`; `down` wire: `left` or `right`). */
  from?: Join;
  /** The end bends toward this side. */
  to?: Join;
}

/** The glyph for one cell. Exported so layouts can build their own joins. */
export function wireCells(
  length: number,
  direction: "right" | "down",
  from: Join,
  to: Join,
  ascii: boolean,
): string[] {
  const straight: string = direction === "right" ? (ascii ? "-" : "─") : ascii ? "|" : "│";
  const cells = Array.from({ length: Math.max(0, length) }, () => straight);
  const corner = (at: "start" | "end", join: Join): string => {
    if (ascii) return "+";
    if (direction === "right") {
      if (at === "start") return join === "down" ? "╭" : "╰";
      return join === "down" ? "╮" : "╯";
    }
    if (at === "start") return join === "right" ? "╭" : "╮";
    return join === "right" ? "╰" : "╯";
  };
  const first = cells.length > 0 && from !== "none";
  const last = cells.length > 1 && to !== "none";
  if (first) cells[0] = corner("start", from);
  if (last) cells[cells.length - 1] = corner("end", to);
  return cells;
}

export function Wire({ length, direction, dotAt = null, from = "none", to = "none" }: WireProps) {
  const k = useKit();
  const cells = wireCells(length, direction, from, to, k.ascii);
  const dot = k.ascii ? "*" : "●";
  const parts = cells.map((glyph, i) =>
    i === dotAt ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length cells, position is identity
      <Text key={i} {...(k.c.entry ? { color: k.c.entry } : {})}>
        {dot}
      </Text>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length cells, position is identity
      <Text key={i} {...k.quiet}>
        {glyph}
      </Text>
    ),
  );
  if (direction === "right") return <Text>{parts}</Text>;
  return <Box flexDirection="column">{parts}</Box>;
}

/**
 * Moves a point along a wire, one cell per tick, each time `trigger` changes (not on the first
 * render). Returns the cell to pass as `dotAt`, or `null` when idle. With motion off it is always
 * `null`: the change shows without travel.
 */
export function useTravel(trigger: unknown, length: number): number | null {
  const tick = useTick();
  const motion = useMotion();
  const tickRef = useRef(tick);
  tickRef.current = tick;
  const prev = useRef(trigger);
  const [start, setStart] = useState<number | null>(null);
  useEffect(() => {
    if (Object.is(prev.current, trigger)) return;
    prev.current = trigger;
    if (motion) setStart(tickRef.current);
  }, [trigger, motion]);
  if (!motion || start === null || tick >= FINAL_TICK) return null;
  const pos = tick - start;
  return pos >= 0 && pos < length ? pos : null;
}
