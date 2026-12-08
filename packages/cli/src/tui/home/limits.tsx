/** "Limits": how much the sessions may do by themselves before Conveno pauses them. */
import { Box } from "ink";
import { useEffect, useState } from "react";
import {
  AUTO_HOPS_CHOICES,
  AUTO_TURNS_CHOICES,
  type AutoHops,
  type AutoTurns,
  type LimitsChoice,
  limitText,
} from "../../limits.js";
import type { AppActions } from "../contract.js";
import { useKeys } from "../kit/index.js";
import { Keys, Lead, type ListRow, PickList, Quiet, useRoom } from "./parts.js";

export interface LimitsProps {
  actions: Pick<AppActions, "getLimits" | "setLimits">;
  onBack(): void;
  /** Called after the choice is saved, with it. */
  onSaved(choice: LimitsChoice): void;
  onFailed(e: unknown): void;
}

type Phase = "turns" | "hops";

const DEFAULT_TURNS: AutoTurns = 300;
const DEFAULT_HOPS: AutoHops = 100;

const rowsOf = (choices: readonly number[], fallback: number): ListRow[] =>
  choices.map((n) => ({
    id: String(n),
    label: limitText(n),
    ...(n === fallback ? { note: "usual" } : {}),
  }));

export function LimitsScreen({ actions, onBack, onSaved, onFailed }: LimitsProps) {
  const room = useRoom();
  const [phase, setPhase] = useState<Phase>("turns");
  const [turns, setTurns] = useState<AutoTurns>(DEFAULT_TURNS);
  const [hops, setHops] = useState<AutoHops>(DEFAULT_HOPS);
  const [focus, setFocus] = useState(() => Math.max(0, AUTO_TURNS_CHOICES.indexOf(DEFAULT_TURNS)));
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    void actions
      .getLimits()
      .then((c) => {
        if (!live) return;
        setTurns(c.turns);
        setHops(c.hops);
        setFocus(Math.max(0, AUTO_TURNS_CHOICES.indexOf(c.turns)));
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [actions]);

  const back = (): void => {
    if (phase === "hops") go("turns", turns);
    else onBack();
  };
  useKeys((_input, key) => {
    if (key.escape) back();
  });

  function go(next: Phase, current: number): void {
    const choices: readonly number[] = next === "turns" ? AUTO_TURNS_CHOICES : AUTO_HOPS_CHOICES;
    setFocus(Math.max(0, choices.indexOf(current)));
    setPhase(next);
  }

  const esc = { k: "esc", label: "back", run: back };
  if (!loaded) {
    return (
      <Box flexDirection="column" width={room.width}>
        <Quiet>Reading your choice…</Quiet>
        <Keys keys={[esc]} width={room.width} />
      </Box>
    );
  }

  const isTurns = phase === "turns";
  const rows = isTurns
    ? rowsOf(AUTO_TURNS_CHOICES, DEFAULT_TURNS)
    : rowsOf(AUTO_HOPS_CHOICES, DEFAULT_HOPS);
  const at = Math.min(focus, rows.length - 1);
  const choose = (i: number): void => {
    const row = rows[i];
    if (!row) return;
    const n = Number(row.id);
    if (isTurns) {
      const next = AUTO_TURNS_CHOICES.find((c) => c === n) ?? turns;
      setTurns(next);
      go("hops", hops);
    } else {
      const next = AUTO_HOPS_CHOICES.find((c) => c === n) ?? hops;
      setHops(next);
      const choice = { turns, hops: next };
      void actions.setLimits(choice).then(() => onSaved(choice), onFailed);
    }
  };
  return (
    <Box flexDirection="column" width={room.width}>
      <Lead>
        {isTurns ? "Turns a session may start by itself, an hour" : "Back and forth in a row"}
      </Lead>
      <Quiet>
        {isTurns
          ? "The lead and helpers wake each other. A session pauses at this."
          : "Sessions answering each other, with nobody typing. Pauses at this."}
      </Quiet>
      <Box marginTop={1}>
        <PickList
          key={phase}
          rows={rows}
          selected={at}
          width={room.width}
          height={Math.max(1, room.height - 5)}
          onSelect={setFocus}
          onActivate={choose}
        />
      </Box>
      <Keys
        keys={[
          { k: "↑↓", label: "move" },
          { k: "enter", label: isTurns ? "next" : "save", run: () => choose(at) },
          esc,
        ]}
        width={room.width}
      />
    </Box>
  );
}
