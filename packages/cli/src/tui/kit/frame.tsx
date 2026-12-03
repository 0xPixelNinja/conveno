/**
 * The full-screen layout: a centred column (76 wide by default), a bold title with a quiet
 * subtitle, the body, and the key bar at the bottom. Below 60 columns it only asks for a wider
 * window. It follows the terminal size, including resizes.
 */

import { Box, Text, useStdout } from "ink";
import { type ReactNode, useEffect, useState } from "react";
import { cut } from "../ui.js";
import { KeyBar, type KeyHint } from "./keybar.js";
import { strong, useKit } from "./util.js";
import { WidthContext } from "./width.js";

/** The old centred column. New full-screen pages use `useViewport()` and the whole width. */
export const FRAME_MAX = 76;
export const FRAME_MIN = 60;
export const TOO_NARROW = "Make the window a bit wider";

/** Columns and rows of the terminal, updated on resize. Rows is undefined without a TTY. */
export function useTerminalSize(): { columns: number; rows: number | undefined } {
  const { stdout } = useStdout();
  const tty = stdout as unknown as { columns?: number; rows?: number };
  const read = () => ({ columns: tty.columns || 80, rows: tty.rows || undefined });
  const [size, setSize] = useState(read);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` only closes over `stdout`
  useEffect(() => {
    const on = () => setSize(read());
    stdout.on("resize", on);
    return () => {
      stdout.off("resize", on);
    };
  }, [stdout]);
  return size;
}

export interface FrameProps {
  title?: string;
  subtitle?: string;
  keys: KeyHint[];
  /** Widest the column gets. Default 76. */
  width?: number;
  children?: ReactNode;
}

export function Frame({ title, subtitle, keys, width = FRAME_MAX, children }: FrameProps) {
  const k = useKit();
  const { columns, rows } = useTerminalSize();

  if (columns < FRAME_MIN) {
    return (
      <Box width={columns}>
        <Text wrap="truncate" {...k.ink}>
          {cut(TOO_NARROW, columns, k.ascii)}
        </Text>
      </Box>
    );
  }

  const w = Math.min(width, columns);
  return (
    <Box width={columns} justifyContent="center" {...(rows ? { height: rows } : {})}>
      <Box width={w} flexDirection="column" flexGrow={0}>
        <WidthContext.Provider value={w}>
          {title ? (
            <Text wrap="truncate" {...strong(k)} {...k.ink}>
              {cut(title, w, k.ascii)}
            </Text>
          ) : null}
          {subtitle ? (
            <Text wrap="truncate" {...k.quiet}>
              {cut(subtitle, w, k.ascii)}
            </Text>
          ) : null}
          {title || subtitle ? <Text> </Text> : null}
          <Box flexDirection="column" flexGrow={1}>
            {children}
          </Box>
          <Box marginTop={1}>
            <KeyBar keys={keys} width={w} />
          </Box>
        </WidthContext.Provider>
      </Box>
    </Box>
  );
}
