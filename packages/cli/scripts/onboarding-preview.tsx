/**
 * Draws every onboarding step once, as plain frames on stdout, with fake tools. For screenshots.
 *
 *   pnpm --filter @conveno/cli onboarding-preview            colour, Unicode
 *   pnpm --filter @conveno/cli onboarding-preview -- --ascii the ASCII fallback
 *   pnpm --filter @conveno/cli onboarding-preview -- --plain no colour
 *
 * Colour needs a terminal that supports it: run with FORCE_COLOR=3 when piping to a recorder.
 */

import { renderToString } from "ink";
import { Kit } from "../src/tui/kit/harness.js";
import { createManualTicker } from "../src/tui/kit/ticker.js";
import { tool } from "../src/tui/onboarding/fakes.js";
import { OnboardingView } from "../src/tui/onboarding/onboarding.js";
import { type Action, initialState, reduce, type State } from "../src/tui/onboarding/state.js";

const args = new Set(process.argv.slice(2));
const ascii = args.has("--ascii");
const colour = !args.has("--plain");
const columns = 80;

function show(title: string, state: State, opts: { motion?: boolean; at?: number } = {}): void {
  const ticker = createManualTicker(opts.at ?? 0);
  const tree = (
    <Kit ascii={ascii} colour={colour} motion={opts.motion ?? false} ticker={ticker}>
      <OnboardingView s={state} dispatch={() => {}} signIn={() => {}} />
    </Kit>
  );
  const rule = ascii ? "-" : "─";
  process.stdout.write(
    `\n${rule.repeat(3)} ${title} ${rule.repeat(Math.max(0, 60 - title.length))}\n\n`,
  );
  process.stdout.write(`${renderToString(tree, { columns })}\n`);
}

const play = (s: State, ...actions: Action[]): State => actions.reduce(reduce, s);

const tools = [
  tool("claude"),
  tool("codex", { update: { major: false } }),
  tool("copilot", {
    options: [{ id: "copilot-idle-wake", question: "Turn on experimental mode?" }],
  }),
  tool("opencode", { installed: false }),
  tool("grok", { installed: false }),
  tool("cursor", { installed: false }),
];
const loaded = (start: "welcome" | "tools", list = tools): State =>
  play(initialState(start), { type: "loaded", tools: list, signedIn: false });

show("1. Welcome", loaded("welcome"));

const pickList = loaded("welcome");
show("2. Your tools", play(pickList, { type: "begin" }));

const picked = play(
  pickList,
  { type: "begin" },
  { type: "pick", ids: ["claude", "codex", "opencode"] },
);
const lead = play(picked, { type: "submitTools" });
show("3. Who's in charge", lead);

const asked = play(lead, { type: "chooseLead", cli: "claude" });
show("4. A question (install)", asked);
show(
  "4. A question (optional setup)",
  play(loaded("welcome"), { type: "pick", ids: ["copilot"] }, { type: "submitTools" }),
);

const connectedList = [
  tool("claude", { connected: true }),
  tool("codex", { connected: true }),
  tool("grok", { connected: true }),
];
show(
  "Remove a connected tool",
  play(
    loaded("tools", connectedList),
    { type: "pick", ids: ["claude", "grok"] },
    { type: "submitTools" },
  ),
);

const running = play(
  asked,
  { type: "answer", yes: true },
  { type: "answer", yes: true },
  { type: "rowStart", cli: "claude" },
  { type: "rowDone", cli: "claude", result: { ok: true } },
  { type: "rowStart", cli: "codex" },
  { type: "rowLine", cli: "codex", line: "changes ~/.codex/config.toml: add the Conveno entry" },
);
show("5. Setting things up", running, { motion: true, at: 4 });

const failed = play(
  running,
  {
    type: "rowDone",
    cli: "codex",
    result: {
      ok: false,
      reason:
        "Couldn't connect Codex. Its settings file is locked by another program. Close Codex and press r to try again.",
    },
  },
  { type: "rowStart", cli: "opencode" },
  { type: "rowLine", cli: "opencode", line: "$ npm install -g @opencode/cli" },
  { type: "rowLine", cli: "opencode", line: "added 42 packages in 9s" },
);
show("5. Setting things up (a failure, with details)", play(failed, { type: "toggleDetails" }), {
  motion: true,
  at: 2,
});

const settledState = play(
  failed,
  { type: "skip" },
  { type: "rowInstalled", cli: "opencode" },
  { type: "rowDone", cli: "opencode", result: { ok: true } },
);
show("5. Setting things up (all done)", settledState);

const account = play(settledState, { type: "continue" });
show("6. Other computers", account);
show(
  "6. Other computers (waiting for the browser)",
  play(
    account,
    { type: "signInStart" },
    { type: "signInCode", info: { url: "https://example.test", code: "ABCD-1234" } },
  ),
  { motion: true, at: 2 },
);

const finish = play(account, { type: "later" }, { type: "running", clis: ["claude"] });
show("7. Finish", finish);
