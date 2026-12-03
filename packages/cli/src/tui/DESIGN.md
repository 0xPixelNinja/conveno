# The Conveno app (v2: onboarding + switchboard)

This file is the spec. It replaces the tabbed app (Sessions / New / Devices / Setup).

Conveno is a connector, not a harness. A person installs it, types `conveno`, answers a few
friendly questions, and goes back to the AI tools they already use. The app must work for someone
who has never heard of MCP, hooks, daemons or config files.

## Entry

- `conveno` in a terminal:
  - Nothing set up yet (no CLI has Conveno's setup): the onboarding.
  - Otherwise: the home screen (the switchboard).
- `conveno setup` in a terminal: the onboarding again, starting at "Which AI tools do you use?",
  with the tools chosen last time ticked.
- Not a terminal (piped, CI, `TERM=dumb`), or `--help`: print the help text.
- Visible commands (help lists only these): `conveno`, `conveno setup`, `conveno status`,
  `conveno send <to> <text>`, `conveno uninstall`, plus `--help` and `--version`.
  Everything else stays as a hidden command (agents, hooks, tests and support use them):
  `init` (alias of `setup --yes`), `doctor`, `lead`, `rename`, `spawn`, `stop`, `devices`, `relay`,
  `login`, `logout`, `account`, `daemon`, `mcp`, `hook`, `watch`, `agy-relay`, `acp-host`,
  `spawn-run`.
- `conveno setup --yes --cli <list> [--accept <ids>] [--lead <cli>] [--install]` is the scripted
  setup (what `init --yes` does today, plus the lead and installing missing CLIs). Without
  `--cli` it uses the saved choice (see "The choice of tools"); with none saved it asks for
  `--cli` and lists the choices. `--cli` becomes the saved choice.

## The choice of tools

Conveno acts on the AI tools the person chose in the onboarding, never on every tool installed.
The choice is `tools` in the settings file. Only the onboarding (menu: "Set up tools", or
`conveno setup`) and `conveno setup --cli` write it, and only after the setup worked, with the
tools that were set up. Installs from before the choice existed have none saved: it is taken once
from the tools that already have Conveno's setup, and saved.

- Home problems, "N of M ready", `conveno doctor` warnings and its exit code, `conveno setup --yes`,
  the optional questions, the ACP adapter offer and the lead all look at the chosen tools only.
  Doctor lists the others quietly as "not set up (not chosen)".
- The lead must be one of the chosen tools. A saved lead whose tool is dropped is cleared. The
  lead is saved only after the setup succeeded.
- `conveno uninstall` still removes Conveno from every tool, and `conveno spawn <name>` works for
  any installed tool.
- A connected tool whose program is no longer on this computer still shows as connected and can be
  removed: taking Conveno out only edits files.

## Voice

- Plain, warm, short. Second person. No jargon: say "AI tools", "connect", "in charge" or "lead",
  "wake up", "other computers". Never say MCP, hook, daemon, config, plugin, relay, IPC, tier,
  orchestrator on a normal screen.
- File paths, commands and technical reasons appear only in the details view (`d`).
- Errors say what happened and what to do, in one or two lines: "Couldn't connect Codex. Its
  settings file is locked by another program. Close Codex and press r to try again."
- Never show a CLI's internal id where a name fits: "Claude Code", "Codex",
  "OpenCode", "Antigravity", "Grok Build".

## Look

Our own identity, built on the Conveno mark: the lowercase `c` and its point, joined by a line,
`c ────●`. Conveno connects things, so the app is drawn as wires: tools are plugged in, and when a
message moves between two of them a dot travels along the wire between them.

- Colours from `@conveno/brand` tokens (dark palette, as `ui.tsx` does today). Ground, ink, quiet,
  rule. One accent, `entry` blue, and only for: the mark's point, the lead marker `◆`, a dot in
  flight on a wire, the focused choice, links. ok/warn/error only for state.
- Lots of space. Full-screen pages use the whole window with titled boxes, laid out by breakpoint
  (see `kit/index.ts`). Older screens still use the centred 76-column `Frame` until they move over.
- Soft rounded panels (`╭╮╰╯`), thin rules. ASCII fallback (`+-|`, `*` for the point,
  `c ----*`) when the theme says Unicode is unsafe.
- State is never shown by colour alone: words carry it ("working", "idle", "waking up").
- Bottom key bar on every screen, quiet colour, keys in ink: `space pick · enter next · esc back`.
- Motion: one shared ticker (80 ms). The logo draws its line in and lights the point once on
  Welcome and Finish. Spinners are the point pulsing on a short line (`c ─●`, `c ──●`, ...) or
  braille; a wire dot moves one cell per tick. `CONVENO_REDUCED_MOTION=1`, `NO_COLOR`, or a
  non-TTY: no animation, final frame only. Animation must never make tests flaky: the ticker is
  injectable and tests step it.
- Mouse: clicks on choices, buttons and cards; wheel scrolls. `CONVENO_MOUSE=0` turns it off.
- Sizes: ≥ 80 columns full layout. 60–79: compact (home cards stack vertically). < 60: "Make
  the window a bit wider".

## Onboarding

Each step is one screen with a title, one or two lines of text, the choices, and the key bar.
`esc` goes back a step (never out of the Working step). `ctrl+c` quits; nothing is changed until
the Working step.

1. **Welcome.** Animated mark and `conveno`. "Your AI coding tools, working as one team. Claude
   Code hands out work, the others pick it up, and idle ones wake up when something arrives."
   One button: "Let's set it up" (enter).
2. **Your tools.** "Which AI tools do you use? Pick as many as you like. You can change this
   later." One row per supported CLI, multi-select, with a quiet state on the right:
   `on this computer`, `not installed · I can install it`, `needs an update`,
   `already connected`. Every supported tool is listed, installed or not. The first time nothing is
   ticked; on a later run exactly the saved choice is ticked (a connected tool that needs an update
   is updated). Ticked rows show `[x]`, unticked `[ ]`, in the accent colour when ticked. Can't
   continue with none picked ("Pick at least one").
3. **Who's in charge.** Only when 2+ tools are picked. "Who should hand out the work? You can
   change this any time." Single-select among the picked tools; Claude Code first and chosen by
   default when picked, else the first. Saved as the preferred lead once the setup worked: the first
   session of that tool that opens becomes the lead automatically. When the tool is dropped later,
   the saved lead is cleared.
4. **A few questions.** Only when needed, one per screen, yes/no with the safe default:
   - each picked tool that is not installed: "Codex isn't on this computer yet. Install it for
     you? It takes about a minute." (default yes; no = drop the tool).
   - each optional setup a picked adapter offers (`Adapter.optional`), with the adapter's
     question. Approvals for Codex and Antigravity default to yes, other extras to no.
5. **Setting up.** "Setting things up…" One row per tool: spinner → `✓ connected` /
   `✓ installed and connected` / `✗ couldn't connect`. Install runs first, then the setup plan is
   applied (backups as today). `d` shows the details (files changed, commands run, output). On a
   failure: the row says why in one line; `r` retries, `s` skips it; continue when all are done.
6. **Other computers** (optional). "Got another computer or a server? Sign in to Conveno and
   their AI tools join the same team." Choices: "Maybe later" (default), "Sign in". Sign in uses
   the existing login flow (browser) with a waiting animation; failure falls back to "Maybe
   later" with one line. Skipped when already signed in.
7. **Finish.** Animated wire. "You're all set." "Open Claude Code like you normally do and try:
   'ask codex to write tests for the login page'" (uses the lead's name and another picked tool;
   with one tool: "…and it can talk to sessions on your other computers" or a plain line).
   For each picked tool already running: "Claude Code is already open. Close it and open it
   again so it picks up Conveno." Last line: "Run conveno any time to see your team." Enter
   opens the home screen; q quits.

