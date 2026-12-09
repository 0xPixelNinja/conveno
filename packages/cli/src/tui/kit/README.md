# The visual kit

Presentational pieces for the Conveno app. No daemon, no store, no screens: props in, frames out.
Import from `./kit/index.js`. Colours come from `useTheme().c`; with no colour nothing emits a
colour code, and state is always a glyph or a word as well. In ASCII mode every glyph has a plain
twin. Run `pnpm --filter @conveno/cli kit-preview` (add `-- --ascii` or `-- --plain`) to see all of
them.

Wrap the app once: `<ThemeProvider><TickerProvider>…</TickerProvider></ThemeProvider>`.

## Ticker

`TickerProvider` gives every animation one shared 80 ms clock. `useTick()` is the tick,
`useMotion()` says whether anything moves, `useElapsed()` counts ticks since this component first
drew. Motion is off (`useTick()` returns `FINAL_TICK`, nothing re-renders) for
`CONVENO_REDUCED_MOTION=1`, `NO_COLOR`, no colour, or no TTY. Tests inject a clock they step.

```tsx
const ticker = createManualTicker();
render(<Kit motion ticker={ticker}><Mark animate /></Kit>); // Kit is in harness.tsx
ticker.step(3); // three ticks later
```

Production: `<TickerProvider>{app}</TickerProvider>`. Force it with `motion={false}`.

## Mark

The logo: a block-drawn `c`, a line, the entry-blue point, and `conveno` under it. `animate` draws
the line in, lights the point, then stops (it never loops); without motion it is the finished mark.
`size="small"` is the inline `c●`. ASCII is `c ----*`. `wordmark={false}` drops the word.

```tsx
<Mark animate />        <Mark size="small" />
```

## Spinner

The mark at work: `c ─●`, `c ──●`, `c ───●`, six cells wide so the label never shifts. `|/-\` in
ASCII. One still frame without motion. `SpinnerCell` is the one-cell version used inside `Steps`.

```tsx
<Spinner label="Setting things up" />
```

## Steps

The working list. Per row: a pulse while `working`, `✓` done, `✗` failed, `·` waiting, `–`
skipped (ASCII `+ x . -`). The note is quiet, right-aligned and cut with `…`. `width` defaults to
the column the page provides.

```tsx
<Steps rows={[{ id: "a", label: "Codex", state: "working", note: "writing settings" }]} />
```

## Choices

Pick from a list. Keys: `↑↓` or `j k` move (disabled rows are skipped), `space` toggles (multi) or
picks (single), `enter` submits. A click toggles a row in multi mode, and picks and submits it in
single mode. `value` is always an array of ids (zero or one in single mode). Multi rows show
`●`/`○` (ASCII `[x]`/`[ ]`); the focused row has `›` (ASCII `>`) and its label in entry blue.
`focusIndex` (with `onFocusChange`) makes focus controlled. `isActive={false}` turns the keys off.

```tsx
<Choices multi items={[{ id: "codex", label: "Codex", hint: "needs an update" }]}
  value={picked} onChange={setPicked} onSubmit={next} />
