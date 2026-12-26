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
- `conveno --help` groups the commands: the app, everyday commands, then "For scripts and technical users" (rename, spawn, stop, devices, relay, doctor, login, logout, account, daemon). `init`, `mcp`, `hook` and the rest are left out.
- Everyday commands: `conveno`, `conveno setup`, `conveno status`,
  `conveno send <to> <text>`, `conveno uninstall`, plus `--help` and `--version`.
  The technical group above is in the help. Not in the help (agents, hooks, tests and support use
  them): `init` (alias of `setup --yes`), `mcp`, `hook`, `watch`, `grok-wake`, `agy-relay`,
  `acp-host`, `spawn-run`.
- `conveno setup --yes --cli <list> [--accept <ids>] [--install]` is the scripted
  setup, with installing missing CLIs. Without
  `--cli` it uses the saved choice (see "The choice of tools"); with none saved it asks for
  `--cli` and lists the choices. `--cli` becomes the saved choice.

## The choice of tools

Conveno acts on the AI tools the person chose in the onboarding, never on every tool installed.
The choice is `tools` in the settings file. Only the onboarding (menu: "Your tools", then `s` set up again, or
`conveno setup`) and `conveno setup --cli` write it, and only after the setup worked, with the
tools that were set up. Installs from before the choice existed have none saved: it is taken once
from the tools that already have Conveno's setup, and saved.

- Home problems, "N of M ready", `conveno doctor` warnings and its exit code, `conveno setup --yes`,
  the optional questions and the ACP adapter offer all look at the chosen tools only.
  Doctor lists the others quietly as "not set up (not chosen)".
- `conveno uninstall` still removes Conveno from every tool, and `conveno spawn <name>` works for
  any installed tool.
- A connected tool whose program is no longer on this computer still shows as connected and can be
  removed: taking Conveno out only edits files.

## Voice

- Plain, warm, short. Second person. No jargon: say "AI tools", "connect", "session", "helper", "started by",
  "wake up", "other computers". Never say MCP, hook, daemon, config, plugin, relay, IPC or tier on a
  normal screen, and never give a session a job title: all sessions are equal.
- File paths, commands and technical reasons appear only in the details view (`d`).
- Errors say what happened and what to do, in one or two lines: "Couldn't connect Codex. Its
  settings file is locked by another program. Close Codex and try again."
- Never show a CLI's internal id where a name fits: "Claude Code", "Codex",
  "OpenCode", "Antigravity", "Grok Build".

## Look

Our own identity, built on the Conveno mark: the lowercase `c` and its point, joined by a line,
`c ────●`. Conveno connects things, so the app is drawn as wires: tools are plugged in, and when a
message moves between two of them a dot travels along the wire between them.

- Colours from `@conveno/brand` tokens (dark palette). Ground, ink, quiet,
  rule. One accent, `entry` blue, and only for: the mark's point, a dot in
  flight on a wire, the focused choice, links. ok/warn/error only for state.
- Every page uses the whole window: no maximum width, no centred column. Content sits in titled
  boxes (`TitledBox`), one of them focused (accent border), the rest muted. A header bar on top,
  a key bar at the bottom, boxes in between, sized to the exact rows and columns of the window.
  The one exception is the onboarding, a short run of questions: it is a centred card (see
  "Onboarding").
- Breakpoints (`kit/viewport.ts`): under 40 columns only "Make the window a bit wider"; 40-59 no
  boxes and optional columns dropped; 60-99 titled boxes in one column; 100-139 every table
  column, the detail opens as a dialog; 140 and up the detail is docked on the right.
- Menus, sub-screens, help and questions are dialogs over the page (`DialogProvider`), never a
  replacement for it. Esc or a click outside closes the top one. Yes/no questions are a
  `DialogConfirm`, with the safe answer as the default for anything that removes something; a
  line of text to type (a message, a new name) is a `DialogPrompt`: a box, then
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
- Several keys can arrive in one read (a paste, SSH, tmux), before React renders. A key handler
  never reads the selection, focus or text from its closure: it uses `useLive` or `useLiveState`
  (`kit/live.ts`), which keep the latest value in a ref, so each key applies to the result of the
  one before. Tests send a burst in one `stdin.write`.