## Home: the switchboard

- Top line: the mark `c●` and `conveno`, right side "this computer · 3 open" (and "2 on other
  computers" when synced).
- The board: the lead's card on the left; every other open session as a card on the right, each
  joined to the lead by a wire. No lead: cards in a plain column with a quiet hint "No one is in
  charge yet. Press l on a card to pick one". Cards show the tool name, the session's short name
  or folder, and its state word: `working`, `idle`, `waking up` (a message is waiting and it was
  idle), `on <computer>` for remote ones. The selected card has the accent border.
- When a message goes from one session to another, a dot runs along the wire between them
  (sender to recipient). Between two non-lead sessions it runs through the lead's junction.
- Activity, under the board: newest last, the last ~8 lines. `12:04  Claude Code → Codex
  "run the tests in api/"` (first line, cut), `Codex woke up`, `Grok joined`, `Codex left`,
  `Claude Code is now in charge`.
- Empty: the mark, "No AI tools open yet. Open Claude Code (or any tool you connected) and it
  shows up here."
- Problems: when a connected tool needs attention (setup health), one line above the board in
  warn: "Codex needs a quick fix. Press f to fix it." f runs the fix with the same Working rows.
- Keys: arrows move between cards, `m` message (one-line box at the bottom, enter sends, esc
  cancels), `l` make lead, `r` rename, `ctrl+p` or `/` menu, `?` all keys, `q` quit (sessions keep
  running).
- Menu (ctrl+p): Send a message · Put someone in charge · Rename · Set up tools · Other
  computers · Account · Uninstall Conveno · Quit. Fuzzy filter as you type.
- Other computers: account line, your computers, add one (pairing words), remove one. Without
  Pro: a two-line pitch and "Sign in".
- Uninstall: a confirm screen ("This removes Conveno from all your AI tools and stops it. Your
  tools keep working as before."), then Working rows, then exits.

## Code layout

- `tui/kit/` (new): theme hook, ticker, `Mark` (animated logo), `Wire`, `Spinner`, `Steps`
  (working rows), `Choices` (multi/single select), `Buttons`, `Frame` (centred column + key
  bar), `Panel`, `KeyBar`, `Toast`. Pure presentational; no daemon access.
- `tui/onboarding/`: the steps above, driven by a reducer; side effects through an injected
  `OnboardingDeps` (detect, plan, apply, install, login, setLead, runningTools) so tests run with
  fakes.
- `tui/home/`: the switchboard, activity, menu, other computers, uninstall, built on `store.ts`
  (extend it with activity from `message.received` and session status changes).
- Old screens (`screens/`, the tabs) are removed once home and onboarding replace them.
- Ink and React stay out of `bin.ts`, `hook-entry.ts`, `main.ts` static imports and command
  modules: the app is loaded with `import()` only when it runs. Hooks must not get slower.
