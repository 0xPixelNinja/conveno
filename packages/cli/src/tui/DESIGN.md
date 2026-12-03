# The Conveno app (onboarding + switchboard)

This file is the spec for the full-screen app. The look follows `brand/components/terminal.md`; how a
page is built from the kit is in the header of `kit/index.ts`.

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
- Every page uses the whole window: no maximum width, no centred column. Content sits in titled
  boxes (`TitledBox`), one of them focused (accent border), the rest muted. A header bar on top,
  a key bar at the bottom, boxes in between, sized to the exact rows and columns of the window.
- Breakpoints (`kit/viewport.ts`): under 40 columns only "Make the window a bit wider"; 40-59 no
  boxes and optional columns dropped; 60-99 titled boxes in one column; 100-139 every table
  column, the detail opens as a dialog; 140 and up the detail is docked on the right.
- Menus, sub-screens, help and questions are dialogs over the page (`DialogProvider`), never a
  replacement for it. Esc or a click outside closes the top one. Yes/no questions are a
  `DialogConfirm`, with the safe answer as the default for anything that removes something; a
  line of text to type (a message, a new name, pairing words) is a `DialogPrompt`: a box, then
  Cancel and the action ("Send", "Rename", "Link") as buttons, enter submits, esc cancels, ctrl+c
  clears the text first. A wrong entry shows its reason under the box and the dialog stays open.
  The focus starts in the box. `↓` or tab moves it to the buttons (on the action), `←→` move
  between them, enter presses the focused one, `↑` or shift+tab goes back to the box, and typing
  on the buttons goes back to the box with that text. Only the focused button is highlighted
  (`[ Send ]`), so while you type no button looks pressed. Every row of buttons, the yes/no ones
  too, moves with `←→` or tab and presses with enter. While a send or rename runs, the dialog
  stays open (Esc, Cancel and a click outside wait) and ctrl+c quits.
- A dialog opened from the menu opens over it: its label is `esc back`, a prompt's Cancel reads
  Back, and Esc, Back or No go back to the menu with its filter kept. A finished answer (Send,
  Rename, Yes) closes both. Opened from home with a key, the same dialog has Cancel and `esc
  close`, and closes to home.
- Text that wraps breaks at spaces with no space at the start of a row.
- Only the top dialog is drawn; one opened from another hides it until it closes. Under a
  dialog the page is faint and never bold. With 256 colours or more the whole window goes dark
  (the `sunken` colour) with the page very faint on it, and the dialog sits in a filled `surface`
  panel with a one-cell shadow on its right and bottom. With 16 colours the page is drawn in
  bright black; with NO_COLOR nothing changes colour. The look follows the dark palette on any
  terminal background.
- Soft rounded panels (`╭╮╰╯`), thin rules. ASCII fallback (`+-|`, `*` for the point,
  `c ----*`) when the theme says Unicode is unsafe (CONVENO_ASCII=1, Windows older than 10 build 18362, non-UTF-8 locale).
- State is never shown by colour alone: words carry it ("working", "idle", "waking up").
- Bottom key bar on every screen, quiet colour, keys in ink: `space pick · enter next · esc back`.
- Motion: one shared ticker (80 ms). The logo draws its line in and lights the point once on
  Welcome and Finish. Spinners are the point pulsing on a short line (`c ─●`, `c ──●`, ...) or
  braille; a wire dot moves one cell per tick. `CONVENO_REDUCED_MOTION=1`, `NO_COLOR`, or a
  non-TTY: no animation, final frame only. Animation must never make tests flaky: the ticker is
  injectable and tests step it.
- Mouse and keys do the same things: clicks on choices, buttons, table rows (click selects,
  click again or double-click opens), dialog rows, key bar items and the backdrop; the wheel
  scrolls. `CONVENO_MOUSE=0` turns the mouse off and nothing else changes.

## Onboarding

Each step is one full-width page: header bar (`setup`, `2 of 5`), a titled box with the question,
one or two lines of text and the choices, and the key bar. From 100 columns a list of the stages
sits on the left; below that the box carries a `Step 2 of 5` label.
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

## Home

One screen, laid out by breakpoint with the kit (see `kit/index.ts`), using the whole window.

