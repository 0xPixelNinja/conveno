/**
 * The working list: one row per step. The marker says the state (a pulse while working, `✓` done,
 * `✗` failed, `·` waiting, `–` skipped), so colour is never the only signal. The note sits on the
 * right in the quiet colour; when it does not fit beside the label it goes under it, wrapped,
 * rather than being cut (a note can be the reason something failed).
 */

import { Box, Text } from "ink";
import { cut } from "../ui.js";
import { SpinnerCell } from "./spinner.js";
import { cellWidth, padCells, wrapRows } from "./text.js";
import { useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

type StepState = "waiting" | "working" | "done" | "failed" | "skipped";

export interface StepRow {
  id: string;
  label: string;
  state: StepState;
  note?: string;
}

export interface StepsProps {
  rows: StepRow[];
  /** Columns to fill. Defaults to the width the page provides. */
  width?: number;
}

/** Where each note goes in `full` columns. */
function noteRoom(rows: StepRow[], full: number) {
  const labelW = Math.max(0, ...rows.map((r) => cellWidth(r.label)));
  // Marker (2) + label + a gap of at least 2 + the note, right-aligned in `full` columns.
  const beside = Math.max(0, full - 2 - labelW - 2);
  return { labelW, beside, under: Math.max(0, full - 2) };
}

/** Rows the list takes at `width`, notes moved under their label included. */
export function stepsHeight(rows: StepRow[], width: number): number {
  const { beside } = noteRoom(rows, width);
  return rows.reduce(
    (n, r) =>
      n + 1 + (r.note && cellWidth(r.note) > beside ? wrapRows(r.note, width - 2).length : 0),
    0,
  );
}

export function Steps({ rows, width }: StepsProps) {
  const k = useKit();
  const inherited = useFrameWidth();
  const full = width ?? inherited;
  const { labelW, beside: noteW, under } = noteRoom(rows, full);
  const glyphs = k.ascii
    ? { done: "+", failed: "x", waiting: ".", skipped: "-" }
    : { done: "✓", failed: "✗", waiting: "·", skipped: "○" };

  return (
    <Box flexDirection="column">
      {rows.map((r) => {
        const marker =
          r.state === "working" ? (
            <SpinnerCell />
          ) : (
            <Text
              {...(r.state === "done"
                ? { color: k.c.ok }
                : r.state === "failed"
                  ? { color: k.c.error }
                  : k.quiet)}
            >
              {glyphs[r.state]}
            </Text>
          );
        const dim = r.state === "waiting" || r.state === "skipped";
        const below = r.note !== undefined && cellWidth(r.note) > noteW;
        return (
          <Box key={r.id} flexDirection="column">
            <Box>
              <Box width={2}>{marker}</Box>
              <Text wrap="truncate" {...(dim ? k.quiet : k.ink)}>
                {padCells(r.label, labelW)}
              </Text>
              {r.note && !below ? (
                <Text wrap="truncate" {...k.quiet}>
                  {(() => {
                    const note = cut(r.note, noteW, k.ascii);
                    return " ".repeat(Math.max(2, full - 2 - labelW - cellWidth(note))) + note;
                  })()}
                </Text>
              ) : null}
            </Box>
            {below && r.note
              ? wrapRows(r.note, under).map((row, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows of one note
                  <Text key={i} {...k.quiet}>{`  ${row}`}</Text>
                ))
              : null}
          </Box>
        );
      })}
    </Box>
  );
}
