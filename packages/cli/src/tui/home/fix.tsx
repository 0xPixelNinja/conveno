/** Fixing the tools that need it, one row each. */
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import type { AppActions } from "../contract.js";
import { type StepRow, Steps, useKeys, wrapWords } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import { Keys, Quiet, useRoom } from "./parts.js";
import { type Problem, reasonOf } from "./util.js";

export interface FixProps {
  problems: Problem[];
  actions: Pick<AppActions, "applyFix">;
  onBack(): void;
}

export function FixScreen({ problems, actions, onBack }: FixProps) {
  const k = useKit();
  const room = useRoom();
  const [rows, setRows] = useState<StepRow[]>(() =>
    problems.map((p) => ({ id: p.fixId, label: p.label, state: "waiting" as const })),
  );
  const [finished, setFinished] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const mark = (id: string, patch: Partial<StepRow>): void =>
      setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    void (async () => {
      for (const p of problems) {
        mark(p.fixId, { state: "working" });
        try {
          await actions.applyFix(p.fixId);
          mark(p.fixId, { state: "done", note: "fixed" });
        } catch (e) {
          mark(p.fixId, { state: "failed", note: reasonOf(e, "couldn't fix it") });
        }
      }
      setFinished(true);
    })();
  }, [problems, actions]);

  useKeys((_input, key) => {
    if (finished && (key.return || key.escape)) onBack();
  });

  const failed = rows.some((r) => r.state === "failed");
  return (
    <Box flexDirection="column" width={room.width}>
      <Quiet>Fixing things in your tools, one at a time.</Quiet>
      <Box marginTop={1}>
        <Steps rows={rows} width={room.width} />
      </Box>
      {finished ? (
        <Box marginTop={1}>
          <Text wrap="wrap" {...(failed ? { color: k.c.warn } : { color: k.c.ok })}>
            {wrapWords(
              failed
                ? "Some fixes failed. Close the tool and try again."
                : "All fixed. Restart open tools to apply it.",
              room.width,
            )}
          </Text>
        </Box>
      ) : null}
      <Keys
        keys={finished ? [{ k: "enter", label: "back", run: onBack }] : []}
        width={room.width}
      />
    </Box>
  );
}
