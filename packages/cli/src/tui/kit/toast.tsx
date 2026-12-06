/**
 * A short message on the status line. It wraps onto up to three rows rather than being cut (an
 * error's reason or a path must be readable), and a longer one stays longer: 3 s, plus a second
 * for every 20 characters past 40, at most 10 s. It turns quiet 0.6 s before it goes, and leaves
 * one blank row so nothing below it jumps. The glyph carries the tone, the colour only backs it up. A new `text`
 * restarts the clock. This runs on timers, not the ticker: a message must leave even when motion
 * is off.
 */

import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import { cut } from "../ui.js";
import { wrapRows } from "./text.js";
import { useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

export type ToastTone = "ok" | "warn" | "error" | "info";

const TOAST_MS = 3000;
const TOAST_MAX_MS = 10_000;
const FADE_BEFORE_MS = 600;
/** Rows a message may take. */
export const TOAST_MAX_ROWS = 3;

/** How long a message shows. */
export function toastMs(text: string): number {
  return Math.min(TOAST_MAX_MS, TOAST_MS + Math.max(0, Math.ceil((text.length - 40) / 20)) * 1000);
}

/** The rows a message takes at `width`, glyph included. */
export function toastRows(text: string, width: number): number {
  return Math.min(TOAST_MAX_ROWS, wrapRows(text, width - 2).length);
}

export interface ToastProps {
  text: string;
  tone: ToastTone;
  width?: number;
  /** Called once when the message has gone. */
  onDone?: () => void;
}

export function Toast({ text, tone, width, onDone }: ToastProps) {
  const k = useKit();
  const inherited = useFrameWidth();
  const full = width ?? inherited;
  const [phase, setPhase] = useState<"show" | "fade" | "gone">("show");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` restarts the clock
  useEffect(() => {
    setPhase("show");
    const ms = toastMs(text);
    const fade = setTimeout(() => setPhase("fade"), ms - FADE_BEFORE_MS);
    const gone = setTimeout(() => {
      setPhase("gone");
      onDone?.();
    }, ms);
    return () => {
      clearTimeout(fade);
      clearTimeout(gone);
    };
  }, [text, tone]);

  if (phase === "gone") return <Text> </Text>;
  const glyph = k.ascii
    ? { ok: "+", warn: "!", error: "x", info: "i" }[tone]
    : { ok: "✓", warn: "!", error: "✗", info: "i" }[tone];
  const colour = phase === "fade" ? k.c.quiet : k.c[tone];
  // The glyph, then the text in a column of its own.
  const rows = wrapRows(text, full - 2);
  const shown = rows.slice(0, TOAST_MAX_ROWS);
  // Past three rows the last one is cut: a message that long belongs in a dialog.
  if (rows.length > TOAST_MAX_ROWS) {
    const rest = rows.slice(TOAST_MAX_ROWS - 1).join(" ");
    shown[TOAST_MAX_ROWS - 1] = cut(rest, full - 2, k.ascii);
  }
  return (
    <Box flexDirection="column">
      {shown.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows of one message
        <Text key={i} wrap="truncate" {...(colour ? { color: colour } : {})}>
          {`${i === 0 ? glyph : " "} ${row}`}
        </Text>
      ))}
    </Box>
  );
}