- Text that wraps breaks at spaces with no space at the start of a row, through `wrapWords` or
  `wrapRows`, never Ink's own wrap: a last row of one or two short words takes a word from the row
  above, and a path or URL longer than a row breaks after a `\`, `/` or `-` where that costs no
  extra row.
- Fit at the sizes people start with: 120x30 (Windows Terminal), 100x30, 80x25 (the classic
  Windows console) and 80x24. There everything that matters shows in full: wrap it, give it a row of its
  own, use the width. A URL, a code, a command, a file path (Windows paths are long) or the
  reason something failed is never cut with `…` while wrapping fits on screen: it goes in
  `WholeText`, on a row of its own with no label in front, so it can be selected and copied.
  An ellipsis is fine for something shown in full elsewhere (a long session name or state in a
  table row: the details show it; a home Activity line: `a` shows the log wrapped), and below
  those sizes where the content does not fit. A list row cut that way shows whole under the list
  while it is selected (Your tools, Helper access, the menu's hints). A choice's hint wraps
  beside its label, or in a narrow window shows under the focused one. A card title too long for
  its border goes inside the card, wrapped. Buttons that do not fit go onto another row, each
  one whole. `pnpm --filter @conveno/cli fit-audit` draws every screen at these sizes and checks.
- Only the top dialog is drawn; one opened from another hides it until it closes. Under a
  dialog the page is faint and never bold. With 256 colours or more the whole window goes dark
  (the `sunken` colour) with the page very faint on it, and the dialog sits in a filled `surface`
  panel with a one-cell shadow on its right (none below, so the page's frame edges and key bar stay whole). With 16 colours the page is drawn in
  bright black; with NO_COLOR nothing changes colour. The look follows the dark palette on any
  terminal background.
- Soft rounded panels (`╭╮╰╯`), thin rules. ASCII fallback (`+-|`, `*` for the point,
  `c ----*`) when the theme says Unicode is unsafe (CONVENO_ASCII=1, Windows older than 10 build 18362, non-UTF-8 locale).
- Glyphs and Windows fonts: every glyph is checked against the default fonts. Consolas (the
  classic console) has the box drawing, rounded corners, arrows, `●○▲·…›` but not `✓✗◉◆`; in the
  classic console (no WT_SESSION, TERM_PROGRAM or TERM) the app writes `√ × ◙ ♦` instead, one
  cell for one cell (`glyphSwaps` in `@conveno/brand`, applied to the app's output and the
  commands' glyphs). Cascadia Mono (Windows Terminal) lacks only `✗`, written `×` there.
- State is never shown by colour alone: words carry it ("working", "idle", "waking up").
- Bottom key bar on every screen, quiet colour, keys in ink: `space pick · enter next · esc back`.
- Motion: one shared ticker (80 ms). The logo draws its line in and lights the point once on
  Welcome and Finish. Spinners are the point travelling along a short line (`●──`, `─●─`, `──●`; no
  `c` in front, which beside a label reads as a typo); a wire dot moves one cell per tick. `CONVENO_REDUCED_MOTION=1`, `NO_COLOR`, or a
  non-TTY: no animation, final frame only. Animation must never make tests flaky: the ticker is
  injectable and tests step it.
- Mouse and keys do the same things: clicks on choices, buttons, table rows (click selects,
  click again or double-click opens), dialog rows, key bar items and the backdrop; the wheel
  scrolls. `CONVENO_MOUSE=0` turns the mouse off and nothing else changes.

## Onboarding

The onboarding is the exception to "every page uses the whole window": each step is one rounded
card in the middle of the window (`kit/card.tsx`), and the home screen is untouched.

```
        c● conveno                                   step 2 of 6
        ╭─ Which AI tools do you use? ──────────────────────────╮
        │                                                       │
        │   Pick the ones you use. You can change this later.   │
        │                                                       │
        │   › [x] Claude Code                                   │
        │     [ ] Codex                                         │
        │                                                       │
        │   [ Next ]  Back                                      │
        ╰───────────────────────────────────────────────────────╯
                        ●  ◆  ○  ○  ○  ○
              space pick · ↓ next · esc back · ctrl+c quit
