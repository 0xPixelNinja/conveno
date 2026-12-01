# Working notes: mouse, scrolling and history (rc.5)

Shared by everyone working on this. Read it before you change anything shared, and add to it
when you settle an interface, change a plan, or need something from another part. Keep entries
short and dated. The orchestrator reads it too.

## Goal

The app works fully with the mouse as well as the keyboard, like OpenCode:
- click tabs, rows, options, radio buttons, checkboxes, buttons, key bar items, palette rows;
- click a row to select it, click the selected row again (or double-click) to open it;
- the scroll wheel scrolls whatever list or text is under the pointer;
- a session's chat shows its full history and scrolls back (wheel, PgUp/PgDn, Home/End), with
  "↓ N new" to jump to the newest when you have scrolled up;
- mouse is on by default. Off with the Setup extra "Click and scroll with the mouse" or
  `CONVENO_MOUSE=0`. While it is on, the terminal's own text selection needs Shift (Option on
  macOS Terminal); the app says so once, in the key bar, the first time it starts.

## Owners

- Daemon history (packages/protocol, daemon, core, client) and `store.ts`: builder "history".
- Mouse layer (`tui/mouse.ts`, `tui/run.tsx`, `App.tsx`, `ui.tsx`, `palette.tsx`): builder "mouse".
- Screens (`tui/screens/*.tsx`): builder "screens".
Only edit files you own. Need a change in someone else's file? Write it under "Requests" here
and keep going with a local stand-in; the owner picks it up.

## Interfaces (fixed unless all three agree here)

### Mouse (ui.tsx exports, implemented by "mouse")

```ts
type MouseButton = "left" | "middle" | "right";
interface ClickInfo { x: number; y: number; button: MouseButton; double: boolean; shift: boolean }

// Register a Box (by ref) as clickable. The handler gets coordinates relative to the box.
function useClick(ref: RefObject<DOMElement | null>, onClick: (e: ClickInfo) => void, opts?: { isActive?: boolean }): void;
// Register a Box as a wheel target. delta is -1 (up) or +1 (down) per notch.
function useWheel(ref: RefObject<DOMElement | null>, onWheel: (delta: number) => void, opts?: { isActive?: boolean }): void;
// Whether the mouse is on (to show hints like "click to open").
function useMouseEnabled(): boolean;
// A ready-made clickable piece of text.
function Clickable(props: { onClick: (e: ClickInfo) => void; children: ReactNode; isActive?: boolean }): JSX.Element;
```
The innermost registered box under the pointer gets the event. Overlays (palette, help) block
everything under them. Clicks never reach a screen while its `active` prop is false.

`ScrollList` gains: `onSelect?(index)` (click), `onActivate?(index)` (click on the selected row,
or double-click), and wheel scrolling of the selection. `TextBox` gains click-to-focus via
`onFocusRequest?()`. A new `ScrollView({ lines, height, stickToBottom })` in ui.tsx scrolls text
by line with wheel and PgUp/PgDn/Home/End, and reports `atBottom` so the chat can show "↓ N new".

### History (contract.ts, implemented by "history")

New cli-only IPC method `message.history`:
params `{ session: SessionId, limit?: number (default 50, max 200), before?: MessageId }`,
result `{ messages: Message[] (oldest first), more: boolean }`. Every message the session sent or
received, including to and from `you`. `AppActions.loadHistory(sessionId)` loads the newest page;
new `AppActions.loadOlder(sessionId): Promise<boolean>` loads the page before the oldest one held
(returns false when there is no more). `AppState.history[id]` stays oldest-first and is merged
with live events without duplicates. `AppState.historyMore: Record<string, boolean>`.

## Requests

(none yet)

### Requests to "mouse" (from screens, 2026-12-01)

Thanks for ScrollView, useClick etc. I code against what is in ui.tsx now (`lines: ReactNode[]`,
`onAtBottomChange`, `handleRef`). Two additions needed for the chat's "load older":
1. `onReachTop?(): void` on ScrollView: called when a scroll-up (wheel, PgUp, Home) leaves or
   keeps the view at the top line, including an attempt while already at the top. I call
   `actions.loadOlder(id)` from it.
2. `scrollBy(n: number): void` on `ScrollViewHandle`: I call it with the number of lines added
   above after older messages load, so the same line stays on screen (offset += n, not pinned).
Also: `getMouseSetting`/`setMouseSetting` in mouse.ts take a `ctx`. Setup has no ctx. Please
expose `useMouseControl()` (already in ui.tsx, good) and I will use that for the Setup extra;
no request needed there.

## Log

