/**
 * Drawing over the screen, and the detail panel.
 *
 * `Overlay` puts its children at a position over whatever is drawn under it (Ink 8 has
 * `position="absolute"`) and blanks the cells it covers first, so nothing shows through.
 *
 * `Detail` is the side panel: docked on the right at `xwide` (the screen gives it a column), an
 * overlay over the right side at `wide` and `medium`, and the whole window below that.
 */

import { Box } from "ink";
import type { ReactNode } from "react";
import { TitledBox } from "./titled-box.js";
import type { Breakpoint } from "./viewport.js";

/**
 * A background colour Ink does not know. Ink fills the box with plain spaces for it and emits no
 * colour code, which blanks the area even with colour off.
 */
export const BLANK = "blank";

export interface OverlayProps {
  top: number;
  left: number;
  width: number;
  height?: number;
  maxHeight?: number;
  /** Paint with this colour instead of blank spaces (the theme's surface, say). */
  background?: string | undefined;
  children?: ReactNode;
}

export function Overlay({
  top,
  left,
  width,
  height,
  maxHeight,
  background,
  children,
}: OverlayProps) {
  return (
    <Box
      position="absolute"
      top={top}
      left={left}
      width={width}
      flexDirection="column"
      overflow="hidden"
      backgroundColor={background ?? BLANK}
      {...(height !== undefined ? { height } : {})}
      {...(maxHeight !== undefined ? { maxHeight } : {})}
    >
      {children}
    </Box>
  );
}

export type DetailMode = "docked" | "overlay" | "screen";

/** Docked at xwide, an overlay at wide and medium, the whole window below. */
export function detailModeFor(bp: Breakpoint): DetailMode {
  if (bp === "xwide") return "docked";
  if (bp === "wide" || bp === "medium") return "overlay";
  return "screen";
}

/** Width of the detail panel: about a third of the window, 44 to 72 cells (docked or overlay). */
export function detailWidth(columns: number, mode: DetailMode): number {
  if (mode === "screen") return columns;
  const w = Math.round(columns * (mode === "docked" ? 0.34 : 0.6));
  return Math.max(Math.min(44, columns), Math.min(72, w, columns - 2));
}

export interface DetailProps {
  mode: DetailMode;
  width: number;
  height: number;
  title?: string;
  /** Right-hand label. Default `esc close` for an overlay or screen, none when docked. */
  label?: string;
  focused?: boolean;
  /** Where an overlay sits: its top row and left column. Ignored when docked. */
  top?: number;
  left?: number;
  children?: ReactNode;
}

/**
 * The detail panel. Docked, it is a plain titled box the screen places in its layout. As an
 * overlay or a screen it draws over what is under it, at `top`/`left`.
 */
export function Detail({
  mode,
  width,
  height,
  title,
  label,
  focused,
  top = 0,
  left = 0,
  children,
}: DetailProps) {
  const lab = label ?? (mode === "docked" ? undefined : "esc close");
  const box = (
    <TitledBox
      width={width}
      height={height}
      focused={focused ?? mode !== "docked"}
      {...(title !== undefined ? { title } : {})}
      {...(lab !== undefined ? { label: lab } : {})}
    >
      {children}
    </TitledBox>
  );
  if (mode === "docked") return box;
  return (
    <Overlay top={top} left={left} width={width} height={height}>
      {box}
    </Overlay>
  );
}