```

- The card has an entry-blue border and is `min(72, columns - 4)` wide, as tall as its content, and
  centred across and down. Its title is the step's question (the Welcome card has none). Inside:
  one cell of padding, a two-space indent, and a blank row under the title.
- Above its top-left: `c● conveno`; above its top-right, quiet: `step 2 of 6`. Under it, centred,
  a dot per stage from `progress(s)`: done `●` (ok), current `◆` (entry), upcoming `○` (quiet),
  two spaces apart (ASCII: `*`, `>`, `.`). The key bar is the last row, centred.
- Under 40 columns: "Make the window a bit wider". Short windows: the dots row goes first, then
  the header line; then the card takes the rows there are and clips (the details of the Working
  step and the Done step scroll, and the buttons stay on screen). The Done step drops its last
  quiet line and its blank rows before it scrolls.
- Buttons sit at the bottom of the card's content. The focused one is filled with the entry colour
  inside `[ ]`; while the list has the focus, the primary button shows `[ Label ]` in the entry
  colour.
- Nothing changes until the Working step. `ctrl+c` quits everywhere.
- The step count is stable: until the person goes on from the list, nothing found in the
  background (the tools, the sign-in) changes it. It changes only when a later answer adds or removes a step.

### Keys and focus

One focus model for every card (`useCardFocus` in `kit/card.tsx`): the focus is on a list row or
on a button, never both.

- On the list: `↓`, `j` and `tab` go to the next row, and from the last row onto the primary
  button. `↑`, `k` and `shift+tab` go back. `→` jumps to the buttons. `space` and `enter` act on
  the row: they tick or untick it in a multi-select list (tools), and choose it and go on in a
  single-select one (helpers' access).
- On the buttons: `←` and `→` move between them (they wrap); `tab` and `↓` go on; `↑`, `k` and
  `shift+tab` go back to the last row of the list (a card with no list has only buttons, and these
  keys move between them the other way). `enter` and `space` press the focused one.
- Yes/no cards: `←→` and `tab` choose, `enter` presses, `y` and `n` answer at once.
- A button that appears or goes away (Try again, Continue) never leaves the focus on nothing:
  it falls back to the primary button, the first one.
- `esc` is Back on every step that has a back, with the same move as the reducer's `back` (and on
  the first list of `conveno setup` it leaves for home); never on Working or Done. While a
  sign-in waits, `esc` cancels it.
- The mouse does the same: a click on a row ticks or chooses it, a click on a button presses it,
  and key bar items type their key.
- The key bar says what the focused element does: on the tools list
  `space pick · ↓ next · esc back`, on the Next button `enter next · ↑ list · esc back`.

### Steps

Each step is one card. `esc` goes back a step (never out of the Working step).

1. **Welcome.** The large animated mark centred in the card (left out when rows are short), "Your
   AI coding tools, working as one team." (ink), then the centred button "Let's set it up". It works at once: it does not wait for the
   tools to be found.
2. **Your tools.** "Which AI tools do you use?" with "Pick the ones you use. You can change this
   later." Every supported tool is listed (`TOOL_ORDER`, by its name), multi-select, with no detail
   beside it: no "on this computer", "needs an update" or "not installed". The first time nothing
   is ticked; on a later run exactly the saved choice is ticked (otherwise unticking would ask to
   remove). Ticked rows show `[x]`, unticked `[ ]`. Buttons: Next, Back. Next with nothing ticked
   says "Pick at least one." in the card.
   The tools are looked for in the background. Next before they are found shows "Checking your
   tools…" in the card (esc goes back) and goes on by itself when they arrive (`pendingSubmit` in
   `state.ts`). Anything the person ticked meanwhile is kept.
3. **A few questions.** Only when needed, one per card, with the safe default:
   - each picked tool that is not installed and cannot be installed by Conveno: "Codex isn't
     installed", the installer's hint (or "Install it, then run conveno setup again."), buttons
     "Skip it" (default; drops the tool) and "Back to the list".
   - each picked tool that is not installed but can be: "Install Codex?" yes/no (default yes; no =
     drop the tool).
   - an update for a picked tool, then each optional setup a picked adapter offers
     (`Adapter.optional`), with the adapter's question. Approvals for Codex and Antigravity default
     to yes, other extras to no.
   - When everything picked ends up dropped, the list comes back with "Pick a tool to go on."
4. **Setting up.** "Setting things up…" One row per tool: spinner → `✓ connected` /
   `✓ installed and connected` / `✗ couldn't connect`. Install runs first, then the setup plan is
   applied, with backups. Buttons: Details (also `d`) shows the details (files changed,
   commands run, output). On a failure (an install, an update, a connection or a removal) the card
   says why in plain words under the rows, and the buttons are Try again (`r`), Skip (`s`) and
   Details; Continue appears when all are done.
   The tools are looked at all at once when the work starts (one `--version` probe each, 8 seconds
   at most, shared by every later question). A tool that takes more than 4 seconds gets "Still
   checking Codex… Press s to skip it." under the rows and a Skip it button (`s`); skipping stops
   that tool before anything is written and the row reads "skipped, it was slow".
   Details use the width the window has (up to 110 columns) and scroll (wheel, PgUp, PgDn), with
   "↑ more above" and "↓ more below" beside their title. In a window too small for the rows and
   the details together, the details take the card.
   `ctrl+c` here stops the work between files: what the current tool wrote is put back from its
   backup, nothing starts after, the card says "Stopping. One moment." and, after the app
   closes, one line says what happened: "Setup stopped. Nothing was changed." or "Setup stopped.
   Codex was set up; the rest wasn't." A step that does not stop within 4 seconds is named: "Codex
   may not have finished. Run conveno doctor to check." The process then exits at once.
