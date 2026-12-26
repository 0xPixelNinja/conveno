/**
 * A list to pick from. Keys: up/down or j/k move, space toggles (multi) or picks (single), enter
 * submits. A click on a row does the same as moving there and pressing space (multi) or enter
 * (single). The row with focus has a `›` in front and its label in the entry colour.
 */

import { Box, type DOMElement, Text } from "ink";
import { useRef, useState } from "react";
import { cut, useClick } from "../ui.js";
import { useKeys } from "./layer.js";
import { useLive } from "./live.js";
import { cellWidth, wrapRows } from "./text.js";
import { strong, tint, useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

export interface ChoiceItem {
  id: string;
  label: string;
  hint?: string;
  /** More words `DialogSelect` matches when you type. Never shown. */
  keywords?: string;
  disabled?: boolean;
  /**
   * A quiet heading for a run of rows (`DialogSelect`): it sits in a column left of the first row
   * of the run, so a heading costs no row and is never selectable.
   */
  group?: string;
}

export interface ChoicesProps {
  items: ChoiceItem[];
  /** Several can be picked. Rows get a checkbox, `[x]` ticked and `[ ]` not, the same with or without Unicode. */
  multi?: boolean;
  /** The picked ids. Single mode holds zero or one. */
  value: string[];
  onChange(value: string[]): void;
  /** Enter. Single mode passes the focused item as the value. */
  onSubmit(value: string[]): void;
  /** Controlled focus. Without it the list keeps its own. */
  focusIndex?: number;
  onFocusChange?(index: number): void;
  /** Turn off the keys (another box has focus). The mouse still works. */
  isActive?: boolean;
  /** Draw the focus marker. False while another part of the card has the focus. Default true. */
  showFocus?: boolean;
  width?: number;
}

function ChoiceRow({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  const ref = useRef<DOMElement>(null);
  useClick(ref, onClick);
  return <Box ref={ref}>{children}</Box>;
}

/** Narrower than this, a hint that needs more than one row goes under its label instead. */
const MIN_HINT = 16;

/**
 * Where each row's hint goes in `full` cells: beside the label (wrapped in the room left) or, in a
 * narrow window, under it. A hint is never cut: it explains the choice.
 */
function hintLayout(items: ChoiceItem[], full: number, multi: boolean) {
  const room = Math.max(0, full - 2 - (multi ? 4 : 0));
  const labelW = Math.min(room, Math.max(0, ...items.map((i) => cellWidth(i.label))));
  const besideW = room - labelW - 2;
  const indent = 2 + (multi ? 4 : 0) + 2;
  const fits = items.every((i) => !i.hint || cellWidth(i.hint) <= besideW);
  const under = !fits && besideW < MIN_HINT;
  const hintW = under ? Math.max(1, full - indent) : besideW;
  return { room, labelW, under, hintW, indent };
}

/**
 * Rows the list takes at `width`, hints included. With the hints under their labels only the
 * focused row shows its hint, so the list stays short: room for the longest one is kept.
 */
export function choiceRows(items: ChoiceItem[], width: number, multi = false): number {
  const l = hintLayout(items, width, multi);
  if (l.under) {
    return (
      items.length +
      Math.max(0, ...items.map((i) => (i.hint ? wrapRows(i.hint, l.hintW).length : 0)))
    );
  }
  return items.reduce((n, i) => n + (i.hint ? wrapRows(i.hint, l.hintW).length : 1), 0);
}

/** The next enabled index from `from` in `dir`, staying put when there is none. */
function step(items: ChoiceItem[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
    if (!items[i]?.disabled) return i;
  }
  return from;
}

export function Choices({
  items,
  multi = false,
  value,
  onChange,
  onSubmit,
  focusIndex,
  onFocusChange,
  isActive = true,
  showFocus = true,
  width,
}: ChoicesProps) {
  const k = useKit();
  const inherited = useFrameWidth();
  const full = width ?? inherited;
  const firstOpen = Math.max(
    0,
    items.findIndex((i) => !i.disabled),
  );
  const [own, setOwn] = useState(firstOpen);
  const focus = Math.min(focusIndex ?? own, Math.max(0, items.length - 1));
  // Several keys can arrive before a render: keep the focus and the picks as the last key left them.
  const liveFocus = useLive(focus);
  const liveValue = useLive(value);
  const move = (i: number): void => {
    liveFocus.set(i);
    setOwn(i);
    onFocusChange?.(i);
  };
  const change = (next: string[]): void => {
    liveValue.set(next);
    onChange(next);
  };

  const toggle = (i: number): void => {
    const item = items[i];
    if (!item || item.disabled) return;
    if (multi) {
      const now = liveValue.get();
      change(now.includes(item.id) ? now.filter((v) => v !== item.id) : [...now, item.id]);
    } else {
      change([item.id]);
    }
  };
  const submit = (i: number): void => {
    const item = items[i];
    if (!item || item.disabled) return;
    if (multi) {
      onSubmit(liveValue.get());
      return;
    }
    change([item.id]);
    onSubmit([item.id]);
  };

  useKeys(
    (input, key) => {
      const at = liveFocus.get();
      if (key.downArrow || input === "j") move(step(items, at, 1));
      else if (key.upArrow || input === "k") move(step(items, at, -1));
      else if (input === " ") toggle(at);
      else if (key.return) submit(at);
    },
    { isActive },
  );

  // Plain brackets read clearly in every terminal and font, so there is no Unicode variant.
  const mark = multi ? { on: "[x]", off: "[ ]", no: "[-]" } : undefined;
  const pointer = k.ascii ? ">" : "›";
  const layout = hintLayout(items, full, multi);
  const { labelW } = layout;

  return (
    <Box flexDirection="column">
      {items.map((item, i) => {
        const focused = showFocus && i === focus && !item.disabled;
        const picked = value.includes(item.id);
        const cursor = focused ? pointer : " ";
        const label = cut(item.label, labelW, k.ascii);
        const hintRows = item.hint ? wrapRows(item.hint, layout.hintW) : [];
        const labelProps = item.disabled
          ? tint(k.c.quiet)
          : focused
            ? { ...tint(k.c.entry), ...strong(k) }
            : !multi && picked
              ? { ...tint(k.c.ink), ...strong(k) }
              : tint(k.c.ink);
        return (
          <ChoiceRow
            key={item.id}
            onClick={() => {
              if (item.disabled) return;
              move(i);
              if (multi) toggle(i);
              else submit(i);
            }}
          >
            <Box flexDirection="column">
              <Box>
                <Text wrap="truncate">
                  <Text {...(focused ? tint(k.c.entry) : k.quiet)}>{`${cursor} `}</Text>
                  {mark ? (
                    <Text
                      {...(item.disabled
                        ? k.quiet
                        : picked
                          ? { ...tint(k.c.entry), ...strong(k) }
                          : k.quiet)}
                    >
                      {`${item.disabled ? mark.no : picked ? mark.on : mark.off} `}
                    </Text>
                  ) : null}
                  <Text {...labelProps}>
                    {label + " ".repeat(Math.max(0, labelW - cellWidth(label)))}
                  </Text>
                  {hintRows.length > 0 && !layout.under ? <Text>{"  "}</Text> : null}
                </Text>
                {hintRows.length > 0 && !layout.under ? (
                  <Box flexDirection="column">
                    {hintRows.map((h, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: rows of one hint
                      <Text key={j} {...k.quiet}>
                        {h}
                      </Text>
                    ))}
                  </Box>
                ) : null}
              </Box>
              {layout.under && i === focus
                ? hintRows.map((h, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: rows of one hint
                    <Text key={j} {...k.quiet}>{`${" ".repeat(layout.indent)}${h}`}</Text>
                  ))
                : null}
            </Box>
          </ChoiceRow>
        );
      })}
    </Box>
  );
}
