/**
 * The visual kit. Presentational only: no daemon, no store, no screens.
 *
 * How a full-screen page is put together (home, its screens, onboarding):
 *
 * 1. `const { columns, rows, breakpoint } = useViewport()`. Use the whole window: no maximum
 *    width. `tiny` (under 40) shows only a "make the window wider" line. `narrow` (40-59) draws
 *    no borders (`boxed={false}`). `medium` (60-99) and up use titled boxes. Pick columns and
 *    panels from the breakpoint, then lay out to the exact `columns`.
 * 2. Split the rows with `budgetRows(rows, [...])` before drawing: header 1, panels, key bar 1.
 *    Give every panel an exact `height`; nothing may draw more rows than it was given.
 * 3. Top row: `<HeaderBar width={columns} middle="daemon up 3h · relay connected"
 *    counts={[...]} />`. Bottom row: `<KeyBar width={columns} keys={[...]} />` with priorities,
 *    `? keys` last, and `run` or `send` on each key so a click does the same as the key.
 * 4. Panels: `<TitledBox width height title label focused>`. One panel is `focused` (entry-blue
 *    border), the rest are muted. Inside, `boxInner(width, height)` is the room; fill it with a
 *    `Table` (sessions and other lists: columns with `min`, `ideal`, `drop`; `flattenTree` and
 *    `treePrefix` for nesting) or a `ScrollList`/`ScrollView` given exactly that height.
 * 5. The detail panel: when `detailDocked(breakpoint)` (xwide), give it a column on the right,
 *    `detailWidth(columns)` wide, and draw it in a `TitledBox`. Below that it opens as a dialog.
 * 6. Menus, sub-screens, help and questions open as dialogs over the screen, never in its place:
 *    wrap the app once in `<DialogProvider>`, then `useDialog().push(node, { title })`.
 *    `DialogSelect`, `DialogConfirm` and `DialogPrompt` (a line of text) cover the common cases;
 *    any node works.
 *    Esc or a click outside closes the top dialog. Screens read keys with `useKeys` (not Ink's
 *    `useInput`) so they go quiet while a dialog is open; the kit's own pieces already do.
 * 7. Mouse and keys do the same things: table rows (click selects, click again or double-click
 *    opens, the wheel moves), key bar items, buttons, dialog rows and the backdrop. With the mouse
 *    off nothing changes except that clicks do nothing.
 *
 * The onboarding is the exception: a short run of questions drawn as one centred card (`card.tsx`:
 * `CardFrame`, `CardButtons`, `useCardFocus`), not a page that fills the window.
 *
 * Measure text with `cellWidth` and cut it with `cutCells` / `padCells` (or `cut` from ui.tsx):
 * they count terminal cells, so CJK and emoji line up. Cut only what is shown whole somewhere else
 * (a long name in a table row). A URL, code, command, path or error reason goes in `WholeText`,
 * which wraps and never cuts; `wrapRows` gives the rows it takes, for layout.
 */

export { Buttons } from "./buttons.js";
export {
  type CardButtonItem,
  CardButtons,
  type CardFocus,
  CardFrame,
  type CardStage,
  cardInner,
  cardWidth,
  useCardFocus,
  useCardRoom,
  wrapLines,
} from "./card.js";
export { type ChoiceItem, Choices, choiceRows } from "./choices.js";
export {
  DialogConfirm,
  DialogPrompt,
  DialogProvider,
  DialogSelect,
  type DialogSize,
  DraftContext,
  dialogBox,
  useDialog,
  useDialogEntry,
  useDialogRoom,
} from "./dialog.js";
export { HeaderBar, type HeaderCount, type Tone } from "./header-bar.js";
export { KeyBar, type KeyHint, keysWidth } from "./keybar.js";
export { useKeys } from "./layer.js";
export { Mark } from "./mark.js";
export { detailDocked, detailWidth, Overlay } from "./overlay.js";
export { Panel } from "./panel.js";
export { Spinner } from "./spinner.js";
export { type StepRow, Steps, stepsHeight } from "./steps.js";
export { type Cell, type Column, flattenTree, Table, treePrefix } from "./table.js";
export { cellWidth, cutCells, padCells, wrapRows, wrapWords } from "./text.js";
export { type Ticker, TickerProvider } from "./ticker.js";
export { boxInner, TitledBox } from "./titled-box.js";
export { Toast, type ToastTone, toastRows } from "./toast.js";
export {
  atLeast,
  type Breakpoint,
  breakpointOf,
  budgetRows,
  TOO_NARROW,
  TOO_SHORT,
  useViewport,
} from "./viewport.js";
export { WholeText } from "./whole-text.js";
