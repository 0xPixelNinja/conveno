/** Fixing the tools that need it, one row each. */
import { Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import type { AppActions } from "../contract.js";
import { Frame, type StepRow, Steps } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import { type Problem, reasonOf } from "./util.js";

export interface FixProps {
  problems: Problem[];
  actions: Pick<AppActions, "applyFix">;
  onBack(): void;
}

export function FixScreen({ problems, actions, onBack }: FixProps) {
  const k = useKit();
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

  useInput((_input, key) => {
    if (finished && (key.return || key.escape)) onBack();
  });

  const failed = rows.some((r) => r.state === "failed");
  return (
    <Frame title="Fixing things" keys={finished ? [{ k: "enter", label: "back" }] : []}>
      <Steps rows={rows} />
      <Text> </Text>
      {finished ? (
        <Text {...(failed ? { color: k.c.warn } : { color: k.c.ok })}>
          {failed
            ? "Some things could not be fixed. Close the tool and try again."
            : "All fixed. Restart a tool that is open so it picks this up."}
        </Text>
      ) : null}
    </Frame>
  );
}
