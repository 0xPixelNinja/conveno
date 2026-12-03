/**
 * The working list: one row per step. The marker says the state (a pulse while working, `✓` done,
 * `✗` failed, `·` waiting, `–` skipped), so colour is never the only signal. The note sits on the
 * right in the quiet colour and is cut to fit.
 */

import { Box, Text } from "ink";
import { cut } from "../ui.js";
import { SpinnerCell } from "./spinner.js";
import { cellWidth } from "./text.js";
import { useKit } from "./util.js";
import { useFrameWidth } from "./width.js";

export type StepState = "waiting" | "working" | "done" | "failed" | "skipped";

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

export function Steps({ rows, width }: StepsProps) {
  const k = useKit();
  const inherited = useFrameWidth();
  const full = width ?? inherited;
  const labelW = Math.max(0, ...rows.map((r) => cellWidth(r.label)));
  const glyphs = k.ascii
    ? { done: "+", failed: "x", waiting: ".", skipped: "-" }
    : { done: "✓", failed: "✗", waiting: "·", skipped: "–" };
  // Marker (2) + label + a gap of at least 2 + the note, right-aligned in `full` columns.
  const noteW = Math.max(0, full - 2 - labelW - 2);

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
        return (
          <Box key={r.id}>
            <Box width={2}>{marker}</Box>
            <Text wrap="truncate" {...(dim ? k.quiet : k.ink)}>
              {r.label.padEnd(labelW)}
            </Text>
            {r.note && noteW > 0 ? (
              <Text wrap="truncate" {...k.quiet}>
                {(() => {
                  const note = cut(r.note, noteW, k.ascii);
                  return " ".repeat(Math.max(2, full - 2 - labelW - cellWidth(note))) + note;
                })()}
              </Text>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}
