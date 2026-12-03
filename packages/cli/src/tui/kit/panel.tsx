/** A rounded box. The border is the rule colour, or entry when `accent` is set. */

import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { cut } from "../ui.js";
import { strong, useKit } from "./util.js";

export interface PanelProps {
  title?: string;
  /** Entry-coloured border: the one panel the eye should go to. */
  accent?: boolean;
  width: number;
  children?: ReactNode;
}

const ASCII_BORDER = {
  topLeft: "+",
  top: "-",
  topRight: "+",
  left: "|",
  bottomLeft: "+",
  bottom: "-",
  bottomRight: "+",
  right: "|",
};

export function Panel({ title, accent, width, children }: PanelProps) {
  const k = useKit();
  const colour = accent ? k.c.entry : k.c.rule;
  // Border (2) and one cell of padding each side (2).
  const inner = Math.max(0, width - 4);
  return (
    <Box
      width={width}
      flexDirection="column"
      paddingX={1}
      borderStyle={k.ascii ? ASCII_BORDER : "round"}
      {...(colour ? { borderColor: colour } : {})}
      {...(k.c.fill ? { backgroundColor: k.c.fill, borderBackgroundColor: k.c.fill } : {})}
    >
      {title ? (
        <Text wrap="truncate" {...strong(k)} {...k.ink}>
          {cut(title, inner, k.ascii)}
        </Text>
      ) : null}
      {children}
    </Box>
  );
}
