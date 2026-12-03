/**
 * A rounded box with its title in the top border and an optional label on the right:
 *
 *   ╭─ Sessions ─────────── ↑↓ 14 ─╮
 *   │ ...                          │
 *   ╰──────────────────────────────╯
 *
 * Ink has no border titles, so the top line is drawn here and Ink draws the other three sides.
 * The focused box has the entry-blue border, the others the rule colour. With `height` the box is
 * exactly that tall and clips what does not fit; with `grow` it takes the rows left in its column.
 * `boxed={false}` draws the same content unboxed (the narrow breakpoint): a title line, no border.
 */

import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { plain } from "../ui.js";
import { cellWidth, cutCells } from "./text.js";
import { strong, tint, useKit } from "./util.js";

const ASCII_SIDES = {
  topLeft: "+",
  top: "-",
  topRight: "+",
  left: "|",
  bottomLeft: "+",
  bottom: "-",
  bottomRight: "+",
  right: "|",
};

export interface TitledBoxProps {
  /** Exact width in cells, border included. */
  width: number;
  /** Exact height in rows, border included. Content that does not fit is clipped. */
  height?: number;
  /** Take the rows left in the parent column (flexGrow). Ignored when `height` is set. */
  grow?: boolean;
  title?: string;
  /** Quiet text at the right end of the top border, like `↑↓ 14` or `esc close`. */
  label?: string;
  /** Entry-blue border: the panel the keys go to. */
  focused?: boolean;
  /** False draws no border (narrow windows). Default true. */
  boxed?: boolean;
  children?: ReactNode;
}

/** Room inside a box of this size: one cell of border and one of padding each side. */
export function boxInner(
  width: number,
  height?: number,
  boxed = true,
): { width: number; height: number } {
  return boxed
    ? { width: Math.max(0, width - 4), height: Math.max(0, (height ?? 0) - 2) }
    : { width: Math.max(0, width), height: Math.max(0, (height ?? 0) - 1) };
}

/** The top border as its pieces, so it can be coloured. Exactly `width` cells. */
export function topBorder(
  width: number,
  title: string | undefined,
  label: string | undefined,
  ascii: boolean,
): { left: string; title: string; fill: string; label: string; right: string } {
  const h = ascii ? "-" : "─";
  const tl = ascii ? "+" : "╭";
  const tr = ascii ? "+" : "╮";
  const avail = Math.max(0, width - 2);
  // `─ Title ` on the left, ` label ─` on the right, at least one `─` between.
  let t = title ? ` ${title} ` : "";
  let l = label ? ` ${label} ` : "";
  const lead = t ? 1 : 0;
  const tail = l ? 1 : 0;
  if (lead + cellWidth(t) + 1 + cellWidth(l) + tail > avail) l = "";
  const room = avail - lead - (l ? cellWidth(l) + 1 : 0) - 1;
  if (t && cellWidth(t) > room) {
    t = room >= 3 ? ` ${cutCells(title ?? "", room - 2, ascii)} ` : "";
  }
  const used = (t ? lead + cellWidth(t) : 0) + (l ? cellWidth(l) + tail : 0);
  const fill = Math.max(0, avail - used);
  if (width < 2)
    return { left: "", title: "", fill: h.repeat(Math.max(0, width)), label: "", right: "" };
  return {
    left: tl + (t ? h : ""),
    title: t,
    fill: h.repeat(fill),
    label: l,
    right: (l ? h : "") + tr,
  };
}

export function TitledBox({
  width,
  height,
  grow,
  title,
  label,
  focused,
  boxed = true,
  children,
}: TitledBoxProps) {
  const k = useKit();
  const border = tint(focused ? k.c.entry : k.c.rule);
  // Painted only when the theme says so (a dialog's panel, the backdrop under it).
  const bg = k.c.fill ? { backgroundColor: k.c.fill } : {};
  const size = {
    width,
    ...(height !== undefined ? { height } : grow ? { flexGrow: 1 } : {}),
  };

  if (!boxed) {
    const lab = label ? ` ${plain(label, k.ascii)}` : "";
    const room = Math.max(0, width - cellWidth(lab));
    const t = cutCells(plain(title ?? "", k.ascii), lab && room < 4 ? width : room, k.ascii);
    const showLab = lab !== "" && cellWidth(t) + cellWidth(lab) <= width;
    const gap = Math.max(0, width - cellWidth(t) - (showLab ? cellWidth(lab) : 0));
    return (
      <Box flexDirection="column" flexShrink={0} overflow="hidden" {...size} {...bg}>
        {title || label ? (
          <Text wrap="truncate">
            <Text {...strong(k)} {...(focused ? tint(k.c.entry) : k.ink)}>
              {t}
            </Text>
            {" ".repeat(gap)}
            {showLab ? <Text {...k.quiet}>{lab}</Text> : null}
          </Text>
        ) : null}
        <Box flexDirection="column" flexGrow={1} overflow="hidden">
          <Box flexDirection="column" flexShrink={0}>
            {children}
          </Box>
        </Box>
      </Box>
    );
  }

  const top = topBorder(
    width,
    title && plain(title, k.ascii),
    label && plain(label, k.ascii),
    k.ascii,
  );
  return (
    <Box flexDirection="column" flexShrink={0} overflow="hidden" {...size} {...bg}>
      <Text wrap="truncate">
        <Text {...border}>{top.left}</Text>
        <Text {...strong(k)} {...k.ink}>
          {top.title}
        </Text>
        <Text {...border}>{top.fill}</Text>
        <Text {...k.quiet}>{top.label}</Text>
        <Text {...border}>{top.right}</Text>
      </Text>
      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        overflow="hidden"
        paddingX={1}
        borderStyle={k.ascii ? ASCII_SIDES : "round"}
        borderTop={false}
        {...(border.color ? { borderColor: border.color } : {})}
        {...(k.c.fill ? { borderBackgroundColor: k.c.fill } : {})}
      >
        <Box flexDirection="column" flexShrink={0}>
          {children}
        </Box>
      </Box>
    </Box>
  );
}
