/** Small helpers the New, Devices and Setup screens share. */
import { Box, type DOMElement, Text } from "ink";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { type ClickInfo, useClick, useTheme, useWheel } from "../ui.js";

/* ---------- mouse ---------- */

/** A Box that takes left clicks and/or the wheel. Other props go to the Box. */
export function Hit({
  onClick,
  onWheel,
  isActive = true,
  children,
  ...box
}: {
  onClick?: (e: ClickInfo) => void;
  onWheel?: (delta: number) => void;
  isActive?: boolean;
  children?: ReactNode;
} & Omit<ComponentProps<typeof Box>, "ref" | "children">) {
  const ref = useRef<DOMElement | null>(null);
  useClick(
    ref,
    (e) => {
      if (e.button === "left") onClick?.(e);
    },
    { isActive: isActive && onClick !== undefined },
  );
  useWheel(ref, (d) => onWheel?.(d), { isActive: isActive && onWheel !== undefined });
  return (
    <Box ref={ref} {...box}>
      {children}
    </Box>
  );
}

/** A counter that ticks every `ms` while `on`. Drives spinners and countdowns. */
export function useTick(on: boolean, ms = 120): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(id);
  }, [on, ms]);
  return n;
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ASCII_FRAMES = ["|", "/", "-", "\\"];

export function Spinner({ tick }: { tick: number }) {
  const { ascii, c } = useTheme();
  const f = ascii ? ASCII_FRAMES : FRAMES;
  return <Text {...(c.info ? { color: c.info } : {})}>{f[tick % f.length]}</Text>;
}

/** Marks that carry meaning without colour. */
export function useMarks() {
  const { ascii } = useTheme();
  return {
    ok: ascii ? "ok" : "✓",
    warn: "!",
    error: ascii ? "x" : "✗",
    info: ascii ? "-" : "·",
    pending: ascii ? "." : "○",
    enter: ascii ? "Enter" : "⏎",
    ellipsis: ascii ? "..." : "…",
    radioOn: ascii ? "(*)" : "◉",
    radioOff: ascii ? "( )" : "○",
    cursor: ascii ? ">" : "▸",
  };
}

/** `m:ss` from milliseconds. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
