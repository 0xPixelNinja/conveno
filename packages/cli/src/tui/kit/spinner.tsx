/**
 * The point at work, `●──`, `─●─`, `──●`: the point travelling along a short line. In ASCII it is
 * `|/-\`. With motion off it shows one still frame. Always 3 cells wide, so a label after it never
 * shifts. No `c` in front: beside a label a lone letter reads as a typo, not as the mark.
 */

import { Text } from "ink";
import { plain } from "../ui.js";
import { useMotion, useTick } from "./ticker.js";
import { useKit } from "./util.js";

/** Ticks per spinner frame (2 x 80 ms is close to the brand's 120 ms). */
const PER_FRAME = 2;
const ASCII_FRAMES = ["|", "/", "-", "\\"];

/** The frame at a tick: the line before the point, the point, and the line after it. */
function spinnerFrame(tick: number, ascii: boolean): { line: string; point: string; rest: string } {
  if (ascii) {
    return {
      line: "",
      point: ASCII_FRAMES[Math.floor(tick / PER_FRAME) % 4] as string,
      rest: "  ",
    };
  }
  const i = Math.floor(tick / PER_FRAME) % 3;
  return { line: "─".repeat(i), point: "●", rest: "─".repeat(2 - i) };
}

/** The still frame shown without motion. */
const STILL = {
  unicode: { line: "──", point: "●", rest: "" },
  ascii: { line: "", point: "-", rest: "  " },
};

export function Spinner({ label }: { label?: string }) {
  const k = useKit();
  const motion = useMotion();
  const tick = useTick();
  const f = motion ? spinnerFrame(tick, k.ascii) : k.ascii ? STILL.ascii : STILL.unicode;
  return (
    <Text>
      {f.line ? <Text {...k.quiet}>{f.line}</Text> : null}
      <Text {...(k.ascii ? k.quiet : k.c.entry ? { color: k.c.entry } : {})}>{f.point}</Text>
      {f.rest ? <Text {...k.quiet}>{f.rest}</Text> : null}
      {label ? <Text {...k.ink}>{` ${plain(label, k.ascii)}`}</Text> : null}
    </Text>
  );
}

/** One cell wide, for lists: a pulsing point (`·`, `•`, `●`, `•`), or `|/-\` in ASCII. */
export function SpinnerCell() {
  const k = useKit();
  const motion = useMotion();
  const tick = useTick();
  const frames = k.ascii ? ASCII_FRAMES : ["·", "•", "●", "•"];
  const glyph = motion ? (frames[Math.floor(tick / PER_FRAME) % 4] as string) : k.ascii ? "-" : "●";
  return <Text {...(k.ascii ? k.quiet : k.c.entry ? { color: k.c.entry } : {})}>{glyph}</Text>;
}
