/** The menu (ctrl+p or /): a list you narrow by typing. */
import { Box, type DOMElement, Text, useInput } from "ink";
import { useRef, useState } from "react";
import { Frame } from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { TextBox, useClick } from "../ui.js";

export interface MenuItem {
  id: string;
  label: string;
}

export const MENU_ITEMS: MenuItem[] = [
  { id: "send", label: "Send a message" },
  { id: "lead", label: "Put someone in charge" },
  { id: "rename", label: "Rename" },
  { id: "remove", label: "Remove this session" },
  { id: "setup", label: "Set up tools" },
  { id: "workers", label: "Worker access" },
  { id: "models", label: "Worker models" },
  { id: "computers", label: "Other computers" },
  { id: "account", label: "Account" },
  { id: "uninstall", label: "Uninstall Conveno" },
  { id: "quit", label: "Quit" },
];

/**
 * Subsequence match. Higher is better; undefined means no match. Starts of words and runs of
 * letters score more, so "ren" finds "Rename" before "Put someone in charge".
 */
export function fuzzy(query: string, text: string): number | undefined {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (q === "") return 0;
  const t = text.toLowerCase();
  let score = 0;
  let from = 0;
  let run = 0;
  for (const ch of q) {
    const i = t.indexOf(ch, from);
    if (i < 0) return undefined;
    const startOfWord = i === 0 || t[i - 1] === " ";
    run = i === from ? run + 1 : 0;
    score += 1 + run * 2 + (startOfWord ? 4 : 0) - Math.min(i - from, 5) * 0.2;
    from = i + 1;
  }
  return score;
}

/** The items that match, best first; equal matches keep their order. */
export function filterMenu(items: readonly MenuItem[], query: string): MenuItem[] {
  return items
    .map((item, i) => ({ item, i, s: fuzzy(query, item.label) }))
    .filter((x): x is { item: MenuItem; i: number; s: number } => x.s !== undefined)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

function Row({ item, on, onPick }: { item: MenuItem; on: boolean; onPick(): void }) {
  const k = useKit();
  const ref = useRef<DOMElement>(null);
  useClick(ref, onPick);
  return (
    <Box ref={ref}>
      <Text {...(on ? { ...tint(k.c.entry), ...strong(k) } : k.ink)}>
        {`${on ? (k.ascii ? ">" : "›") : " "} ${item.label}`}
      </Text>
    </Box>
  );
}

export interface MenuProps {
  items?: MenuItem[];
  onPick(id: string): void;
  onClose(): void;
}

export function Menu({ items = MENU_ITEMS, onPick, onClose }: MenuProps) {
  const k = useKit();
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const shown = filterMenu(items, query);
  const at = Math.min(sel, Math.max(0, shown.length - 1));

  useInput((_input, key) => {
    if (key.upArrow) setSel(Math.max(0, at - 1));
    else if (key.downArrow) setSel(Math.min(shown.length - 1, at + 1));
  });
  const run = (item: MenuItem | undefined): void => {
    if (item) onPick(item.id);
  };

  return (
    <Frame
      title="What would you like to do?"
      keys={[
        { k: "↑↓", label: "move" },
        { k: "enter", label: "choose" },
        { k: "esc", label: "back" },
      ]}
    >
      <Box>
        <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
        <TextBox
          value={query}
          onChange={(v) => {
            setQuery(v);
            setSel(0);
          }}
          onSubmit={() => run(shown[at])}
          onCancel={onClose}
          placeholder="Type to narrow the list"
          focus
        />
      </Box>
      <Text> </Text>
      {shown.length === 0 ? (
        <Text {...k.quiet}>Nothing matches that.</Text>
      ) : (
        shown.map((item, i) => (
          <Row key={item.id} item={item} on={i === at} onPick={() => run(item)} />
        ))
      )}
    </Frame>
  );
}

/** The `?` list of every key. Any key closes it. */
export function Help({ onClose }: { onClose(): void }) {
  const k = useKit();
  useInput(() => onClose());
  const rows: [string, string][] = [
    ["↑ ↓ ← →", "move between your tools"],
    ["m or enter", "send a message to the one you picked"],
    ["l", "put it in charge"],
    ["r", "rename it"],
    ["x", "take it off the list"],
    ["f", "fix a tool that needs it"],
    ["ctrl+p or /", "the menu"],
    ["?", "this list"],
    ["q", "quit (your tools keep running)"],
  ];
  return (
    <Frame title="All the keys" keys={[{ k: "any key", label: "back" }]}>
      {rows.map(([key, what]) => (
        <Box key={key}>
          <Box width={14}>
            <Text {...strong(k)} {...k.ink}>
              {k.ascii ? key.replace("↑ ↓ ← →", "arrows") : key}
            </Text>
          </Box>
          <Text {...k.quiet}>{what}</Text>
        </Box>
      ))}
    </Frame>
  );
}
