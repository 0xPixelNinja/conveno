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

## Wire

A connector of `─` or `│`, quiet colour. `length` counts cells. `dotAt` puts the entry-blue `●` on a
cell. `from` and `to` bend the ends into rounded corners, toward the side you name (`up`, `down`,
`left`, `right`). `useTravel(trigger, length)` returns the cell a dot is on, moving one cell per
tick each time `trigger` changes, then `null`; it is always `null` without motion.

```tsx
const dot = useTravel(lastMessageId, 20);
<Wire length={20} direction="right" from="down" to="up" dotAt={dot} />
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
the `Frame` column.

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

## Frame

The full-screen layout: a centred column (`width`, max 76 by default), a bold title, a quiet
subtitle, the body, and the `KeyBar` at the bottom. Under 60 columns it only shows "Make the window
a bit wider". It follows terminal resizes. Children can read the column width with
`useFrameWidth()`; `useTerminalSize()` gives columns and rows.

```tsx
<Frame title="Which AI tools do you use?" keys={[{ k: "enter", label: "next" }]}>…</Frame>
```

## Panel

A rounded box (`╭╮╰╯`, ASCII `+-|`). Border in the rule colour, or entry blue with `accent`. `width`
is required and includes the border. An optional bold `title` is the first line.

```tsx
<Panel title="Codex" accent width={34}><Text>working</Text></Panel>
```

## KeyBar

`space pick · enter next · esc back`: keys in bold ink, words in quiet. Keys that do not fit are
dropped whole from the end. `Frame` draws one for you; use it alone for a text box's own hints.

```tsx
<KeyBar keys={[{ k: "enter", label: "send" }, { k: "esc", label: "cancel" }]} />
```

## Toast

One line with a glyph for its tone (`ok ✓`, `warn !`, `error ✗`, `info i`). It turns quiet after
2.4 s and is gone after 3 s, leaving a blank line so nothing jumps. New `text` restarts it. It runs
on timers, so it leaves even when motion is off. `onDone` fires once when it has gone.

```tsx
<Toast text="Codex is connected" tone="ok" />
```

## Testing

`harness.tsx` has `Kit` (theme and ticker in one wrapper: `ascii`, `colour`, `motion`, `ticker`)
and `testTheme`. Motion is off unless a test passes `motion` with a manual ticker. After
`ticker.step()`, `await flush()` from `../test-helpers.js` before reading the frame.

## Bus

One vertical trunk with wires joining it from the side: the lead's wire from the left edge (`leftAt`)
or from a card above (`topIn`), and one branch per row in `branches` toward the right edge. Corners and
T joins are picked from what meets in each cell (ASCII: `+ - |`). `dot` puts the entry-blue point on
one `[row, column]` cell. `busPath(geometry, from, to)` lists the cells between two nodes (`"lead"` or a
branch index), going through the lead's junction between two branches, so `useTravel(id, path.length)`
can walk a point along it. The switchboard is built on it.

```tsx
<Bus width={11} height={10} trunkX={5} top={2} bottom={7} leftAt={4} branches={[2, 7]} dot={[4, 1]} />
```
