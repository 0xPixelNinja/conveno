/** The bottom line of keys, `space pick · enter next`: bold ink key, quiet word, quiet dot. Cut to fit, never wraps. */

import { Box, Text } from "ink";
import { plain } from "../ui.js";
import { strong, useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

export interface KeyHint {
  k: string;
  label: string;
}

export interface KeyBarProps {
  keys: KeyHint[];
  width?: number;
}

export function KeyBar({ keys, width }: KeyBarProps) {
  const k = useKit();
  const inherited = useFrameWidth();
  const full = width ?? inherited;
  // Keys that do not fit are dropped whole, from the end, rather than cut in half.
  const sep = plain(" · ", k.ascii);
  const shown: KeyHint[] = [];
  let used = 0;
  for (const hint of keys) {
    const key = plain(hint.k, k.ascii);
    const len = [...key].length + 1 + [...hint.label].length + (shown.length ? 3 : 0);
    if (used + len > full) break;
    shown.push({ k: key, label: hint.label });
    used += len;
  }
  return (
    <Box width={full}>
      <Text wrap="truncate">
        {shown.map((h, i) => (
          <Text key={h.k + h.label}>
            {i > 0 ? <Text {...k.quiet}>{sep}</Text> : null}
            <Text {...strong(k)} {...k.ink}>
              {h.k}
            </Text>
            <Text {...k.quiet}>{` ${h.label}`}</Text>
          </Text>
        ))}
      </Text>
    </Box>
  );
}
