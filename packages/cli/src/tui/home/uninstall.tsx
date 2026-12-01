/** Uninstall: a plain confirm, then the work in rows, then the app closes with a goodbye. */
import { Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { Buttons, Frame, type StepRow, Steps } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import type { HomeDeps } from "./deps.js";
import { reasonOf } from "./util.js";

export const GOODBYE =
  "Conveno is removed from your AI tools. Restart any that are open so they let go of it. Bye!";
const EXIT_MS = 900;

export interface UninstallProps {
  deps: Pick<HomeDeps, "stopService" | "removeSetup">;
  /** Called once, before anything is changed: let go of the background service. */
  beforeRun?(): void | Promise<void>;
  onBack(): void;
  /** Close the app and print this line. */
  onFinish(farewell: string): void;
}

type Phase = "confirm" | "working" | "done" | "failed";

export function UninstallScreen({ deps, beforeRun, onBack, onFinish }: UninstallProps) {
  const k = useKit();
  const [phase, setPhase] = useState<Phase>("confirm");
  const [button, setButton] = useState("keep");
  const [rows, setRows] = useState<StepRow[]>([
    { id: "stop", label: "Stopping Conveno", state: "waiting" },
    { id: "remove", label: "Taking Conveno out of your AI tools", state: "waiting" },
  ]);
  const [failure, setFailure] = useState("");
  const finish = useRef(onFinish);
  finish.current = onFinish;

  const mark = (id: string, patch: Partial<StepRow>): void =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const run = async (): Promise<void> => {
    setPhase("working");
    let step = "stop";
    try {
      await beforeRun?.();
      mark("stop", { state: "working" });
      await deps.stopService();
      mark("stop", { state: "done" });
      step = "remove";
      mark("remove", { state: "working" });
      await deps.removeSetup();
      mark("remove", { state: "done" });
      setPhase("done");
    } catch (e) {
      const why = reasonOf(e, "Something went wrong.");
      mark(step, { state: "failed" });
      setFailure(why);
      setPhase("failed");
    }
  };

  useEffect(() => {
    if (phase !== "done") return;
    const t = setTimeout(() => finish.current(GOODBYE), EXIT_MS);
    return () => clearTimeout(t);
  }, [phase]);

  useInput((_input, key) => {
    if (phase === "confirm" && key.escape) onBack();
    else if (phase === "done") finish.current(GOODBYE);
    else if (phase === "failed" && (key.return || key.escape)) {
      finish.current(`${failure} Run conveno uninstall in a terminal to finish.`);
    }
  });

  if (phase === "confirm") {
    return (
      <Frame
        title="Remove Conveno?"
        keys={[
          { k: "←→", label: "move" },
          { k: "enter", label: "choose" },
          { k: "esc", label: "back" },
        ]}
      >
        <Text {...k.ink}>
          This removes Conveno from all your AI tools and stops it. Your tools keep working as
          before.
        </Text>
        <Text> </Text>
        <Buttons
          items={[
            { id: "keep", label: "Keep Conveno" },
            { id: "remove", label: "Remove it" },
          ]}
          value={button}
          onChange={setButton}
          onSubmit={(id) => (id === "remove" ? void run() : onBack())}
        />
      </Frame>
    );
  }
  return (
    <Frame
      title={phase === "failed" ? "That did not finish" : "Removing Conveno"}
      keys={phase === "failed" ? [{ k: "enter", label: "close" }] : []}
    >
      <Steps rows={rows} />
      <Text> </Text>
      {phase === "failed" ? <Text color={k.c.error}>{failure}</Text> : null}
      {phase === "done" ? <Text {...k.ink}>{GOODBYE}</Text> : null}
    </Frame>
  );
}
