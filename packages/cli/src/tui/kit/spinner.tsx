/**
 * The mark at work, `c ─●`, `c ──●`, `c ───●`: the point travelling on a short line out of the c.
 * In ASCII it is `|/-\`. With motion off it shows one still frame. Always 6 cells wide, so a label
 * after it never shifts.
 */

import { Text } from "ink";
import { plain } from "../ui.js";
import { useMotion, useTick } from "./ticker.js";
import { useKit } from "./util.js";

/** Ticks per spinner frame (2 x 80 ms is close to the brand's 120 ms). */
const PER_FRAME = 2;
const ASCII_FRAMES = ["|", "/", "-", "\\"];

/** The frame at a tick: the line before the point, the point, and the blank after it. */
function spinnerFrame(tick: number, ascii: boolean): { line: string; point: string; rest: string } {
  if (ascii) {
    return {
      line: "",
      point: ASCII_FRAMES[Math.floor(tick / PER_FRAME) % 4] as string,
      rest: "     ",
    };
  }
  const i = Math.floor(tick / PER_FRAME) % 3;
  return { line: `c ${"─".repeat(i + 1)}`, point: "●", rest: " ".repeat(2 - i) };
}

/** The still frame shown without motion. */
const STILL = {
  unicode: { line: "c ───", point: "●", rest: "" },
  ascii: { line: "", point: "-", rest: "     " },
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
      <Text>{f.rest}</Text>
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
