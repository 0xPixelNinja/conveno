# The Conveno app

`conveno` with no arguments, in a terminal, opens a full-screen app. Every existing command stays.
Not a terminal (piped, CI, `TERM=dumb`), or `--help`: print the help text as today.

Mockups: the "Conveno App" design canvas (owner has the link). This file is the build spec.

## Rules

- Short, friendly, plain words. Say "lead" (not orchestrator), "sync" (not relay), "always on",
  "one task", "in a new window" (not ACP/headless/visible), "live view" (not peek), "ready /
  needs update / not set up / blocked / not installed" (not MCP/hooks). Technical names only in
  the small "Same as typing `conveno …`" hint.
- Hooks must not get slower. The app is loaded with `import()` from `main.ts` only when it runs.
  Ink and React are never imported by `bin.ts`, `hook-entry.ts`, `main.ts` statically, or any
  command module.
- Colours from `@conveno/brand` tokens. `NO_COLOR` and terminals without colour work: state is
  never shown by colour alone (words like "working", "2 new" carry it). ASCII fallback where the
  theme says Unicode is unsafe (old Windows console).
- Same keys everywhere. Global: `1`–`5` screens, `/` and `Ctrl+K` palette, `?` all keys, `Esc`
  back, `q` quit (sessions keep running; confirm only if a text box has unsent text). Global keys
  are off while a text box has focus.
- Never wraps a row: long names and folders are cut with `…`.

## Layout

- Top bar: `c● conveno`, a short line for the screen, and on the right `● N need you` (amber)
  when tickets or permission requests wait for the owner. Same on every screen.
- Tabs: `1 Sessions  2 You (N)  3 New  4 Devices  5 Setup`. Narrow: `1 Sessions 2 3 4 5`.
- Body, then the key bar with the screen's 5–7 main keys and `? all keys`.
- `wide` (≥120 cols): list plus side panel. `normal` (80–119): list only, ⏎ opens details full
  screen. `narrow` (60–79): fewer columns. `tiny` (<60): "Make the window a bit wider".
- Lists scroll with the selection, group by machine, and filter as you type on Sessions.

## Screens

1. Sessions: grouped `THIS PC · 4`, `LAPTOP · 2 synced`. Columns: marker (◆ lead), name, CLI chip
   (cl cx oc ag gr cu cp), folder, status (`working`, `waiting`, `N new`, `offline 3m`), auto
   (on/off). Side panel: name, `lead · folder · started 41m ago`, LATEST messages, RIGHT NOW (status
   text). Keys: ↑↓ move, ⏎ open, m message, n new worker, a auto, x stop, / search, ? keys, q quit.
   Opening a session: tabs Chat / Live view / Info, a message box at the bottom
   (⏎ send, Shift+⏎ new line). After sending to a busy session: "It gets this when it finishes its
   current step."
2. You: NEEDS YOU cards (questions with `1`–`9` options or typed answer; permission requests with
   `y` allow once, `n` deny, and the time left). MESSAGES to you with a reply box. Side: OPEN and
   DONE TODAY.
3. New: CLI list (installed ones, "sign in first" when not signed in), folder, how it runs
   (Always on = acp, In a new window = visible, One task = headless), name, task, auto. Side: steps
   after ⏎ and the matching `conveno spawn …` command.
4. Devices: account line, YOUR MACHINES table, "We only see machine names and message sizes. Never
   what's inside." Pair panel (`p`): step 1 tells the other machine to run `conveno devices join`;
   once it joins, this machine shows its own 8-digit code (in two groups of four) and the other
   machine shows a different one. You type the other machine's code into the box here (⏎ sends,
   Esc stops and nothing gets linked); a wrong code says so and you can try again. The code runs
   out after five minutes. `r` removes a machine (confirm), `R` removes all (opens the browser
   sign-in, as `conveno devices reset`). Without Pro: a short pitch and `u` to sign in.
5. Setup: CLI checklist (Space pick, ⏎ set up/fix, shows the file changes and asks once), EXTRAS,
   CHECKUP (same checks as `conveno doctor`). First run (no CLI set up) opens here.

Keys: Esc is back or close everywhere (overlay, then sub-view, then filter or draft). A screen
that uses some keys itself (`1`–`9` on a question, `y`/`n` on a confirmation) claims only those; a
text box claims all of them. Ctrl+C clears unsent text first ("Press Ctrl+C again to quit"), then
quits. Reading: showing a message on You marks it read, which drives `You (N)` and `● N need you`
(open questions plus unread messages).

Palette: fuzzy search over every action plus the current screen's commands, with their keys.

## The owner in the mesh

Sessions can message the owner with the recipient `you`, and ask the owner with `ask` to `you`.
The app shows them on screen 2. The owner's messages show to sessions as from `you`.