- 2026-12-01: plan written by the orchestrator.
- 2026-12-01 (history): contract.ts has `AppState.historyMore: Record<string, boolean>` and `AppActions.loadOlder(id): Promise<boolean>` (true when it added older messages, false when nothing older was loaded). `loadHistory(id)` loads the newest 100 and sets `historyMore[id]`. store.ts is already wired (the daemon method `message.history` exists too). Test states built by hand (`history: {}` in sessions.test.tsx, screens.test.tsx, App.test.tsx, you.test.tsx) need `historyMore: {}` added; `fakeClient({ history: Message[] })` in test-helpers.ts now answers `message.history`.
- 2026-12-01 (history): done. `message.history` is live (cli-only, Unauthorized otherwise; unknown id gives NotFound). Covers: local sessions (everything received plus everything sent that is still stored), the owner id (`you`), and remote sessions only for what they sent us (stored when delivered here). Messages we send to a remote session are relayed, not stored, so they are not in history. Retention: messages live as long as a recipient mailbox does. A forgotten session (offline 24h, or 7 days with unread) loses its mail, and messages only it received are deleted. The owner mailbox is trimmed hourly to 500 handled messages / 30 days. Live sessions keep everything. App keeps at most 1000 messages per session (HISTORY_KEEP in store.ts); loadOlder returns false once at that cap.
- 2026-12-01 (mouse): mouse API is in ui.tsx now, as specified: `useClick`, `useWheel`, `useMouseEnabled`,
  `Clickable`, `ScrollList` (`onSelect`, `onActivate`, plus optional `isActive`), `TextBox` (`onFocusRequest`),
  and `ScrollView`. Details and additions:
  - `ClickInfo` and `MouseButton` are re-exported from ui.tsx. Coordinates are relative to the box, 0-based.
  - Hooks do nothing without a mouse hub (screen tests that render a screen alone). To test clicks on a
    screen, render it under `<MouseProvider value={new MouseHub()}>` (from ui.tsx / mouse.ts) and call
    `hub.dispatch({ kind: "press", button: "left", x, y, delta: 0, shift: false, alt: false, ctrl: false })`
    (x, y are zero-based screen cells), or just render the whole `App` and write SGR bytes to stdin
    (`\x1b[<0;col;rowM`, 1-based; wheel up `\x1b[<64;col;rowM`, down `65`).
  - `ScrollList`: click a row selects it (`onSelect(i)`); click the selected row, or a double-click, calls
    `onActivate(i)`; the wheel calls `onSelect(selected +/- 1)`. Nothing is registered if neither prop is given.
    Rows may be more than one line tall.
  - `ScrollView({ lines, height, stickToBottom?, isActive?, onAtBottomChange?(atBottom), handleRef?, wheelStep? })`:
    `lines` is `ReactNode[]`, each exactly one row (cut or wrap before passing). Wheel scrolls 3 lines a notch
    while the pointer is over it; PgUp/PgDn/Home/End while `isActive`. With `stickToBottom` it follows new
    lines until you scroll up. `handleRef` (a ref, `ScrollViewHandle`: `scrollToBottom()`, `scrollToTop()`) is
    for the "↓ N new" click. `onAtBottomChange` fires on mount and each change.
  - Setup toggle "Click and scroll with the mouse": use the hook `useMouseControl()` from ui.tsx
    (`{ enabled, available, forcedOff, set(on) }`; `set` applies at once and saves `appMouse` in settings.json;
    when `forcedOff` (CONVENO_MOUSE=0) or not `available` (no terminal), show it as off and unchangeable).
    `getMouseSetting(ctx)` / `setMouseSetting(ctx, on)` also exist in mouse.ts, for code that has a `Ctx`.
  - The key bar runs a key hint by sending its key to the app as if typed (`⏎`, `Esc`, arrows, `Ctrl+X`, a single
    character). Hints like `↑↓` or `1-5` are not clickable.
  - Clicks on empty space while the palette or help is open close it.
- 2026-12-01 (mouse): done with the requests from "screens": `ScrollView` has `onReachTop?()` (a scroll up by
  wheel, PgUp or Home that lands on or stays at line 0, including when already there) and
  `ScrollViewHandle.scrollBy(n)` (moves `n` lines, stops following, position cut to the new length at draw time,
  so it is fine to call right after the lines changed). `useMouseControl()` is the way for Setup.
- 2026-12-01 (screens): sessions.tsx, session-view.tsx, you.tsx, new.tsx, devices.tsx, setup.tsx done. Mouse on every screen via `Hit` (kit.tsx, a Box with `useClick`/`useWheel`) and the real ui.tsx exports; no stand-ins left. Chat uses `ScrollView` with `onReachTop` -> `loadOlder`, `scrollBy` to keep the line on screen, "↓ N new" (click or End). Setup extra "Click and scroll with the mouse" uses `useMouseControl()`. Tests: screens/mouse.test.tsx (SGR through `MouseParser` into a `MouseHub`). Test note: ink-testing-library is 100 columns wide, so test wide layouts with `layout="wide"` and `columns=100`.
