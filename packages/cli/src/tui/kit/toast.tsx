/**
 * A one-line message. It turns quiet after 2.4 s and is gone after 3 s, leaving its line blank so
 * nothing below it jumps. The glyph carries the tone, the colour only backs it up. A new `text`
 * restarts the clock. This runs on timers, not the ticker: a message must leave even when motion
 * is off.
 */

import { Text } from "ink";
import { useEffect, useState } from "react";
import { cut } from "../ui.js";
import { useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

export type ToastTone = "ok" | "warn" | "error" | "info";

export const TOAST_MS = 3000;
const FADE_MS = 2400;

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
    const fade = setTimeout(() => setPhase("fade"), FADE_MS);
    const gone = setTimeout(() => {
      setPhase("gone");
      onDone?.();
    }, TOAST_MS);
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
  return (
    <Text wrap="truncate" {...(colour ? { color: colour } : {})}>
      {cut(`${glyph} ${text}`, full, k.ascii)}
    </Text>
  );
}
