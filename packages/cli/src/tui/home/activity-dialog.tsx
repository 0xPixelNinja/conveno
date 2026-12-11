/**
 * The whole activity log as a dialog over home (`a`): newest last, following new lines until you
 * scroll up. `↑↓`, PgUp/PgDn and the wheel scroll it, Esc closes it.
 */
import { Box, Text } from "ink";
import { useRef } from "react";
import type { Store } from "../contract.js";
import { cutCells, KeyBar, type KeyHint, useDialogRoom, useKeys, wrapRows } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import { plain, ScrollView, type ScrollViewHandle } from "../ui.js";
import { useStoreState } from "./hooks.js";
import { clock } from "./util.js";

const KEYS: KeyHint[] = [
  { k: "↑↓", label: "scroll" },
  { k: "esc", label: "close", priority: 1 },
];

export function ActivityDialog({ store }: { store: Store }) {
  const k = useKit();
  const { activity } = useStoreState(store);
  const room = useDialogRoom();
  const view = useRef<ScrollViewHandle>(null);
  useKeys((_input, key) => {
    if (key.upArrow) view.current?.scrollBy(-1);
    else if (key.downArrow) view.current?.scrollBy(1);
  });
  // The whole log is where a line cut on home reads in full: each entry wraps, under its time.
  const lines = activity.flatMap((e) => {
    const time = `${clock(e.at)}  `;
    const pad = " ".repeat(time.length);
    return wrapRows(plain(e.text, k.ascii), Math.max(1, room.width - time.length)).map((row, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: rows of one entry, in order
      <Text key={`${e.id}:${i}`} wrap="truncate" {...k.quiet}>
        {`${i === 0 ? time : pad}${row}`}
      </Text>
    ));
  });
  // The key bar and the blank row above it.
  const h = Math.max(1, Math.min(lines.length, room.height - 2));
  return (
    <Box flexDirection="column" width={room.width}>
      {lines.length === 0 ? (
        <Text wrap="truncate" {...k.quiet}>
          {cutCells("Messages between your tools show up here.", room.width, k.ascii)}
        </Text>
      ) : (
        <ScrollView lines={lines} height={h} stickToBottom handleRef={view} />
      )}
      <Box marginTop={1}>
        <KeyBar keys={KEYS} width={room.width} />
      </Box>
    </Box>
  );
}
