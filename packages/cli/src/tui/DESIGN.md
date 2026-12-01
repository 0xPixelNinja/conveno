# The Conveno app

`conveno` with no arguments, in a terminal, opens a full-screen app. Every existing command stays.
Not a terminal (piped, CI, `TERM=dumb`), or `--help`: print the help text as today.

Conveno is a connector: you open your CLIs, make one the lead, it hands out work, and the other
sessions wake up and start. The app is the small control panel for that. This file is the spec.

## Rules

- Short, friendly, plain words. Say "lead" (not orchestrator), "sync" (not relay), "in a window"
  (not visible/headless), "ready / needs update / not set up / blocked / not installed" (not
  MCP/hooks). Technical names only in the small "Same as typing `conveno …`" hint.
- Hooks must not get slower. The app is loaded with `import()` from `main.ts` only when it runs.
  Ink and React are never imported by `bin.ts`, `hook-entry.ts`, `main.ts` statically, or any
  command module.
- Colours from `@conveno/brand` tokens. `NO_COLOR` and terminals without colour work: state is
  never shown by colour alone (the words "working" and "idle" carry it). ASCII fallback where the
  theme says Unicode is unsafe (old Windows console).
- Same keys everywhere. Global: `1`–`4` screens, `/` and `Ctrl+K` palette, `?` all keys, `Esc`
  back, `q` quit (sessions keep running; confirm only if a text box has unsent text). Global keys
  are off while a text box has focus.
- Never wraps a row: long names and folders are cut with `…`.
- Mouse works everywhere (tabs, rows, checkboxes, buttons, key bar, palette rows, wheel). Off with
  the Setup extra or `CONVENO_MOUSE=0`.

## Layout

- Top bar: `c● conveno` and a short line for the screen.
- Tabs: `1 Sessions  2 New  3 Devices  4 Setup`. Narrow: `1 Sessions 2 3 4`.
- Body, then the key bar with the screen's main keys and `? all keys`.
- `wide` (≥120 cols): list plus side panel. `normal` (80–119): list only. `narrow` (60–79):
  fewer columns. `tiny` (<60): "Make the window a bit wider".

## Screens

1. Sessions: only sessions that are online, grouped `THIS PC · 4`, `LAPTOP · 2 synced`. Columns:
   marker (◆ lead), name, CLI chip, folder, status (`working` or `idle`). Keys: ↑↓ move, `l` make
   lead (on the lead: clear it), `m` or ⏎ send a message, `r` rename, `x` stop (only for sessions
   Conveno started here), `n` new, `f` or any letter filters. Message and rename use a one-line box
   at the bottom (⏎ sends, Esc cancels). Sessions on other machines can be messaged, not changed.
2. New: one form. CLI list (installed ones), folder, name, task (optional), and an "in a window"
   checkbox (default off: it runs in the background and wakes on messages). Side: steps and the
   matching `conveno spawn …` command.
3. Devices: account line, YOUR MACHINES table, pairing (`p`), remove (`r`, `R`). Without Pro: a
   short pitch and `u` to sign in.
4. Setup: your CLIs (Space picks, ⏎ sets up the picked ones, shows the file changes and asks
   once), Extras (helpers, mouse), CHECKUP. First run (no CLI set up) opens here with every CLI
   that needs it already ticked.

Palette: fuzzy search over every action plus the current screen's commands, with their keys.
