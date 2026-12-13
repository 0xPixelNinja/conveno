# Conveno terminal design

How the `conveno` CLI looks and reads. Colours come from `../tokens.json` (`ansi`, `color`). The machine-readable form is `terminal-theme.json`.

The CLI should read like minutes: who, what, when, decided. Plain words, aligned columns, no emoji, no decoration.

## 1. Roles

The code asks for a role, never a colour. Every role has a truecolor value for dark and light terminals, an xterm-256 index, and a 16-colour SGR code.

| Role | Meaning | Truecolor dark | Truecolor light | 256 dark / light | 16-colour |
|---|---|---|---|---|---|
| `entry` | The accent. Live tier, links, the spinner's point | `#8CA6FF` | `#2346D9` | 111 / 26 | `34` blue |
| `stamp` | Needs the person: waiting on a question | `#FFB547` | `#9A5700` | 215 / 130 | `33` yellow |
| `ok` | Healthy, done, answered | `#7BD88F` | `#1E7B3A` | 114 / 28 | `32` green |
| `warn` | Works, but will bite later. Always followed by a fix | `#FFB547` | `#8A5200` | 215 / 94 | `33` yellow |
| `error` | Failed. Always says what happened and how to fix it | `#F2777A` | `#B3202A` | 210 / 124 | `31` red |
| `info` | Neutral facts worth a second look: versions, counts | `#6FD3E8` | `#0A6C82` | 117 / 30 | `36` cyan |
| `quiet` | Timestamps, column heads, hints, separators, idle and offline | `#7F8EA1` | `#5C6A7B` | 245 / 242 | `90` bright black |
| `ink` | Primary text, busy dot | `#D5DEE8` | `#111B28` | 253 / 234 | `39` default fg |

Rules:

- `ink` is the terminal's default foreground. Never set it, except with bold.
- Bold (SGR 1) is for session names and the one key phrase of a line. It is never the only signal.
- Dim (SGR 2) is not used. `quiet` is a real colour, because dim renders inconsistently.
- Underline (SGR 4) is for URLs only.
- `stamp` and `warn` share a hue on purpose. Context separates them: `stamp` is for waiting, `warn` is always paired with `!` and a fix line.
- `entry` is for the live tier, links, and the spinner's point (the mark's point) only; it is never used for decoration, headings, commands or the prompt. Commands are bold ink; the prompt `›` is `quiet`. Section titles are plain bold or quiet.
- Colour is never the only carrier of meaning. Every colour sits beside a glyph or a word (`!`, `x`, `waiting`, `helper`).
- The version is shown in `info` (`conveno 0.1.1` in `--help`). `conveno --version` alone prints the bare version, no colour.
- Reset (SGR 0) at the end of every coloured span and every line, so a crash never leaves the terminal tinted.
- Background colours are never set in plain output. The full-screen app sets one: the selected-row highlight.

### Background detection

Choose the `dark` or `light` column by, in order: `CONVENO_THEME=dark|light`; `COLORFGBG` (background 7 or 15 means light); an OSC 11 query with a 100 ms timeout when stdout is a TTY. Default is dark. 256 and 16-colour modes use the same choice.

## 2. Colour depth, NO_COLOR, FORCE_COLOR, COLORTERM

Resolve once at startup, first match wins:

1. `NO_COLOR` set and non-empty: no colour and no bold. Glyphs stay.
2. `FORCE_COLOR`: `0` or `false` is off. `1` is 16-colour, `2` is 256, `3` is truecolor. Empty or `true` is at least 16-colour, then raised by step 5 or 6. It overrides the TTY check, but never `NO_COLOR`.
3. `--no-color` / `--color` flags override steps 2 to 4 for that run.
4. stdout is not a TTY: no colour (so pipes and logs are clean). Applies to stderr separately: errors are coloured only if stderr is a TTY.
5. `COLORTERM` is `truecolor` or `24bit`: truecolor.
6. `TERM` is `dumb` or unset: no colour. `TERM` ends in `256color`: 256. Anything else: 16.
7. Windows: Windows Terminal (`WT_SESSION`) and get truecolor. Classic conhost on Windows 10 build 18362 (1903) or later gets 256 colours; older Windows gets 16.

With no colour, output is still complete and aligned: the glyphs and words carry the meaning, which is why every state has both.

Machine output (`--json`) never contains escape codes.

## 3. Glyphs, status shapes and the spinner

Glyphs come from `tokens.terminal.glyphs`; their colours from `tokens.terminal.glyphColors`. Nothing outside this table is used as a symbol.

