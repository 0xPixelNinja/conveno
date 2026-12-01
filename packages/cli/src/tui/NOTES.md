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

## Log

- 2026-12-01: plan written by the orchestrator.
