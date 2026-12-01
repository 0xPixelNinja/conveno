/**
 * The Conveno mark: a lowercase c, a line running out of it, and the point (the one entry-blue
 * dot). Animated, the line draws in from the c, then the point lights, then it stops for good.
 */

import { Box, Text } from "ink";
import { useElapsed } from "./ticker.js";
import { strong, useKit } from "./util.js";

/** Cells of line between the c and the point (Unicode). */
const LINE = 10;
/** Cells of line in the ASCII form `c ----*`. */
const LINE_ASCII = 4;
const WORD = "conveno";

export interface MarkProps {
  /** Draw the mark in over time. Off (the default) shows the finished mark. */
  animate?: boolean;
  /** `large` is the block-drawn c with the wordmark; `small` is the inline `c●`. */
  size?: "small" | "large";
  /** The word `conveno` under a large mark. Default true. */
  wordmark?: boolean;
}

/** Number of ticks after which the large mark stops changing. */
export const markFinalTick = (ascii: boolean): number => (ascii ? LINE_ASCII : LINE) + 1;

export function Mark({ animate = false, size = "large", wordmark = true }: MarkProps) {
  const k = useKit();
  const elapsed = useElapsed();
  const ascii = k.ascii;
  const dot = ascii ? "*" : "●";
  const dash = ascii ? "-" : "─";

  if (size === "small") {
    const on = !animate || elapsed >= 2;
    return (
      <Text>
        <Text {...strong(k)} {...k.ink}>
          c
        </Text>
        <Text {...(k.c.entry ? { color: k.c.entry } : {})}>{on ? dot : " "}</Text>
      </Text>
    );
  }

  const max = ascii ? LINE_ASCII : LINE;
  const e = animate ? elapsed : Number.MAX_SAFE_INTEGER;
  const len = Math.max(0, Math.min(e, max));
  const pointOn = e > max;
  const line = (
    <>
      <Text {...k.quiet}>{dash.repeat(len)}</Text>
      <Text>{" ".repeat(max - len)}</Text>
      <Text {...(k.c.entry ? { color: k.c.entry } : {})}>{pointOn ? dot : " "}</Text>
    </>
  );

  if (ascii) {
    return (
      <Box flexDirection="column">
        <Text>
          <Text {...strong(k)} {...k.ink}>
            c
          </Text>
          <Text> </Text>
          {line}
        </Text>
        {wordmark ? (
          <Text {...strong(k)} {...k.ink}>
            {WORD}
          </Text>
        ) : null}
      </Box>
    );
  }

  const arm = " ██████";
  const total = 4 + max + 1;
  const pad = " ".repeat(Math.max(0, Math.floor((total - WORD.length) / 2)));
  return (
    <Box flexDirection="column">
      <Text {...strong(k)} {...k.ink}>
        {arm}
      </Text>
      <Text {...strong(k)} {...k.ink}>
        {"██"}
      </Text>
      <Text>
        <Text {...strong(k)} {...k.ink}>
          {"██"}
        </Text>
        <Text>{"  "}</Text>
        {line}
      </Text>
      <Text {...strong(k)} {...k.ink}>
        {"██"}
      </Text>
      <Text {...strong(k)} {...k.ink}>
        {arm}
      </Text>
      {wordmark ? (
        <Text {...strong(k)} {...k.ink}>
          {pad}
          {WORD}
        </Text>
      ) : null}
    </Box>
  );
}
