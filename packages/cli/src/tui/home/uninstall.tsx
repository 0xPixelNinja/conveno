/**
 * Uninstall, once confirmed (home asks first in a dialog): the work in rows, then the app closes
 * with a goodbye.
 */
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import { type StepRow, Steps, useKeys, wrapWords } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import type { HomeDeps } from "./deps.js";
import { Keys, Lede, useRoom } from "./parts.js";
import { reasonOf } from "./util.js";

const GOODBYE = "Conveno is removed. Restart any open tools to finish.";
const EXIT_MS = 900;

export interface UninstallProps {
  deps: Pick<HomeDeps, "stopService" | "removeSetup">;
  /** Called once, before anything is changed: let go of the background service. */
  beforeRun?(): void | Promise<void>;
  /** Close the app and print this line. */
  onFinish(farewell: string): void;
}

type Phase = "working" | "done" | "failed";

export function UninstallScreen({ deps, beforeRun, onFinish }: UninstallProps) {
  const k = useKit();
  const room = useRoom();
  const [phase, setPhase] = useState<Phase>("working");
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

  // Runs once, when the screen opens.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
  });

  useEffect(() => {
    if (phase !== "done") return;
    const t = setTimeout(() => finish.current(GOODBYE), EXIT_MS);
    return () => clearTimeout(t);
  }, [phase]);

  const close = (): void =>
    finish.current(`${failure} Open Conveno again and choose Uninstall Conveno to try once more.`);
  useKeys((_input, key) => {
    if (phase === "done") finish.current(GOODBYE);
    else if (phase === "failed" && (key.return || key.escape)) close();
  });

  return (
    <Box flexDirection="column" width={room.width}>
      <Lede>{phase === "failed" ? "That did not finish" : "Removing Conveno"}</Lede>
      <Box marginTop={1}>
        <Steps rows={rows} width={room.width} />
      </Box>
      {phase === "failed" ? (
        <Box marginTop={1}>
          <Text wrap="wrap" color={k.c.error}>
            {wrapWords(failure ?? "", room.width)}
          </Text>
        </Box>
      ) : null}
      {phase === "done" ? (
        <Box marginTop={1}>
          <Text wrap="wrap" {...k.ink}>
            {wrapWords(GOODBYE, room.width)}
          </Text>
        </Box>
      ) : null}
      <Keys
        keys={phase === "failed" ? [{ k: "enter", label: "close", run: close }] : []}
        width={room.width}
      />
    </Box>
  );
}
