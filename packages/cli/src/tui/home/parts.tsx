/**
 * Pieces the menu's screens share now that they open inside a dialog: the room they may fill, a
 * list of rows in the dialog style, the question line and the key bar at the bottom.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import {
  cellWidth,
  KeyBar,
  type KeyHint,
  padCells,
  useDialog,
  useDialogRoom,
  useKeys,
  wrapWords,
} from "../kit/index.js";
import { useLive } from "../kit/live.js";
import { strong, tint, useKit } from "../kit/util.js";
import { useViewport } from "../kit/viewport.js";
import { cut, ScrollList } from "../ui.js";

/**
 * Columns and rows a screen may fill: the inside of the dialog it is in. Drawn outside any dialog
 * (a test, or a caller that has not moved over yet) it takes the window less a border.
 */
export function useRoom(): { width: number; height: number } {
  const dialog = useDialog();
  const room = useDialogRoom();
  const { columns, rows } = useViewport();
  if (dialog.depth > 0) return room;
  return { width: Math.max(20, columns - 4), height: Math.max(5, rows - 2) };
}

export interface ListRow {
  id: string;
  label: string;
  /** Quiet text after the label. */
  hint?: string;
  /** Quiet text at the right end of the row. */
  note?: string;
  /** Greyed: it can be looked at but does nothing. */
  muted?: boolean;
}

export interface PickListProps {
  rows: ListRow[];
  selected: number;
  width: number;
  /** Rows the list may use, "N more" lines included. */
  height: number;
  onSelect(index: number): void;
  /** Enter, a click on the selected row or a double-click. */
  onActivate?(index: number): void;
  /** `j` and `k` move as well as the arrows. Default true. */
  vim?: boolean;
  isActive?: boolean;
}

/**
 * A list in the dialog style: `›` and the entry colour on the selected row, labels lined up, the
 * hint and the note quiet. `↑↓` (and `j k`) move, enter activates; a click selects a row, a click
 * on the selected row activates it, the wheel moves the selection.
 */
export function PickList({
  rows,
  selected,
  width,
  height,
  onSelect,
  onActivate,
  vim = true,
  isActive = true,
}: PickListProps) {
  const k = useKit();
  const last = rows.length - 1;
  const at = Math.max(0, Math.min(selected, last));
  // Several keys can arrive before a render: step from where the last key left the selection.
  const live = useLive(at);
  const go = (to: number): void => {
    live.set(to);
    onSelect(to);
  };
  useKeys(
    (input, key) => {
      if (rows.length === 0) return;
      const now = live.get();
      if (key.downArrow || (vim && input === "j")) go(Math.min(last, now + 1));
      else if (key.upArrow || (vim && input === "k")) go(Math.max(0, now - 1));
      else if (key.return) onActivate?.(now);
    },
    { isActive },
  );
  const pointer = k.ascii ? ">" : "›";
  const labelW = Math.min(
    Math.max(8, Math.floor((width - 2) * 0.6)),
    Math.max(0, ...rows.map((r) => cellWidth(r.label))),
  );
  return (
    <ScrollList
      items={rows}
      selected={at}
      height={height}
      keyOf={(r) => `:${r.id}`}
      onSelect={onSelect}
      {...(onActivate ? { onActivate } : {})}
      isActive={isActive}
      renderItem={(r, on) => {
        // A row without a hint has no column to line up with, so its label may take the room the
        // hint would have used. Otherwise long lines, such as Check setup's, are cut early.
        const lw = r.hint
          ? labelW
          : Math.max(
              labelW,
              Math.min(cellWidth(r.label), width - 2 - (r.note ? cellWidth(r.note) + 2 : 0)),
            );
        const room = Math.max(0, width - 2 - lw);
        const note = r.note ? cut(r.note, Math.max(0, room - 2), k.ascii) : "";
        const noteW = note ? cellWidth(note) + 2 : 0;
        const hint = r.hint ? cut(`  ${r.hint}`, Math.max(0, room - noteW), k.ascii) : "";
        const gap = Math.max(0, room - cellWidth(hint) - cellWidth(note));
        return (
          <Box width={width} {...(on && k.c.select ? { backgroundColor: k.c.select } : {})}>
            <Text wrap="truncate">
              <Text {...tint(k.c.entry)}>{on ? `${pointer} ` : "  "}</Text>
              <Text {...(r.muted ? k.quiet : on ? { ...tint(k.c.entry), ...strong(k) } : k.ink)}>
                {padCells(r.label, lw, { ascii: k.ascii })}
              </Text>
              <Text {...k.quiet}>{`${hint}${" ".repeat(gap)}${note}`}</Text>
            </Text>
          </Box>
        );
      }}
    />
  );
}

/** The bold line a step opens with: the question it asks or what it is doing. */
export function Lead({ children }: { children: ReactNode }) {
  const k = useKit();
  const room = useDialogRoom();
  return (
    <Text wrap="wrap" {...strong(k)} {...k.ink}>
      {typeof children === "string" ? wrapWords(children, room.width) : children}
    </Text>
  );
}

/** A quiet line or two under the lead. */
export function Quiet({ children }: { children: ReactNode }) {
  const k = useKit();
  const room = useDialogRoom();
  return (
    <Text wrap="wrap" {...k.quiet}>
      {typeof children === "string" ? wrapWords(children, room.width) : children}
    </Text>
  );
}

/** The key bar at the bottom of a screen, a blank row above it. Give keys a `run` to click. */
export function Keys({ keys, width }: { keys: KeyHint[]; width: number }) {
  if (keys.length === 0) return null;
  return (
    <Box marginTop={1}>
      <KeyBar keys={keys} width={width} />
    </Box>
  );
}