- Header bar: `c● conveno`, what Conveno is doing in the middle ("running · other computers
  connected", "reconnecting…"), counts on the right: `14 open · 2 need you · 1 denied · 2 on
  other computers`.
- Sessions: a titled box with one row per session. This computer first, then each other
  computer under its own heading. In a group the lead comes first, then the sessions that need
  you (a question, a permission) or were denied, then the rest; workers sit under the session
  that started them, with a tree prefix. Columns: state glyph, SESSION (tool, name, `lead`),
  STATE (the session's status text, such as "waiting for permission: pnpm test", else the state
  word: `working`, `idle`, `waking up · 1 unread`, `on next prompt`), MODEL, AGE. Narrow windows
  drop AGE, then MODEL. Sessions get their rows first, one line each; messages show only in
  Activity.
- Activity: a titled box under it with the rows left (at most 10 with its border, at least 3
  lines inside), newest last, scrolls with the wheel.
  `12:04  Claude Code → Codex "run the tests in api/"`, `Codex woke up`. With no room for 3
  lines it is hidden and its newest line shows on the status line when nothing more urgent is
  there. `a` opens the whole log as a dialog at any time (wheel and arrows scroll, esc closes).
- Detail of the selected session (state, model, folder, who started it, the question waiting
  on you, last messages, its workers; a section that does not fit is cut at the bottom, and left
  out when none of its rows fit): docked on the right at 140 columns and up. Below that,
  space opens it as a dialog titled with the session (the menu's "Show details" too; it is not in
  the menu while the detail is docked); `↑↓` in it move the selection and it
  follows, enter messages the session, space or esc closes it.
- When a message goes from one session to another, the sender's row shows `→` and the
  recipient's `←` for a moment.
- Under 40 columns: "Make the window a bit wider". 40-59: no boxes.
- Status line over the key bar: a toast, the problem ("Codex needs a quick fix. Press f."), or
  "No one's in charge. Press l to pick one."
- Empty: "No AI tools open yet. Open any connected tool and it shows up here."
- Keys: `↑↓` move (or click a row; double-click opens a message), `enter` or `m` message
  (a `DialogPrompt` "Message Codex (api-fix)": the titles of the message, rename and lead
  dialogs always name the session), space details, `l` make lead and `x` remove (each asks in a
  yes/no dialog), `r` rename (a `DialogPrompt` that starts from the name), `f` fix, `ctrl+p` or `/` menu, `?` all keys, `q` quit
  (sessions keep running). Key bar items are clickable.
- Menu (ctrl+p), a dialog you narrow by typing: Send a message · Show details · Put someone in
  charge · Rename · Remove · Set up tools · Worker access · Worker models · Other computers ·
  Account · Uninstall Conveno · Quit. Every screen and question it opens is a dialog over the
  menu, so Esc comes back to it.
- Other computers: account line, your computers, add one, remove one (a yes/no dialog, Keep the
  default). Adding one: the words this computer shows, and a `DialogPrompt` over the screen for
  the words the other one shows; esc there stops pairing and nothing gets linked. Without Pro: a
  two-line pitch and "Sign in".
- Account: signing out asks first in a yes/no dialog, "Stay signed in" the default.
- Uninstall: a yes/no dialog ("This removes Conveno from all your AI tools and stops it. Your
  tools keep working as before.", Keep Conveno the default), then Working rows, then exits.

## Code layout

- `tui/kit/`: viewport and breakpoints, theme hook, ticker, `HeaderBar`, `KeyBar`, `TitledBox`,
  `Table`, dialogs (`DialogProvider`, `DialogSelect`, `DialogConfirm`, `DialogPrompt`), `Mark`,
  `Spinner`, `Steps`, `Choices`, `Buttons`, `Toast`. Pure presentational; no daemon access. `ui.tsx` keeps
  the shared basics (theme, mouse hooks, `ScrollList`, `ScrollView`, `TextBox`).
- `tui/onboarding/`: the steps above, driven by a reducer; side effects through an injected
  `OnboardingDeps` (detect, plan, apply, install, login, setLead, runningTools) so tests run with
  fakes.
- `tui/home/`: the home table, its menu and the sub-screens (`parts.tsx` draws them inside
  dialogs), built on `store.ts`, which also folds in activity from `message.received` and
  session status changes.
- Ink and React stay out of `bin.ts`, `hook-entry.ts`, `main.ts` static imports and command
  modules: the app is loaded with `import()` only when it runs. Hooks must not get slower.
