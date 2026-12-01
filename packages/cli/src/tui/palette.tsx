/** The command palette and the all-keys help, drawn over the screen body. */
import { Box, type DOMElement, Text, useInput } from "ink";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { Command, KeyHint } from "./contract.js";
import { Card, Clickable, Ell, Label, plain, TextBox, useClick, useTheme, useWheel } from "./ui.js";

/**
 * Subsequence match. Higher is better; undefined means no match. Starts of words and runs of
 * letters score more, so "ses" finds "Go to Sessions" before "Pause everything".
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

export function filterCommands(cmds: Command[], query: string): Command[] {
  return cmds
    .map((c, i) => ({ c, i, s: fuzzy(query, c.label) }))
    .filter((x): x is { c: Command; i: number; s: number } => x.s !== undefined)
    .sort((a, b) => b.s - a.s || (a.c.rank ?? 50) - (b.c.rank ?? 50) || a.i - b.i)
    .map((x) => x.c);
}

export function Palette({
  commands,
  width,
  height,
  onClose,
}: {
  commands: Command[];
  width: number;
  height: number;
  onClose(): void;
}) {
  const { c, ascii } = useTheme();
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const shown = useMemo(() => filterCommands(commands, query), [commands, query]);
  const index = Math.min(sel, Math.max(0, shown.length - 1));
  const rowsMax = Math.max(1, height - 5);

  useInput((_input, key) => {
    if (key.upArrow) setSel(Math.max(0, index - 1));
    else if (key.downArrow) setSel(Math.min(shown.length - 1, index + 1));
  });

  const runCmd = (cmd: Command | undefined): void => {
    onClose();
    if (cmd) void Promise.resolve(cmd.run()).catch(() => undefined);
  };
  const run = (): void => runCmd(shown[index]);
  const list = useRef<DOMElement>(null);
  useWheel(list, (d) => setSel(Math.max(0, Math.min(shown.length - 1, index + d))));
  const inner = Math.max(10, width - 4);
  const start = Math.max(0, Math.min(index - rowsMax + 1, shown.length - rowsMax));
  const view = shown.slice(start, start + rowsMax);
  return (
    <Clickable onClick={() => undefined}>
      <Card {...(c.entry ? { accent: c.entry } : {})} fill width={width}>
        <TextBox
          value={query}
          onChange={(v) => {
            setQuery(v);
            setSel(0);
          }}
          onSubmit={run}
          onCancel={onClose}
          placeholder="Type to find something to do"
          focus
        />
        <Box ref={list} flexDirection="column" marginTop={1}>
          {view.length === 0 ? (
            <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>
              Nothing matches that.
            </Text>
          ) : (
            view.map((cmd) => {
              const on = cmd === shown[index];
              return (
                <PaletteRow key={cmd.id} onPick={() => runCmd(cmd)}>
                  <Text
                    {...(on
                      ? c.select
                        ? { backgroundColor: c.select, bold: true }
                        : { inverse: true }
                      : {})}
                  >
                    {on ? (ascii ? "> " : "› ") : "  "}
                    <Ell width={Math.max(4, inner - 12)}>{cmd.label}</Ell>
                  </Text>
                  <Box flexGrow={1} />
                  <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>
                    {plain(cmd.key ?? "", ascii)}
                  </Text>
                </PaletteRow>
              );
            })
          )}
        </Box>
        <Box marginTop={1}>
          <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>
            {plain("↑↓ move · ⏎ run · Esc close", ascii)}
          </Text>
        </Box>
      </Card>
    </Clickable>
  );
}

/** One palette row: a click selects it and runs it. */
function PaletteRow({ onPick, children }: { onPick(): void; children: ReactNode }) {
  const ref = useRef<DOMElement>(null);
  useClick(ref, (e) => {
    if (e.button === "left") onPick();
  });
  return <Box ref={ref}>{children}</Box>;
}

export function Help({
  screenTitle,
  screenKeys,
  width,
  onClose,
}: {
  screenTitle: string;
  screenKeys: KeyHint[];
  width: number;
  onClose(): void;
}) {
  const { c, ascii } = useTheme();
  useInput((input, key) => {
    if (key.escape || input === "?" || input === "q" || key.return) onClose();
  });
  const global: KeyHint[] = [
    { key: "1-4", label: "go to a screen" },
    { key: "/ or Ctrl+K", label: "find anything to do" },
    { key: "?", label: "this list" },
    { key: "Esc", label: "back" },
    { key: "q", label: "quit (sessions keep running)" },
    { key: "Ctrl+C", label: "quit now" },
  ];
  const row = (k: KeyHint) => (
    <Box key={`${k.key}-${k.label}`}>
      <Box width={14}>
        <Text bold {...(c.ink ? { color: c.ink } : {})}>
          {plain(k.key, ascii)}
        </Text>
      </Box>
      <Ell width={Math.max(8, width - 20)}>{plain(k.label, ascii)}</Ell>
    </Box>
  );
  return (
    <Clickable onClick={() => undefined}>
      <Card {...(c.entry ? { accent: c.entry } : {})} fill width={width}>
        <Label>Everywhere</Label>
        {global.map(row)}
        <Box marginTop={1}>
          <Label>{screenTitle}</Label>
        </Box>
        {screenKeys.length === 0 ? (
          <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>No other keys here.</Text>
        ) : (
          screenKeys.map(row)
        )}
        <Box marginTop={1}>
          <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>Esc or ? to close</Text>
        </Box>
      </Card>
    </Clickable>
  );
}
