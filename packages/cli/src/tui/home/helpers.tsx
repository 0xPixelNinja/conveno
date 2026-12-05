/** "Helper downloads": may Conveno fetch the small add-ons Claude Code and Codex need to run helpers. */
import { Box } from "ink";
import { useEffect, useState } from "react";
import type { AppActions } from "../contract.js";
import { useKeys } from "../kit/index.js";
import { Keys, Lead, type ListRow, PickList, Quiet, useRoom } from "./parts.js";

export interface HelperDownloadsProps {
  actions: Pick<AppActions, "getExtras" | "setHelpers">;
  onBack(): void;
  /** Called after the choice is saved, with it. */
  onSaved(on: boolean): void;
  onFailed(e: unknown): void;
}

const ROWS: ListRow[] = [
  { id: "on", label: "On", hint: "download it the first time a helper starts" },
  { id: "off", label: "Off", hint: "I will install it myself" },
];

export function HelperDownloadsScreen({
  actions,
  onBack,
  onSaved,
  onFailed,
}: HelperDownloadsProps) {
  const room = useRoom();
  const [focus, setFocus] = useState(1);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    void actions
      .getExtras()
      .then((e) => {
        if (live) setFocus(e.helpers ? 0 : 1);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [actions]);

  useKeys((_input, key) => {
    if (key.escape) onBack();
  });

  const choose = (i: number): void => {
    const on = ROWS[i]?.id === "on";
    void actions.setHelpers(on).then(() => onSaved(on), onFailed);
  };
  const esc = { k: "esc", label: "back", run: onBack };
  if (!loaded) {
    return (
      <Box flexDirection="column" width={room.width}>
        <Quiet>Reading your choice…</Quiet>
        <Keys keys={[esc]} width={room.width} />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={room.width}>
      <Lead>Let Conveno download what helpers need?</Lead>
      <Quiet>
        Claude Code and Codex need a small add-on to run as helpers. When this is on, Conveno
        downloads it the first time you start one. It needs Node.js.
      </Quiet>
      <Box marginTop={1}>
        <PickList
          rows={ROWS}
          selected={focus}
          width={room.width}
          height={Math.max(1, room.height - 8)}
          onSelect={setFocus}
          onActivate={choose}
        />
      </Box>
      <Keys
        keys={[
          { k: "↑↓", label: "move" },
          { k: "enter", label: "choose", run: () => choose(focus) },
          esc,
        ]}
        width={room.width}
      />
    </Box>
  );
}
