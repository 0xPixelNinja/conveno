/**
 * Draws every kit component once, as plain frames on stdout, for screenshots.
 *
 *   pnpm --filter @conveno/cli kit-preview            colour, Unicode
 *   pnpm --filter @conveno/cli kit-preview -- --ascii the ASCII fallback
 *   pnpm --filter @conveno/cli kit-preview -- --plain no colour
 *
 * Colour needs a terminal that supports it: run with FORCE_COLOR=3 when piping to a recorder.
 */

import { Box, renderToString, Text } from "ink";
import type { ReactNode } from "react";
import { Kit } from "../src/tui/kit/harness.js";
import {
  type Breakpoint,
  Buttons,
  boxInner,
  breakpointOf,
  budgetRows,
  Choices,
  type Column,
  Detail,
  DialogConfirm,
  detailModeFor,
  detailWidth,
  Frame,
  flattenTree,
  HeaderBar,
  KeyBar,
  Mark,
  Overlay,
  Panel,
  Spinner,
  Steps,
  Table,
  TitledBox,
  Toast,
  treePrefix,
  Wire,
} from "../src/tui/kit/index.js";
import { createManualTicker } from "../src/tui/kit/ticker.js";

const args = new Set(process.argv.slice(2));
const ascii = args.has("--ascii");
const colour = !args.has("--plain");
const columns = 80;

function show(
  title: string,
  node: ReactNode,
  opts: { motion?: boolean; at?: number; columns?: number } = {},
): void {
  const ticker = createManualTicker(opts.at ?? 0);
  const tree = (
    <Kit ascii={ascii} colour={colour} motion={opts.motion ?? false} ticker={ticker}>
      {node}
    </Kit>
  );
  const rule = ascii ? "-" : "─";
  process.stdout.write(
    `\n${rule.repeat(3)} ${title} ${rule.repeat(Math.max(0, 60 - title.length))}\n\n`,
  );
  process.stdout.write(`${renderToString(tree, { columns: opts.columns ?? columns })}\n`);
}

const keys = [
  { k: "space", label: "pick" },
  { k: "enter", label: "next" },
  { k: "esc", label: "back" },
];
const tools = [
  { id: "claude", label: "Claude Code", hint: "on this computer" },
  { id: "codex", label: "Codex", hint: "needs an update" },
  { id: "grok", label: "Grok Build", hint: "not installed · I can install it" },
  { id: "opencode", label: "OpenCode", hint: "already connected", disabled: true },
];

show("Mark (large)", <Mark />);
show("Mark (large, first frame of the animation)", <Mark animate />, { motion: true });
show("Mark (small)", <Mark size="small" />);
show(
  "Wire",
  <Box flexDirection="column">
    <Wire length={24} direction="right" />
    <Wire length={24} direction="right" dotAt={9} />
    <Wire length={24} direction="right" from="down" to="up" />
    <Box marginTop={1}>
      <Wire length={4} direction="down" from="right" to="right" dotAt={2} />
    </Box>
  </Box>,
);
show("Spinner", <Spinner label="Setting things up" />);
show("Spinner (moving, frame 2)", <Spinner label="Setting things up" />, { motion: true, at: 2 });
show(
  "Steps",
  <Steps
    width={60}
    rows={[
      { id: "a", label: "Claude Code", state: "done", note: "connected" },
      { id: "b", label: "Codex", state: "working", note: "writing its settings" },
      { id: "c", label: "Antigravity", state: "failed", note: "settings file is locked" },
      { id: "d", label: "OpenCode", state: "waiting" },
      { id: "e", label: "Grok Build", state: "skipped", note: "skipped" },
    ]}
  />,
);
show(
  "Choices (multi)",
  <Choices
    items={tools}
    multi
    value={["claude"]}
    onChange={() => {}}
    onSubmit={() => {}}
    width={60}
  />,
);
show(
  "Choices (single)",
  <Choices
    items={tools.slice(0, 3)}
    value={["codex"]}
    focusIndex={1}
    onChange={() => {}}
    onSubmit={() => {}}
    width={60}
  />,
);
show(
  "Buttons",
  <Buttons
    items={[
      { id: "go", label: "Let's set it up" },
      { id: "no", label: "Not now" },
    ]}
    value="go"
    onChange={() => {}}
    onSubmit={() => {}}
  />,
);
show(
  "Panel",
  <Box flexDirection="column">
    <Panel title="Claude Code" accent width={34}>
      <Text>working</Text>
    </Panel>
    <Panel title="Codex" width={34}>
      <Text>idle</Text>
    </Panel>
  </Box>,
);
show("KeyBar", <KeyBar keys={keys} width={60} />);
show(
  "Toast",
  <Box flexDirection="column">
    <Toast text="Codex is connected" tone="ok" width={60} />
    <Toast text="Codex needs a quick fix" tone="warn" width={60} />
    <Toast text="Couldn't connect Grok Build" tone="error" width={60} />
    <Toast text="Sessions keep running" tone="info" width={60} />
  </Box>,
);
show(
  "Frame",
  <Frame title="Which AI tools do you use?" subtitle="Pick as many as you like." keys={keys}>
    <Choices
      items={tools.slice(0, 3)}
      multi
      value={["claude", "codex"]}
      onChange={() => {}}
      onSubmit={() => {}}
    />
  </Frame>,
);

