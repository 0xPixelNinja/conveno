/**
 * A horizontal choice. Left/right or tab (shift+tab back) moves the highlight, enter submits, a
 * click submits that button. The highlighted one is drawn `[ Label ]` in the entry colour (the
 * brackets carry it without colour); the rest are ` Label `. A `value` that matches no button
 * highlights none, for a row that does not have the focus.
 */

import { Box, type DOMElement, Text } from "ink";
import { useRef } from "react";
import { useClick } from "../ui.js";
import { useKeys } from "./layer.js";
import { useLive } from "./live.js";
import { strong, tint, useKit } from "./util.js";

interface ButtonItem {
  id: string;
  label: string;
}

export interface ButtonsProps {
  items: ButtonItem[];
  /** The highlighted button, the default one. */
  value: string;
  onChange(id: string): void;
  onSubmit(id: string): void;
  isActive?: boolean;
}

function Button({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  const k = useKit();
  const ref = useRef<DOMElement>(null);
  useClick(ref, onClick);
  return (
    <Box ref={ref} flexShrink={0}>
      <Text {...(on ? { ...tint(k.c.entry), ...strong(k) } : k.ink)}>
        {on ? `[ ${label} ]` : `  ${label}  `}
      </Text>
    </Box>
  );
}

export function Buttons({ items, value, onChange, onSubmit, isActive = true }: ButtonsProps) {
  const index = items.findIndex((i) => i.id === value);
  const live = useLive(index);
  const go = (to: number): void => {
    const n = items.length;
    const i = ((to % n) + n) % n;
    const next = items[i];
    if (next) {
      live.set(i);
      onChange(next.id);
    }
  };
  useKeys(
    (_input, key) => {
      if (items.length === 0) return;
      const at = live.get();
      if (key.rightArrow || (key.tab && !key.shift)) go(at + 1);
      else if (key.leftArrow || (key.tab && key.shift)) go(at - 1);
      else if (key.return && at >= 0) onSubmit(items[at]?.id ?? value);
    },
    { isActive },
  );
  // In a narrow window the buttons go onto more rows, each one whole.
  return (
    <Box flexWrap="wrap">
      {items.map((item, i) => (
        <Button
          key={item.id}
          label={item.label}
          on={i === index}
          onClick={() => {
            onChange(item.id);
            onSubmit(item.id);
          }}
        />
      ))}
    </Box>
  );
}
