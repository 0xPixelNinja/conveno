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
 * 5. The detail panel: `detailModeFor(breakpoint)`. `docked` (xwide): give it a column on the
 *    right and draw `<Detail mode="docked">`. `overlay` (wide, medium): draw it over the screen.
 *    `screen` (narrow): it takes the window.
 * 6. Menus, sub-screens, help and questions open as dialogs over the screen, never in its place:
 *    wrap the app once in `<DialogProvider>`, then `useDialog().push(node, { title })`.
 *    `DialogSelect`, `DialogConfirm` and `DialogAlert` cover the common cases; any node works.
 *    Esc or a click outside closes the top dialog. Screens read keys with `useKeys` (not Ink's
 *    `useInput`) so they go quiet while a dialog is open; the kit's own pieces already do.
 * 7. Mouse and keys do the same things: table rows (click selects, click again or double-click
 *    opens, the wheel moves), key bar items, buttons, dialog rows and the backdrop. With the mouse
 *    off nothing changes except that clicks do nothing.
 *
 * Measure text with `cellWidth` and cut it with `cutCells` / `padCells` (or `cut` from ui.tsx):
 * they count terminal cells, so CJK and emoji line up.
 */

export {
  Bus,
  type BusGeometry,
  type BusNode,
  type BusProps,
  busCells,
  busPath,
} from "./bus.js";
export { type ButtonItem, Buttons, type ButtonsProps } from "./buttons.js";
export { type ChoiceItem, Choices, type ChoicesProps } from "./choices.js";
export {
  DIALOG_WIDTH,
  DialogAlert,
  type DialogAlertProps,
  type DialogApi,
  DialogConfirm,
  type DialogConfirmProps,
  type DialogOptions,
  DialogProvider,
  DialogSelect,
  type DialogSelectProps,
  type DialogSize,
  dialogBox,
  dimTheme,
  useDialog,
  useDialogRoom,
} from "./dialog.js";
export {
  FRAME_MAX,
  FRAME_MIN,
  Frame,
  type FrameProps,
  TOO_NARROW,
  useTerminalSize,
} from "./frame.js";
export {
  HeaderBar,
  type HeaderBarProps,
  type HeaderCount,
  type HeaderPlan,
  planHeader,
  type Tone,
} from "./header-bar.js";
export { fitKeys, KeyBar, type KeyBarProps, type KeyHint } from "./keybar.js";
export { LayerContext, useKeys, useLayerActive } from "./layer.js";
export { Mark, type MarkProps, markFinalTick } from "./mark.js";
export {
  BLANK,
  Detail,
  type DetailMode,
  type DetailProps,
  detailModeFor,
  detailWidth,
  Overlay,
  type OverlayProps,
} from "./overlay.js";
export { Panel, type PanelProps } from "./panel.js";
export { SPINNER_WIDTH, Spinner, SpinnerCell } from "./spinner.js";
export { type StepRow, type StepState, Steps, type StepsProps } from "./steps.js";
export {
  type Cell,
  COL_GAP,
  type Column,
  flattenTree,
  MARKER_W,
  type PlacedColumn,
  placeColumns,
  Table,
  type TableProps,
  type TreeRow,
  treePrefix,
} from "./table.js";
export { cellWidth, cutCells, padCells } from "./text.js";
export {
  createIntervalTicker,
  createManualTicker,
  FINAL_TICK,
  type ManualTicker,
  motionAllowed,
  TICK_MS,
  type Ticker,
  TickerProvider,
  type TickerProviderProps,
  useElapsed,
  useMotion,
  useTick,
} from "./ticker.js";
export { boxInner, TitledBox, type TitledBoxProps, topBorder } from "./titled-box.js";
export { TOAST_MS, Toast, type ToastProps, type ToastTone } from "./toast.js";
export {
  atLeast,
  BREAKPOINTS,
  type Breakpoint,
  breakpointOf,
  budgetRows,
  useViewport,
  type Viewport,
} from "./viewport.js";
export { useFrameWidth } from "./width.js";
export { type Join, useTravel, Wire, type WireProps, wireCells } from "./wire.js";