```

## Buttons

A horizontal choice. `←→` or `tab` / `shift+tab` move the highlight, `enter` submits it, a click
selects and submits that button. The highlighted one is drawn `[ Label ]` in entry blue.

```tsx
<Buttons items={[{ id: "go", label: "Let's set it up" }]} value="go" onChange={set} onSubmit={go} />
```

## Panel

A rounded box (`╭╮╰╯`, ASCII `+-|`). Border in the rule colour, or entry blue with `accent`. `width`
is required and includes the border. An optional bold `title` is the first line.

```tsx
<Panel title="Codex" accent width={34}><Text>working</Text></Panel>
```

## KeyBar

`space pick · enter next · esc back`: keys in bold ink, words in quiet. When the line is short,
keys are dropped whole: lowest `priority` first, the last of equals first. `?` (or `keep: true`) is
never dropped. A key with `run` (a function) or `send` (keys typed into the app) is clickable when
the mouse is on. `fitKeys(keys, width, ascii)` says what fits.

```tsx
<KeyBar keys={[{ k: "enter", label: "send", priority: 2, send: "\r" }, { k: "?", label: "keys" }]} />
```

## Toast

One line with a glyph for its tone (`ok ✓`, `warn !`, `error ✗`, `info i`). It turns quiet after
2.4 s and is gone after 3 s, leaving a blank line so nothing jumps. New `text` restarts it. It runs
on timers, so it leaves even when motion is off. `onDone` fires once when it has gone.

```tsx
<Toast text="Codex is connected" tone="ok" />
```

## Full-screen pages

The header comment in `index.ts` is the recipe. In short: `useViewport()` gives `columns`, `rows`
and the `breakpoint` (`tiny` under 40, `narrow` 40-59 unboxed, `medium` 60-99, `wide` 100-139,
`xwide` 140 and up). There is no maximum width. `budgetRows` splits the rows exactly.

- `HeaderBar`: one row. `c●` and `conveno` on the left, the daemon and relay state in the middle,
  counts on the right (`{ text, tone }`). Short rows drop the last counts, then the middle, never
  the mark.
- `TitledBox`: `╭─ Sessions ──── ↑↓ 14 ─╮`. `focused` gives the entry-blue border, the rest are the
  rule colour. `height` is exact and clips; `grow` takes the rows left. `boxed={false}` for narrow
  windows. `boxInner(width, height)` is the room inside.
- `Table`: columns with `min`, `ideal`, `grow` and `drop` (higher drops first), heading rows for
  groups, a `›` marker and highlight on the selected row, cells cut by terminal cells. Clicks and
  the wheel work like `ScrollList`. `flattenTree` and `treePrefix` give `├─ └─ │` nesting.
- The detail panel: `detailDocked(breakpoint)` is true at xwide, where it gets a column
  `detailWidth(columns)` wide; below that it opens as a dialog. `Overlay` draws anything over the
  screen and blanks what it covers.
- `cellWidth`, `cutCells`, `padCells`: text measured in cells, so CJK and emoji line up.
  `wrapWords` wraps at spaces with no space at the start of a row.

## Dialogs

Menus, sub-screens, help and questions open over the screen. Wrap the app once in
`<DialogProvider>` (App.tsx does). `useDialog()` gives `push(node, { title, label, size,
dismissable, back, onClose })`, `replace`, `pop`, `clear` and `depth`. Inside a dialog,
`useDialogEntry()` acts on that dialog only, even when others opened over it: `close`, `done` (what
an answer calls) and `hold` (while busy, Esc and a click outside leave it open). `back: true` is for
a dialog opened from another one (a menu): its label is `esc back`, a prompt's Cancel reads Back,
and `done` closes the one under it too. Esc or a click outside closes the
top one; a dialog can push another, which hides it (kept mounted, with its state) until it
closes. While one is open the screen under it is drawn faint and without bold (`dimTheme`), its
mouse targets are off, and `useKeys` handlers under it stop. Use `useKeys` instead of Ink's
`useInput` everywhere, so this works. Under 60 columns a dialog takes the whole window. With 256
colours or more (the theme has `shadow`) the window goes dark under a dialog with the screen very
faint on it, and the dialog has a filled panel (the theme's `fill`, which `TitledBox` and `Panel`
paint with) and a one-cell shadow on the right (none below). With 16 colours the screen is bright black,
with no fill and no shadow.

- `DialogSelect`: type to filter, `↑↓`, `enter`; a click selects, a second click picks.
- `DialogConfirm`: `y` / `n`, or the Yes and No buttons (`←→` or tab, `enter`, or clicks). No
  closes only itself; Yes calls `done`.
- `DialogPrompt`: a line of text. `enter` or the action button submits (empty text is ignored),
  Esc or Cancel cancels (`onCancel`). The focus starts in the box; `↓` or tab moves it to the
  buttons, `←→` between them, `enter` presses one, `↑`, shift+tab or typing goes back. Only the
  focused button is highlighted. While a submit runs nothing closes it, a second enter does
  nothing, and Ctrl+C quits. `onSubmit` returning a string keeps it open with that as an
  error under the box. Ctrl+C clears the text, and `useDialog().drafting()` is true while there is
  text, so the shell does not quit then.

```tsx
const dialog = useDialog();
dialog.push(<DialogConfirm message="Stop this helper?" onYes={stop} />, { title: "Stop helper" });
```

The terminal reports clicks and the wheel, not plain pointer moves, so there is no hover.

## Testing

`harness.tsx` has `Kit` (theme and ticker in one wrapper: `ascii`, `colour`, `motion`, `ticker`),
`testTheme`, and `renderAt(tree, columns, rows)`, which renders at any size (ink-testing-library is
fixed at 100 columns) and has `stdout.resize()` and a `stdin` to type into. Motion is off unless a test passes `motion` with a manual ticker. After
`ticker.step()`, `await flush()` from `../test-helpers.js` before reading the frame.

## The centred card

`card.tsx` is for a short run of questions that should not fill the window (the onboarding): `CardFrame` draws one rounded card, centred, with the header line, the progress dots and the key bar; `CardButtons` draws its buttons; `useCardFocus` is the one focus model (a list, then a row of buttons; see "Keys and focus" in `tui/DESIGN.md`). Give `CardFrame` the rows the body needs (`need`); the body reads its room with `useCardRoom()`.
