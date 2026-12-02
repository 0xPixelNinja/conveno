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
  Buttons,
  Choices,
  Frame,
  KeyBar,
  Mark,
  Panel,
  Spinner,
  Steps,
  Toast,
  Wire,
} from "../src/tui/kit/index.js";
import { createManualTicker } from "../src/tui/kit/ticker.js";

const args = new Set(process.argv.slice(2));
const ascii = args.has("--ascii");
const colour = !args.has("--plain");
const columns = 80;

function show(title: string, node: ReactNode, opts: { motion?: boolean; at?: number } = {}): void {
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
  process.stdout.write(`${renderToString(tree, { columns })}\n`);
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
