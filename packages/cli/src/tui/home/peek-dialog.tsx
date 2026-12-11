/**
 * The detail of one session as a dialog over home (space, when the detail is not docked): `↑↓`
 * move to the session above or below, as on home, enter messages it, space or Esc closes it.
 */
import { Box, Text } from "ink";
import type { Store } from "../contract.js";
import { KeyBar, type KeyHint, useDialog, useDialogRoom, useKeys } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import { useHelperAnswer, useStoreState } from "./hooks.js";
import { DetailBody } from "./sessions.js";

const KEYS: KeyHint[] = [
  { k: "↑↓", label: "move" },
  { k: "enter", label: "message" },
  { k: "esc", label: "close", priority: 1 },
];

export function PeekDialog({
  store,
  id,
  onMove,
  onMessage,
}: {
  store: Store;
  id: string;
  /** Show the session `by` rows down (up when negative). */
  onMove(by: number): void;
  onMessage(): void;
}) {
  const k = useKit();
  const dialog = useDialog();
  const room = useDialogRoom();
  const { sessions, activity } = useStoreState(store);
  const session = sessions.find((s) => s.id === id);
  const answer = useHelperAnswer(store, session);
  useKeys((input, key) => {
    if (key.upArrow) onMove(-1);
    else if (key.downArrow) onMove(1);
    else if (key.return) onMessage();
    else if (input === " ") dialog.pop();
  });
  return (
    <Box flexDirection="column" width={room.width}>
      {/* The key bar and the blank row above it keep their rows. */}
      {session ? (
        <DetailBody
          session={session}
          answer={answer}
          all={sessions}
          activity={activity}
          width={room.width}
          height={Math.max(1, room.height - 2)}
        />
      ) : (
        <Text {...k.quiet}>That session is gone.</Text>
      )}
      <Box marginTop={1}>
        <KeyBar keys={KEYS} width={room.width} />
      </Box>
    </Box>
  );
}