5. **Other computers** (optional). "Have another computer? Sign in and its tools join this one."
   Buttons: "Maybe later" (default), "Sign in". Sign in uses the existing login flow (browser) with
   a waiting animation and a Cancel button (esc too). It shows the code to check and, for when the
   browser does not open, "Didn't open? Go to this page and type the code:" with the page's
   short address (no code in it) on a row of its own; the home Account screen does the same.
   After sign-in a step offers Link this computer. Failure falls back to "Maybe later" with one
   line. Skipped when already signed in, and when nothing was set up.
6. **Done.** "Conveno is ready." in bold, the connected tools as `✓ Name   note` rows, "Open Claude
   Code as usual and try:" with the example in the entry colour (a picked tool's name and another
   picked tool), the signed-in line, a warning for each connected tool that is open ("Claude Code
   is open. Restart it to pick up Conveno."), and the first-run approval notes. Focused button: "Open Conveno" (enter opens the home screen); `q` quits.
   When nothing got connected or removed it does not claim success: "Nothing was set up." with the
   buttons "Back to the list" and "Quit".

## Home

One screen, laid out by breakpoint with the kit (see `kit/index.ts`), using the whole window.

- Header bar: `c● conveno`, what Conveno is doing in the middle ("running · other computers
  connected", "reconnecting…"), counts on the right: `14 open · 2 need you · 1 denied · 2 on
  other computers`.
- Sessions: a titled box with one row per session. This computer first, then each other
  computer under its own heading. Within a computer, sessions are grouped by folder (the
  repository root, else the working folder), with a heading for each folder. In a folder the
  sessions that need you (a question, a permission) or were denied come first, then the rest;
  helpers sit under the session that started them, with a tree prefix, and a helper you started
  sits at the top of its folder. Columns: state glyph, SESSION (tool, name; a helper reads
  `helper · started by <name>`, or `helper · started by you`),
  STATE (the session's status text, such as "waiting for permission: pnpm test", else the state
  word: `working`, `idle`, `waking up · 1 unread`, `when you type`; a session on another computer that
  waits for you reads `waiting for you on <computer>`, and what it asks is not shown), AGE. STATE
  fills the width and AGE sits at the right edge; narrow windows drop AGE. No model column: a
  helper's model shows in its detail. Inside a folder: needs you (and denied) first, then working,
  idle, closed, ties by start time; helpers stay under their starter; folders with something
  waiting for you go to the top. Sessions get their rows first, one line each; messages show only
  in Activity.
- Activity: a titled box under it with the rows left (at most 10 with its border, at least 3
  lines inside), newest last, scrolls with the wheel.
  `12:04  Claude Code → Codex "run the tests in api/"`, `Codex woke up`. With no room for 3
  lines it is hidden and its newest line shows on the status line when nothing more urgent is
  there. `a` opens the whole log as a dialog at any time (wheel and arrows scroll, esc closes).
- Detail of the selected session (state, model, folder, who started it, the question waiting
  on you, last messages, its helpers; for a helper, its whole last answer under "Last answer",
  scrollable; a section that does not fit is cut at the bottom, and left
  out when none of its rows fit): docked on the right at 140 columns and up. Below that,
  space opens it as a dialog titled with the session (the menu's "Show details" too; it is not in
  the menu while the detail is docked); `↑↓` in it move the selection and it
  follows, enter messages the session, space or esc closes it.
- When a message goes from one session to another, the sender's row shows `→` and the
  recipient's `←` for a moment.
- Under 40 columns: "Make the window a bit wider". 40-59: no boxes.
- Status line over the key bar: a toast (it wraps onto up to three rows, taken from the Sessions
  box, and a long one stays longer, up to 10 s), the problem ("Codex needs a quick fix. Press f."), or, when a newer Conveno is out, "Conveno 0.2.2 is
  out. Press u to update." (in the entry colour; a problem comes first).
- Empty: "No AI tools open yet. Open any connected tool and it shows up here."
- Keys: `↑↓` move (or click a row; double-click opens a message), `enter` or `m` message
  (a `DialogPrompt` "Message Codex (api-fix)": the titles of the message and rename
  dialogs always name the session), space details, and `x` remove (it asks in a
  yes/no dialog), `r` rename (a `DialogPrompt` that starts from the name), `n` start a helper, `s` stop a helper (a yes/no dialog, Keep it the default; any background helper on this computer, whoever started it), `u` update Conveno, `c` check setup, `f` fix, `ctrl+p` or `/` menu, `?` all keys, `q` quit
  (sessions keep running). Key bar items are clickable. At 80 columns the bar shows `↑↓ move ·
  enter message · space peek · n new helper · / menu · ? keys · q quit`; keys are dropped lowest
  priority first (`r`, `x`, then `a`), and `q quit` stays. `u update`
  joins the bar, and stays, while an update waits.
- Menu (ctrl+p or `/`), a large dialog you narrow by typing, in groups. A group's heading is a
  quiet sentence-case word in a column left of the group's first row, so a heading costs no row,
  is never selectable and the arrows only visit rows. Filtering keeps the heading on the first
  match of each group; the heading text itself is not searched. A row can also match hidden words
  (daemon, service, background, restart, version). Groups, in order:
  - This session: Send a message · Show details · Rename · Stop this helper (only
    a helper on this computer) · Remove this session. With nothing selected (empty home) the
    group is gone. Show details is also gone while the detail is docked.
  - Team: Start a helper · Show all the activity.
  - Settings: Your tools (`c`, the Check setup screen; its key bar has `s set up again`, which
    closes everything and runs the onboarding from the tool question) · Helper settings (a small
    list of Helper access, Helper models and Helper downloads, each opening over it, so Esc goes
    back to Helper settings, then to the menu) · Account · Other computers. Helper access
    says where questions show: on Conveno's screen and in the window of the session that started
    the helper. Only you answer them.
  - Conveno: Restart Conveno (restarts the background service at once, on the service screen;
    a stopped one is left stopped) · Stop or start Conveno · Update Conveno (`u`, always) ·
    Uninstall Conveno · Quit (Conveno keeps running).
  Every row shows the key home has for it. Every screen and question the menu opens is a dialog
  over it, so Esc comes back. A `DialogSelect` opened with `back` says `esc back` in its key bar, not `esc close`. At 80x24 the menu starts right under the header so it fits whole with a
  helper selected; with a question waiting too it scrolls by one row. `fit-audit` has the menu cases (empty, helper, update,
  filtering).
- Start a helper (`n`): pick a tool (only ones that are set up and can run in the background; one
  tool skips the question), type the task, then a summary with Start, Where (in the background, or
  in a new window; only when a terminal window can open on this computer, `canOpenWindow`), What it
  may do (background only; defaults to Helper access) and Model (typed, empty means the default). Progress while it starts, and a
  failure says why with Try again. The new session appears on the list.
  A tool that is set up but cannot run in the background yet (it needs its add-on, or Node.js) is
  listed greyed with a one-line reason and cannot be picked. `canOpenWindow` is false where no
  window can be seen (`windowBlock` in core: Windows with no desktop session or over SSH, Linux with
  no display and no tmux, a Mac over SSH), so Where is not offered. A refused start is worded from
  core's `SpawnError.code`, never the command-line text (no `--cwd`, no `conveno init`); a missing
  add-on adds `d` to open Helper downloads. Going back a step clears the error.
- Update Conveno (`u`, or the menu): once a day, in the background, the app asks npm for the newest
  `@conveno/cli` (`update.ts`: one plain GET, cached in the data folder, 4 s timeout, silent on every
  error; off with `CONVENO_NO_UPDATE_CHECK=1` or `updateCheck: false` in the settings). A newer one
  shows the status line notice and the `u` key. `u` installs exactly the announced version
  with the package manager that installed Conveno (npm, pnpm, yarn or bun, read from where the
  script lives), with progress. It keeps the background service stopped during the install, then
  starts it from the new files and checks that it runs that version; if it does not, it puts the
  version before back. A failed update starts the service again, unless the person had stopped it.
  `q` and `ctrl+c` do not quit while it works: "Updating. This can't be stopped half way." The result is plain: "Conveno
  0.2.2 is installed. Close Conveno and open it again to use it." When the install method is unknown (npx, a project folder), the dialog
  shows the one command to run. Without a known update, `u` asks npm right then, even when the daily
  check is off.
- Your tools (`c`, the screen that was called Check setup): what `conveno doctor` finds, in plain words, grouped as Conveno, one group per
  tool, Helpers. A line that can be fixed has `fix`: enter fixes that one, `f` all of them, `r`
  checks again.
- Helper downloads: On or Off for letting Conveno download the small add-on Claude Code and Codex
  need to run as helpers (what `conveno init --acp-adapters` sets).
- Other computers: account line, your computers, add one, rename this one (`r`, a `DialogPrompt`;
  another computer is renamed on that computer), remove one (a yes/no dialog, Keep the default),
  `i` shows this computer's list code (not in the key bar: the steps for a list that does not
  match say to press it on the other computer). This computer alone reads "not linked yet", not
  "offline". When the lists do not match, `f` walks through it: what
  happened, then "Use the other list" (type the list code another computer shows) or "Start over on
  this computer" (a yes/no dialog, Keep it the default); after a start over, Link this computer is
  offered first. A computer in the list sees "Add a computer" (a hint only: the new computer does
  the asking), "Web approval" (`w`) and a row for each new computer that wants to link (`c`
  checks it). A computer not in the list sees "Link this computer" (`l`): it asks, then both
  computers show one 8-digit number and the person says yes on each, No in front; esc there
  stops and nothing gets linked. A new computer's request opens as a dialog over any screen
  (`LinkPrompt` in Home): Not me in front, keys ignored for 800 ms, esc puts it off. Signed out: a
  short prompt with "Sign in". The free plan links 2 computers: a third one is turned away, and the
  list offers "Get Pro" (or "Subscribe" after a plan ended) next to the note.
- Stop or start: the stop question says it stays stopped until you start it or log in again.
- After quitting, one line in the normal terminal says whether Conveno still runs or is stopped,
  and the command to change that. Not after an uninstall.
- Account: signing out asks first in a yes/no dialog, "Stay signed in" the default.
- Uninstall: a yes/no dialog ("This removes Conveno from all your AI tools and stops it. Your
  tools keep working as before.", Keep Conveno the default), then Working rows, then exits.

## Code layout

- `tui/kit/`: viewport and breakpoints, theme hook, ticker, `HeaderBar`, `KeyBar`, `TitledBox`,
  `Table`, dialogs (`DialogProvider`, `DialogSelect`, `DialogConfirm`, `DialogPrompt`), `Mark`,
  `Spinner`, `Steps`, `Choices`, `Buttons`, `Toast`, and the card (`CardFrame`, `CardButtons`,
  `useCardFocus`). Pure presentational; no daemon access. `ui.tsx` keeps
  the shared basics (theme, mouse hooks, `ScrollList`, `ScrollView`, `TextBox`).
- `tui/onboarding/`: the steps above, driven by a reducer; side effects through an injected
  `OnboardingDeps` (detect, plan, apply, install, login, runningTools) so tests run with
  fakes.
- `tui/home/`: the home table, its menu and the sub-screens (`parts.tsx` draws them inside
  dialogs), built on `store.ts`, which also folds in activity from `message.received` and
  session status changes.
- Ink and React stay out of `bin.ts`, `hook-entry.ts`, `main.ts` static imports and command
  modules: the app is loaded with `import()` only when it runs. Hooks must not get slower.
