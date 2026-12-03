/**
 * Drawing over the screen, and the size of the detail panel.
 *
 * `Overlay` puts its children at a position over whatever is drawn under it (Ink 8 has
 * `position="absolute"`) and blanks the cells it covers first, so nothing shows through.
 *
 * The detail panel is docked on the right at `xwide` (the screen gives it a column); below that
 * it opens as a dialog.
 */

import { Box } from "ink";
import type { ReactNode } from "react";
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
  /**
   * Paint with this colour instead of blank spaces; `none` paints nothing, for content that fills
   * its own cells and lets what is under it show elsewhere.
   */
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
      {...(background === "none" ? {} : { backgroundColor: background ?? BLANK })}
      {...(height !== undefined ? { height } : {})}
      {...(maxHeight !== undefined ? { maxHeight } : {})}
    >
      {children}
    </Box>
  );
}

/** Whether the detail panel is docked on the right: at xwide only. */
export const detailDocked = (bp: Breakpoint): boolean => bp === "xwide";

/** Width of the docked detail panel: about a third of the window, 44 to 72 cells. */
export function detailWidth(columns: number): number {
  const w = Math.round(columns * 0.34);
  return Math.max(Math.min(44, columns), Math.min(72, w, columns - 2));
}