/* ---------- the full-screen pieces, at several widths ---------- */

interface Demo {
  id: string;
  parent?: string;
  glyph: string;
  name: string;
  state: string;
  model: string;
  age: string;
}
const demo: Demo[] = [
  {
    id: "1",
    glyph: "●",
    name: "Claude Code boss",
    state: "working · reviewing api/auth",
    model: "sonnet · high",
    age: "42m",
  },
  {
    id: "2",
    parent: "1",
    glyph: "◉",
    name: "Codex api-fix",
    state: "waiting for permission: pnpm test --filter api",
    model: "gpt-5 · high",
    age: "31m",
  },
  {
    id: "3",
    parent: "2",
    glyph: "●",
    name: "Claude Code job-7",
    state: "working",
    model: "haiku",
    age: "9m",
  },
  {
    id: "4",
    parent: "2",
    glyph: "○",
    name: "OpenCode 日本語",
    state: "idle",
    model: "kimi-k2",
    age: "8m",
  },
  {
    id: "5",
    parent: "1",
    glyph: "x",
    name: "Antigravity web-1",
    state: "denied: rm -rf dist",
    model: "gemini-3",
    age: "20m",
  },
  {
    id: "6",
    glyph: "○",
    name: "Grok Build docs",
    state: "waking up · 1 unread",
    model: "grok-4",
    age: "55m",
  },
];

function page(cols: number, rowsTotal: number, bp: Breakpoint): ReactNode {
  const flat = flattenTree(
    demo,
    (d) => d.id,
    (d) => d.parent,
  );
  const compact = bp === "narrow";
  const columnsSpec: Column<(typeof flat)[number]>[] = [
    { id: "glyph", min: 1, ideal: 1, cell: (r) => r.item.glyph },
    {
      id: "name",
      head: "Session",
      min: 16,
      ideal: 30,
      cell: (r) => treePrefix(r.lasts, { ascii, compact }) + r.item.name,
    },
    { id: "state", head: "State", min: 12, ideal: 40, grow: true, cell: (r) => r.item.state },
    { id: "model", head: "Model", min: 8, ideal: 14, drop: 2, cell: (r) => r.item.model },
    { id: "age", head: "Age", min: 3, ideal: 5, drop: 1, align: "right", cell: (r) => r.item.age },
  ];
  const mode = detailModeFor(bp);
  const dw = mode === "docked" ? detailWidth(cols, mode) : 0;
  const mainW = cols - dw - (dw ? 1 : 0);
  const [head, sessions, activity, foot] = budgetRows(rowsTotal, [
    { fixed: 1 },
    { min: 6, grow: 3 },
    { min: 3, grow: 1 },
    { fixed: 1 },
  ]) as [number, number, number, number];
  const boxed = bp !== "narrow";
  const inner = boxInner(mainW, sessions, boxed);
  return (
    <Box flexDirection="column" width={cols}>
      <Box height={head}>
        <HeaderBar
          width={cols}
          middle="daemon up 3h 12m · relay connected"
          counts={[
            "6 open",
            { text: "1 needs you", tone: "stamp" },
            { text: "1 denied", tone: "error" },
          ]}
        />
      </Box>
      <Box>
        <Box flexDirection="column" width={mainW}>
          <TitledBox
            width={mainW}
            height={sessions}
            title="Sessions"
            label="↑↓ 6"
            focused
            boxed={boxed}
          >
            <Table
              columns={columnsSpec}
              rows={flat}
              width={inner.width}
              height={inner.height}
              selected={1}
              keyOf={(r) => r.item.id}
            />
          </TitledBox>
          <TitledBox width={mainW} height={activity} title="Activity" boxed={boxed}>
            <Text wrap="truncate">12:08 Codex → Claude Code "3 tests fail in api/auth"</Text>
          </TitledBox>
        </Box>
        {dw ? (
          <Box marginLeft={1}>
            <Detail mode="docked" width={dw} height={sessions + activity} title="Codex api-fix">
              <Text>◉ waiting for permission</Text>
              <Text>gpt-5 · high · next turn</Text>
            </Detail>
          </Box>
        ) : null}
      </Box>
      <Box height={foot}>
        <KeyBar
          width={cols}
          keys={[
            { k: "↑↓", label: "move", priority: 3 },
            { k: "enter", label: "message", priority: 2 },
            { k: "space", label: "peek", priority: 2 },
            { k: "r", label: "rename" },
            { k: "x", label: "remove" },
            { k: "/", label: "menu", priority: 2 },
            { k: "?", label: "keys" },
          ]}
        />
      </Box>
    </Box>
  );
}

for (const [cols, rows] of [
  [48, 14],
  [60, 16],
  [100, 18],
  [140, 18],
  [200, 20],
] as const) {
  const bp = breakpointOf(cols);
  show(`Page at ${cols} columns (${bp})`, page(cols, rows, bp), { columns: cols });
}

show(
  "Dialog over a page at 100 columns",
  <Box flexDirection="column" width={100}>
    {page(100, 18, "wide")}
    <Overlay top={4} left={18} width={64}>
      <TitledBox width={64} title="Lead" label="esc close" focused>
        <DialogConfirm message="Make Codex api-fix the lead?" onYes={() => {}} />
      </TitledBox>
    </Overlay>
  </Box>,
  { columns: 100 },
);
