/**
 * What a helper last answered, whole, as a dialog over home (enter on a helper's row). `↑↓`,
 * PgUp/PgDn and the wheel scroll it, m messages the helper, Esc closes it.
 */
import type { TurnOutcome } from "@conveno/protocol";
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import type { HelperAnswer, Store } from "../contract.js";
import { KeyBar, type KeyHint, useDialogRoom, useKeys, wrapRows } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import { plain, ScrollView, type ScrollViewHandle } from "../ui.js";
import { useStoreState } from "./hooks.js";
import { clock } from "./util.js";

const KEYS: KeyHint[] = [
  { k: "↑↓", label: "scroll" },
  { k: "m", label: "message", priority: 2 },
  { k: "esc", label: "close", priority: 1 },
];

const OUTCOME_TEXT: Record<TurnOutcome, string> = {
  completed: "Finished",
  interrupted: "Stopped before it finished",
  failed: "Stopped by an error",
  refused: "The tool would not answer",
  max_tokens: "Stopped when it ran out of room",
};

export function AnswerDialog({
  store,
  id,
  onMessage,
}: {
  store: Store;
  id: string;
  onMessage(): void;
}) {
  const k = useKit();
  const room = useDialogRoom();
  const view = useRef<ScrollViewHandle>(null);
  const model = useStoreState(store).sessions.find((x) => x.id === id)?.model;
  const [answer, setAnswer] = useState<HelperAnswer | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    store.actions.lastAnswer(id).then(
      (a) => {
        if (!live) return;
        setAnswer(a);
        setLoaded(true);
      },
      () => {
        if (!live) return;
        setFailed(true);
        setLoaded(true);
      },
    );
    return () => {
      live = false;
    };
  }, [store, id]);
  useKeys((input, key) => {
    if (key.upArrow) view.current?.scrollBy(-1);
    else if (key.downArrow) view.current?.scrollBy(1);
    else if (input === "m") onMessage();
  });
  const text = answer?.text.trim() ?? "";
  const lines = wrapRows(plain(text, k.ascii), Math.max(1, room.width)).map((row, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines of one answer
    <Text key={i} wrap="truncate" {...k.ink}>
      {row}
    </Text>
  ));
  const note = failed
    ? "Conveno could not read its answer."
    : !loaded
      ? "Reading its answer…"
      : !answer
        ? "It has not answered yet."
        : text === ""
          ? "It finished without text to show."
          : "";
  const when = answer
    ? `${OUTCOME_TEXT[answer.outcome]} · ${clock(Date.parse(answer.at))}${model ? ` · ${model}` : ""}`
    : (model ?? "");
  const h = Math.max(1, room.height - (when ? 4 : 2));
  return (
    <Box flexDirection="column" width={room.width}>
      {when ? (
        <Text wrap="truncate" {...k.quiet}>
          {when}
        </Text>
      ) : null}
      {when ? <Text> </Text> : null}
      {note ? (
        <Text wrap="truncate" {...k.quiet}>
          {note}
        </Text>
      ) : (
        <ScrollView
          lines={lines}
          height={Math.min(h, Math.max(1, lines.length))}
          handleRef={view}
        />
      )}
      <Box marginTop={1}>
        <KeyBar keys={KEYS} width={room.width} />
      </Box>
    </Box>
  );
}