| Meaning | Unicode | ASCII | Colour role |
|---|---|---|---|
| ok, done, healthy | `✓` | `+` | `ok` |
| warning | `!` | `!` | `warn` |
| error | `x` | `x` | `error` |
| info | `i` | `i` | `info` |
| prompt, quoted reply | `›` | `>` | `quiet` |
| bullet, separator | `·` | `.` | `quiet` |
| busy | `●` | `*` | `ink` |
| waiting | `◉` | `@` | `stamp` |
| idle | `○` | `o` | `quiet` |
| offline | `-` | `-` | `quiet` |
| arrow, routed to | `→` | `->` | `quiet` |
| rule | `─` | `-` | `quiet` |

Status shapes are exactly `tokens.status.shapes` (a helper's row ends with `helper · started by <name>`), the same five shapes the `status-*` icons and the UI chips use: busy is a filled dot (ink), idle a ring (quiet), waiting a dot inside a ring (stamp, `◉`), offline a short dash (quiet), error a two-stroke cross (error, `x`).

Plain command output has no emoji, no box-drawing frames, and no vertical margin glyph. The full-screen app is the one place boxes are used (section 4). Quoted blocks are set off with a `─` rule line and a two-space indent. Truncation is plain `...`.

Use Unicode when the locale is UTF-8 (`LC_ALL`, `LC_CTYPE`, `LANG` contains `UTF-8`) and `TERM` is not `linux`, or on Windows 10 build 18362 (1903) or later, classic console included. Otherwise use ASCII. `CONVENO_ASCII=1` forces ASCII; `CONVENO_ASCII=0` forces Unicode.

### Spinner: entry-write

The spinner draws the mark being written: the `c`, an entry running out from it, then the point lands. Frames (`tokens.terminal.spinner`), 120 ms per frame, looping:

```text
c
c─
c──
c───
c─── ●
c─── ●
```

ASCII frames: `c`, `c-`, `c--`, `c---`, `c--- *`, `c--- *`. Colour: the `c` and the entry line are `quiet`, the point `●` is `entry` (it is the mark's point, a sanctioned use). Drawn in place with `\r`.

- Show it only after 400 ms of waiting (`showAfterMs`). Faster work prints no spinner.
- It always ends by replacing the line with a final `✓`, `!` or `x` result line.
- Static line, no animation: when `CONVENO_REDUCED_MOTION=1`, when `NO_COLOR` is set, or when stdout is not a TTY. Print the line once as `c─── ●  Waiting for the other computer`.

## 4. Layout

- Two-space indent for anything under a heading line. Second level is four spaces.
- Width is `min(columns, 100)`. Below 60 columns, drop optional columns in this order: `LAST ENTRY`, `CLI`, `STATE`. Never wrap a table row; truncate instead.
- Columns are separated by at least two spaces. Pad every cell to the widest value in its column. Left-align text, right-align counts and sizes.
- Column heads are uppercase, `quiet`, indented to match their column. Only tables get heads.
- Truncate in the middle with `...` for paths (`~/code/.../migrate/20261127.rb`) and at the end for names. Never truncate ids, versions, or timestamps.
- Session names are `cli@project-n`, always whole. The name column is as wide as the longest name.
- Timestamps are local time, 24-hour `HH:MM:SS`, `quiet`. Dates appear only when the day is not today (`2026-11-20`). Durations: `3h 12m`, `00:02:14` for running clocks, `09:42 left` for countdowns.
- Paths shorten the home directory to `~`. Show the exact path whenever a file will be changed.
- Blank line between blocks. No blank line at the start. One trailing blank line is not printed.
- Tables group by computer when more than one computer is linked: computer name in bold, `(this computer)` quiet, then its rows.
- A helper's row ends with `helper · started by <name>`, or `helper · started by you`. Rows use the status glyph for their state (section 3): ink `●` busy, quiet `○` idle, yellow `◉` waiting, quiet `-` offline, red `x` error.
- Counts come last: `7 ok, 1 warning, 0 problems`. Singular and plural are correct (`1 warning`).
- Standard output holds results; warnings, errors and prompts go to stderr, so `conveno status | cat` stays clean.

### Plain output and the full-screen app

Two kinds of screen, two layouts.

Plain command output (`status`, `doctor`, `link`, `login`, errors) is everything above: unboxed, width `min(columns, 100)`, printed once.

The full-screen app (`conveno` with no command: home, every screen it opens, and the setup flow) uses the whole window and draws titled boxes:

- No maximum width. The layout follows the window size, by breakpoint:
  - under 40 columns: only a line asking for a wider window;
  - 40 to 59: one column, no borders, optional columns dropped;
  - 60 to 99: titled boxes, one column;
  - 100 to 139: every table column; the detail panel opens over the screen;
  - 140 and up: the detail panel is docked on the right.
- One header row: the mark `c●` and `conveno` on the left, daemon and relay state in the middle, counts on the right (`14 open · 2 need you · 1 denied`). When it is short, the last counts go first, then the middle. The mark always stays.
- Panels are rounded boxes with the title in the top border and an optional quiet label on the right: `╭─ Sessions ──── ↑↓ 14 ─╮`. ASCII: `+- Sessions ---- Up/Down 14 -+`. The focused panel's border is `entry` (it is the focus ring); every other border is `quiet`. Titles are bold ink.
- Every panel gets an exact number of rows and clips what does not fit. Rows never overlap.
- Lists are one row per item. The selected row has `›` and the highlight. Nested rows use `├─ └─ │` (ASCII `+- `- |`).
- One footer row of keys: key in bold ink, word in `quiet`, `·` between. When it is short, the least used keys go first; `? keys` always stays.
- Menus, sub-screens, help and questions open as dialogs over the screen: a rounded box with the `entry` border, the screen behind it drawn in `quiet`. Esc closes the top one. Under 60 columns a dialog takes the whole window.
- Everything works with keys alone. With the mouse on, a click does what the matching key does: select a row, open it (a second click or a double-click), press a key in the footer, a button, a dialog row. A click outside a dialog closes it. The wheel scrolls.
- Text is measured in terminal cells, so CJK and emoji line up. Cut text ends with `…` (`...` in ASCII).

## 5. Message formats

### Success

```text
✓ <What was done, past tense>. <Optional second sentence: what to do next.>
  <quiet detail line>
```

One `✓` line per completed step. The final line is `✓ Done.` in bold, then the duration (`Done. 2.4s`), then detail lines with the next steps. Next steps are commands in bold ink, each on its own line.

### Warning

```text
! <What is wrong, with the object named>.
  why  <One line: the cause>
  fix  <Imperative sentence with the exact command in bold ink>
```

`why` is optional. `fix` is required. A warning never stops the command and the exit code stays 0, unless `--strict` is set (then 2).

### Error

```text
x <What happened, in one line, object named>
  <One or two lines of detail: what Conveno saw and what still works>
  fix  <Imperative sentence with the exact command>
  <Optional: Did you mean ...?>

exit 1 · ref <e_code>
```

Rules: first line says what happened, not what went wrong in the abstract. Second part says the consequence. `fix` gives something to do. The `ref` is for support and matches the log. No stack traces unless `--debug`. No "Oops", no "Something went wrong", no exclamation marks, no blame.

Exit codes: `0` ok, `1` the command failed, `2` usage error or `--strict` warning, `3` needs sign-in, `4` relay unreachable.

### Prompts

```text
› <Question in sentence case>? [Y/n] 
```

- `›` is `quiet`. The question is ink. The choices are `quiet`.
- Capital letter is the default. `Enter` takes it. Destructive actions default to `N`.
- Numbered choices print as `1  Option` in a margin; the prompt shows the range `[1-3, or type a reply]`.
- Free text shows a quiet default in brackets: `› Computer name [macbook-air]`.
- The answer typed by the user stays on the prompt line. After answering, print one `✓` result line.
- Without a TTY and without `--yes`, never hang: fail with exit 2, `x Needs a terminal to confirm`, `fix  Run again with --yes`.
- `init` always shows the exact file changes before asking. Never ask for consent to something not yet shown.

## 6. Copy voice

- Write like a secretary taking minutes: who, what, when, decided.
- Name the object every time: `codex@api-2`, `~/.claude.json`, `T-0042`. Not "the session", not "the file".
- Past tense for what Conveno did (`Wrote`, `Linked`, `Answered`). Present for state (`running`, `waiting`). Imperative for fixes (`Run`, `Restart`).
- Sentence case. No title case, no all caps except column heads.
- Commands to run are always written out in full, in bold ink, with no surrounding quotes.
- Numbers have units: `10s`, `212 bytes`, `2 days`.
- Do not say: please, simply, just, easy, magic, seamless, oops, awesome, successfully. No emoji. No exclamation marks.
- Say "end-to-end encrypted" or "the relay sees only ciphertext". Do not say "secure" without saying how.
- Say `helper`, `handoff`, `delivery tier`, `computer`, `linking`. Do not invent synonyms.

## 7. Delivery tiers in text

| Tier | Written as | Role |
|---|---|---|
| live | `live` | `entry` |
| next turn | `next turn` | ink |
| ACP | `ACP` | ink |
| inbox | `inbox` | `quiet` |

## 8. Examples

Real screens are in `packages/cli/src/tui/DESIGN.md`.
