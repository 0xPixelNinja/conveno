/**
 * The bottom line of keys, `space pick · enter next`: bold ink key, quiet word, quiet dot. It never
 * wraps. When the line is too long, keys are dropped whole: the lowest `priority` first, the last
 * of equals first. The `?` key (`? keys`) is always kept. A key with `run` or `send` is clickable
 * when the mouse is on, and a click does what the key does.
 */

import type { DOMElement } from "ink";
import { Box, Text } from "ink";
import { useRef } from "react";
import { plain, useClick, useMouseHub } from "../ui.js";
import { cellWidth, cutCells } from "./text.js";
import { strong, useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

export interface KeyHint {
  k: string;
  label: string;
  /** Higher stays longer when the line is short. Default 0. */
  priority?: number;
  /** Never dropped. Always true for the `?` key. */
  keep?: boolean;
  /** Called when the key is clicked. */
  run?: () => void;
  /** Keys typed into the app when the key is clicked, as if pressed (`"f"`, `"\r"`). */
  send?: string;
}

export interface KeyBarProps {
  keys: KeyHint[];
  width?: number;
}

const SEP = 3;

/** The keys that fit in `width` cells, in their original order. */
export function fitKeys(keys: KeyHint[], width: number, ascii: boolean): KeyHint[] {
  const len = (h: KeyHint): number => cellWidth(plain(h.k, ascii)) + 1 + cellWidth(h.label);
  const total = (hs: KeyHint[]): number => hs.reduce((a, h, i) => a + len(h) + (i ? SEP : 0), 0);
  const kept = [...keys];
  while (kept.length > 0 && total(kept) > width) {
    let drop = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      const h = kept[i] as KeyHint;
      if (h.keep || h.k === "?") continue;
      if (drop < 0 || (h.priority ?? 0) < ((kept[drop] as KeyHint).priority ?? 0)) drop = i;
    }
    if (drop < 0) break;
    kept.splice(drop, 1);
  }
  return kept;
}

/** Cells the keys take on one row, separators included. */
export function keysWidth(keys: KeyHint[], ascii: boolean): number {
  return keys.reduce(
    (a, h, i) => a + cellWidth(plain(h.k, ascii)) + 1 + cellWidth(h.label) + (i ? SEP : 0),
    0,
  );
}

function Hint({ hint, first }: { hint: KeyHint; first: boolean }) {
  const k = useKit();
  const hub = useMouseHub();
  const ref = useRef<DOMElement>(null);
  const action =
    hint.run ?? (hint.send !== undefined ? () => hub?.press(hint.send ?? "") : undefined);
  useClick(
    ref,
    (e) => {
      if (e.button === "left") action?.();
    },
    { isActive: action !== undefined },
  );
  return (
    <Box ref={ref} flexShrink={0}>
      <Text wrap="truncate">
        {first ? null : <Text {...k.quiet}>{plain(" · ", k.ascii)}</Text>}
        <Text {...strong(k)} {...k.ink}>
          {plain(hint.k, k.ascii)}
        </Text>
        <Text {...k.quiet}>{` ${hint.label}`}</Text>
      </Text>
    </Box>
  );
}

export function KeyBar({ keys, width }: KeyBarProps) {
  const k = useKit();
  const inherited = useFrameWidth();
  const full = width ?? inherited;
  const shown = fitKeys(keys, full, k.ascii);
  const len = shown.reduce(
    (a, h, i) => a + cellWidth(plain(h.k, k.ascii)) + 1 + cellWidth(h.label) + (i ? SEP : 0),
    0,
  );
  if (len > full) {
    // Only kept keys are left and even they do not fit: one cut line, no clicks.
    const line = shown.map((h) => `${plain(h.k, k.ascii)} ${h.label}`).join(plain(" · ", k.ascii));
    return (
      <Box width={full}>
        <Text wrap="truncate" {...k.quiet}>
          {cutCells(line, full, k.ascii)}
        </Text>
      </Box>
    );
  }
  return (
    <Box width={full} overflow="hidden">
      {shown.map((h, i) => (
        <Hint key={h.k + h.label} hint={h} first={i === 0} />
      ))}
    </Box>
  );
}
