/**
 * Text that matters (a URL, a code, a command, a file path, the reason something failed) is never
 * cut. `WholeText` wraps it onto as many rows as it needs, breaking a long word across rows rather
 * than dropping its end. Give it a row of its own, with no label in front, so a URL or a command
 * can be selected and copied in one go.
 *
 * Ellipsis (`cutCells`) is only for things shown again in full somewhere else, such as a long
 * session name in a table row (its details show it whole).
 */

import { Box, Text, type TextProps } from "ink";
import { wrapRows } from "./text.js";

export interface WholeTextProps extends Omit<TextProps, "wrap" | "children"> {
  text: string;
  /** Cells per row. */
  width: number;
}

export function WholeText({ text, width, ...props }: WholeTextProps) {
  const rows = wrapRows(text, width);
  return (
    <Box flexDirection="column" width={width} flexShrink={0}>
      {rows.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows of one text, in order
        <Text key={i} {...props}>
          {row || " "}
        </Text>
      ))}
    </Box>
  );
}
