/**
 * Dialogs over the current screen, kept in a stack. `push` opens one on top, `pop` (or Esc, or a
 * click outside it) closes the top one, `replace` swaps the top one, `clear` closes them all. A
 * dialog can open another; one opened with `back` goes back to the one under it on Esc or its
 * Cancel button ("Back"), and its answer closes both (`useDialogEntry().done`). A dialog that is
 * busy (`hold`) does not close on Esc or a click outside. Only the top dialog is drawn; the ones
 * under it keep their state and show again when it closes. While any dialog is open, keys and clicks go only to the top dialog:
 * the screen under it is drawn faint, without bold, and its `useKeys` handlers and mouse targets
 * are off. At narrow and tiny widths a dialog takes the whole window.
 *
 * With 256 colours or more (the theme has `shadow`) the look is layered: a dark backdrop over the
 * whole window with the screen very faint on it, and the dialog in a filled panel with a one-cell
 * shadow on its right (none below: that row is the page's). With 16 colours the screen is only drawn in bright black.
 *
 *   const dialog = useDialog();
 *   dialog.push(<DialogConfirm message="Stop Codex api-fix?" onYes={stop} />, { title: "Stop" });
 */

import type { DOMElement } from "ink";
import { Box, Text } from "ink";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Colours,
  MouseScope,
  ScrollList,
  TextBox,
  ThemeProvider,
  type UiTheme,
  useClick,
  useTheme,
} from "../ui.js";
import { Buttons } from "./buttons.js";
import type { ChoiceItem } from "./choices.js";
import { KeyBar, type KeyHint } from "./keybar.js";
import { LayerContext, useKeys } from "./layer.js";
import { useLiveState } from "./live.js";
import { Overlay } from "./overlay.js";
import { cellWidth, cutCells, padCells, prevBoundary, wrapRows, wrapWords } from "./text.js";
import { boxInner, TitledBox } from "./titled-box.js";
import { strong, tint, useKit } from "./util.js";
import { atLeast, breakpointOf, useViewport } from "./viewport.js";

export type DialogSize = "small" | "medium" | "large";

/** Widest a dialog of each size gets (never more than the window less 2). */
const DIALOG_WIDTH: Readonly<Record<DialogSize, number>> = {
  small: 48,
  medium: 72,
  large: 110,
};

interface DialogOptions {
  title?: string;
  /** Right-hand label in the top border. Default `esc close` (none when not dismissable). */
  label?: string;
  size?: DialogSize;
  /** Esc and a click outside close it. Default true. */
  dismissable?: boolean;
  /**
   * Opened from the dialog under it (a menu): the label says `esc back`, a prompt's Cancel reads
   * Back, and `useDialogEntry().done` closes that dialog too. Default false.
   */
  back?: boolean;
  /** Called when the dialog is closed by any means. */
  onClose?: () => void;
  /**
   * Rows at the bottom of the window the dialog leaves to the page. Default 1 (the key bar); 2
   * also keeps the status line above it (a toast) readable.
   */
  keepRows?: 1 | 2;
  /** The dialog's first row, instead of the one its size picks: a long list in a short window. */
  top?: number;
}

interface Entry extends DialogOptions {
  id: number;
  node: ReactNode;
}

export interface DialogApi {
  push(node: ReactNode, opts?: DialogOptions): void;
  replace(node: ReactNode, opts?: DialogOptions): void;
  pop(): void;
  clear(): void;
  /** Number of open dialogs. */
  depth: number;
  /** True while a `DialogPrompt` has text in it: Ctrl+C clears that text instead of quitting. */
  drafting(): boolean;
}

const NOOP: DialogApi = {
  push: () => undefined,
  replace: () => undefined,
  pop: () => undefined,
  clear: () => undefined,
  depth: 0,
  drafting: () => false,
};

const DialogContext = createContext<DialogApi>(NOOP);

export const useDialog = (): DialogApi => useContext(DialogContext);

/** Room for content inside the dialog this is called from. */
const RoomContext = createContext<{ width: number; height: number }>({ width: 40, height: 10 });
export const useDialogRoom = (): { width: number; height: number } => useContext(RoomContext);

/** The dialog this is called from, as its content sees it. */
export interface DialogEntryApi {
  /** Opened with `back`. */
  back: boolean;
  /** Close this dialog (and any opened over it). Nothing when it is already closed. */
  close(): void;
  /** Close this dialog after its answer, and the ones it was opened from with `back`. */
  done(): void;
  /** While held, Esc and a click outside do not close it. */
  hold(busy: boolean): void;
}

const EntryContext = createContext<DialogEntryApi>({
  back: false,
  close: () => undefined,
  done: () => undefined,
  hold: () => undefined,
});
export const useDialogEntry = (): DialogEntryApi => useContext(EntryContext);

/** Whether the open prompt has text, set by `DialogPrompt` and read by `drafting()`. */
export const DraftContext = createContext<{ current: boolean }>({ current: false });

const LOUD: (keyof Colours)[] = ["ink", "entry", "stamp", "ok", "warn", "error", "info"];

/** Text on the backdrop: halfway between `sunken` and `rule`, so the screen is barely there. */
const FAINT = "#1A2432";
/** Ink's name for SGR 90, bright black: the faint text a 16-colour terminal has. */
const BRIGHT_BLACK = "gray";

/**
 * The theme for the screen under a dialog: every colour faint and no bold. Layered (the theme has
 * `shadow`), very faint on the `sunken` backdrop; with 16 colours, bright black.
 */
export function dimTheme(t: UiTheme): UiTheme {
  if (!t.colour) return t;
  const c: Colours = { ...t.c };
  const faint = t.c.shadow ? FAINT : BRIGHT_BLACK;
  for (const n of [...LOUD, "quiet" as const, "rule" as const]) c[n] = faint;
  delete c.select;
  if (t.c.shadow) c.fill = t.c.sunken;
  return { ...t, c, bold: false };
}

/** Where a dialog goes and how big it may be. Pure, for tests. */
export function dialogBox(
  columns: number,
  rows: number,
  size: DialogSize = "medium",
  keepRows: 1 | 2 = 1,
  at?: number,
): { top: number; left: number; width: number; maxHeight: number; full: boolean } {
  const full = !atLeast(breakpointOf(columns), "medium");
  if (full) return { top: 0, left: 0, width: columns, maxHeight: rows, full };
  // The page's boxes span the window less a column each side. A dialog a few cells short of that
  // would leave a sliver of the page beside it, so it takes the whole span instead.
  const span = columns - 2;
  const wanted = Math.min(DIALOG_WIDTH[size], span);
  const width = span - wanted <= 8 ? span : wanted;
  // A large dialog holds a screen's worth (Your tools, Other computers): it starts higher, so a
  // 24-row window has room for its whole list.
  const top = at ?? Math.max(1, Math.floor(rows / (size === "large" ? 8 : 4)));
  return {
    top,
    left: Math.floor((columns - width) / 2),
    width,
    maxHeight: Math.max(3, rows - top - keepRows),
    full,
  };
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<Entry[]>([]);
  // The stack as of the last change, so several calls in one turn see each other.
  const live = useRef<Entry[]>([]);
  const next = useRef(1);
  const draft = useRef(false);
  // Dialogs that are busy: Esc and a click outside leave them open.
  const held = useRef(new Set<number>());
  const theme = useTheme();
  const { columns, rows } = useViewport();

  const set = useCallback((s: Entry[], closed: Entry[]) => {
    live.current = s;
    setStack(s);
    for (const e of closed) {
      held.current.delete(e.id);
      e.onClose?.();
    }
  }, []);
  // Close the dialog `id` and those over it; with `chain`, the ones it was opened from too.
  const closeFrom = useCallback(
    (id: number, chain: boolean) => {
      const s = live.current;
      let i = s.findIndex((e) => e.id === id);
      if (i < 0) return;
      if (chain) while (i > 0 && s[i]?.back) i--;
      set(s.slice(0, i), s.slice(i).reverse());
    },
    [set],
  );
  const api = useMemo<DialogApi>(
    () => ({
      push: (node, opts = {}) => set([...live.current, { ...opts, node, id: next.current++ }], []),
      replace: (node, opts = {}) =>
        set(
          [...live.current.slice(0, -1), { ...opts, node, id: next.current++ }],
          live.current.slice(-1),
        ),
      pop: () => set(live.current.slice(0, -1), live.current.slice(-1)),
      clear: () => set([], [...live.current].reverse()),
      depth: stack.length,
      drafting: () => stack.length > 0 && draft.current,
    }),
    [set, stack.length],
  );

  const open = stack.length > 0;
  const top = stack[stack.length - 1];
  const dismiss = (e: Entry): void => {
    if (e.dismissable !== false && !held.current.has(e.id)) closeFrom(e.id, false);
  };
  const dim = useMemo(() => dimTheme(theme), [theme]);
  // Layered, the dialog's panel is filled with `surface`.
  const panel = useMemo(
    () =>
      theme.c.shadow && theme.c.surface
        ? { ...theme, c: { ...theme.c, fill: theme.c.surface } }
        : theme,
    [theme],
  );

  useKeys(
    (_input, key) => {
      if (key.escape && top) dismiss(top);
    },
    { isActive: open },
  );

  return (
    <DialogContext.Provider value={api}>
      <Box
        flexDirection="column"
        {...(open ? { minHeight: rows } : {})}
        {...(open && dim.c.fill ? { backgroundColor: dim.c.fill } : {})}
      >
        <LayerContext.Provider value={!open}>
          <MouseScope value={!open}>
            <ThemeProvider theme={open ? dim : theme}>{children}</ThemeProvider>
          </MouseScope>
        </LayerContext.Provider>
        <DraftContext.Provider value={draft}>
          <ThemeProvider theme={panel}>
            {stack.map((e, i) => {
              const active = i === stack.length - 1;
              // Dialogs under the top one stay mounted, to keep their state, but are not drawn.
              return (
                <Box
                  key={e.id}
                  position="absolute"
                  top={0}
                  left={0}
                  {...(active ? {} : { display: "none" })}
                >
                  <DialogLayer
                    entry={e}
                    active={active}
                    columns={columns}
                    rows={rows}
                    onOutside={() => dismiss(e)}
                    self={{
                      back: e.back === true,
                      close: () => closeFrom(e.id, false),
                      done: () => closeFrom(e.id, true),
                      hold: (busy) => {
                        if (busy) held.current.add(e.id);
                        else held.current.delete(e.id);
                      },
                    }}
                  />
                </Box>
              );
            })}
          </ThemeProvider>
        </DraftContext.Provider>
      </Box>
    </DialogContext.Provider>
  );
}

function DialogLayer({
  entry,
  active,
  columns,
  rows,
  onOutside,
  self,
}: {
  entry: Entry;
  active: boolean;
  columns: number;
  rows: number;
  onOutside(): void;
  self: DialogEntryApi;
}) {
  const { c } = useTheme();
  const backdrop = useRef<DOMElement>(null);
  const panel = useRef<DOMElement>(null);
  // A click outside the panel closes it; a click inside that nothing else takes does nothing.
  useClick(backdrop, onOutside, { isActive: active });
  useClick(panel, () => undefined, { isActive: active });
  const place = dialogBox(columns, rows, entry.size, entry.keepRows, entry.top);
  const label =
    entry.label ??
    (entry.dismissable === false ? undefined : entry.back ? "esc back" : "esc close");
  const inner = boxInner(place.width, place.maxHeight);
  // The shadow, one cell on the right: layered themes only, not over the whole window. There is
  // none below: that row belongs to the page (its frame edges and key bar) and must stay whole.
  const shadow = place.full ? undefined : c.shadow;
  return (
    <LayerContext.Provider value={active}>
      <MouseScope value={active}>
        <Box ref={backdrop} position="absolute" top={0} left={0} width={columns} height={rows} />
        <Overlay
          top={place.top}
          left={place.left}
          width={place.width + (shadow ? 1 : 0)}
          maxHeight={place.maxHeight}
          // Layered, the panel and the shadow paint their own cells; the corner the shadow
          // leaves out keeps the backdrop.
          background={shadow ? "none" : undefined}
          {...(place.full ? { height: rows } : {})}
        >
          <Box maxHeight={place.maxHeight} overflow="hidden">
            <Box ref={panel} flexDirection="column" width={place.width}>
              <TitledBox
                width={place.width}
                focused={active}
                {...(place.full ? { height: rows } : {})}
                {...(entry.title !== undefined ? { title: entry.title } : {})}
                {...(label !== undefined ? { label } : {})}
              >
                <RoomContext.Provider value={inner}>
                  <EntryContext.Provider value={self}>{entry.node}</EntryContext.Provider>
                </RoomContext.Provider>
              </TitledBox>
            </Box>
            {shadow ? <Box width={1} marginTop={1} backgroundColor={shadow} /> : null}
          </Box>
        </Overlay>
      </MouseScope>
    </LayerContext.Provider>
  );
}

/* ---------- ready-made dialogs ---------- */

export interface DialogSelectProps {
  items: ChoiceItem[];
  onSelect(id: string): void;
  /** Type to filter. Default true. */
  filter?: boolean;
  placeholder?: string;
  /** Close the dialog after a pick. Default true. */
  closeOnSelect?: boolean;
}

/**
 * A list to pick from: type to filter, `↑↓` move, `enter` picks, Esc closes. A click selects a
 * row, a click on the selected row or a double-click picks it, the wheel moves the selection.
 */
export function DialogSelect({
  items,
  onSelect,
  filter = true,
  placeholder = "Type to filter",
  closeOnSelect = true,
}: DialogSelectProps) {
  const k = useKit();
  const entry = useDialogEntry();
  const room = useDialogRoom();
  // The query and the row are read back through getters: several keys can arrive before a render.
  const [query, setQuery, getQuery] = useLiveState("");
  const [index, setIndex, getIndex] = useLiveState(0);
  const narrow = (text: string): ChoiceItem[] => {
    const t = text.trim().toLowerCase();
    return t
      ? items.filter((i) =>
          `${i.label} ${i.hint ?? ""} ${i.keywords ?? ""}`.toLowerCase().includes(t),
        )
      : items;
  };
  const shown = narrow(query);
  const at = Math.min(index, Math.max(0, shown.length - 1));
  const pick = (i: number): void => {
    const item = narrow(getQuery())[i];
    if (!item || item.disabled) return;
    if (closeOnSelect) entry.close();
    onSelect(item.id);
  };
  useKeys((input, key) => {
    const list = narrow(getQuery());
    const now = Math.min(getIndex(), Math.max(0, list.length - 1));
    if (key.upArrow) setIndex(Math.max(0, now - 1));
    else if (key.downArrow) setIndex(Math.max(0, Math.min(list.length - 1, now + 1)));
    else if (key.return) pick(now);
    else if (!filter) return;
    else if (key.backspace || key.delete) {
      setQuery((s) => s.slice(0, prevBoundary(s, s.length)));
      setIndex(0);
    } else if (input && !key.ctrl && !key.meta && !key.escape && !key.tab) {
      setQuery((s) => s + input.replace(/[\r\n]+/g, ""));
      setIndex(0);
    }
  });
  const pointer = k.ascii ? ">" : "›";
  // Grouped rows carry their heading in a column on the left, and the blank row under the
  // filter goes, so a menu of a dozen rows and five headings still fits in 24 lines.
  const grouped = items.some((i) => i.group);
  const fixed = (filter ? (grouped ? 1 : 2) : 0) + 2;
  const gutterW = grouped
    ? Math.min(
        Math.floor((room.width * 2) / 5),
        Math.max(0, ...items.map((i) => cellWidth(i.group ?? ""))) + 2,
      )
    : 0;
  const labelW = Math.min(
    room.width - 2 - gutterW,
    Math.max(0, ...shown.map((s) => cellWidth(s.label))),
  );
  // A hint cut in its row shows whole under the list while its row is selected.
  const current = shown[at];
  const hintCut =
    current?.hint !== undefined && cellWidth(current.hint) + 2 > room.width - 2 - gutterW - labelW;
  const whole = hintCut && current?.hint ? wrapRows(current.hint, room.width - 2 - gutterW) : [];
  const roomH = room.height - fixed;
  const wholeRows = roomH - 1 - whole.length >= 1 ? whole : [];
  const listH = Math.max(
    1,
    Math.min(shown.length || 1, roomH - (wholeRows.length > 0 ? wholeRows.length + 1 : 0)),
  );
  const keys: KeyHint[] = [
    { k: "↑↓", label: "move" },
    { k: "enter", label: "pick" },
    { k: "esc", label: entry.back ? "back" : "close", priority: 1 },
  ];
  return (
    <Box flexDirection="column" width={room.width}>
      {filter ? (
        <>
          <Text wrap="truncate">
            <Text {...k.quiet}>{`${pointer} `}</Text>
            {query ? <Text {...k.ink}>{cutCells(query, room.width - 3, k.ascii)}</Text> : null}
            <Text inverse> </Text>
            {query ? null : <Text {...k.quiet}>{placeholder}</Text>}
          </Text>
          {grouped ? null : <Text> </Text>}
        </>
      ) : null}
      {shown.length === 0 ? (
        <Text {...k.quiet}>Nothing matches.</Text>
      ) : (
        <ScrollList
          items={shown}
          selected={at}
          height={listH}
          keyOf={(i) => i.id}
          onSelect={setIndex}
          onActivate={pick}
          renderItem={(item, sel) => {
            const hint = item.hint ? `  ${item.hint}` : "";
            // The heading shows on the first row of its run among the rows shown.
            const at = shown.indexOf(item);
            const head = item.group && shown[at - 1]?.group !== item.group ? item.group : "";
            return (
              <Box
                width={room.width}
                {...(sel && k.c.select ? { backgroundColor: k.c.select } : {})}
              >
                <Text wrap="truncate">
                  {gutterW > 0 ? (
                    <Text {...k.quiet}>
                      {padCells(cutCells(head, gutterW - 2, k.ascii), gutterW, { ascii: k.ascii })}
                    </Text>
                  ) : null}
                  <Text {...tint(k.c.entry)}>{sel ? `${pointer} ` : "  "}</Text>
                  <Text
                    {...(item.disabled ? k.quiet : sel ? tint(k.c.entry) : k.ink)}
                    {...(sel ? strong(k) : {})}
                  >
                    {padCells(item.label, labelW, { ascii: k.ascii })}
                  </Text>
                  <Text {...k.quiet}>
                    {room.width - 2 - gutterW - labelW < Math.min(4, cellWidth(hint))
                      ? ""
                      : cutCells(hint, room.width - 2 - gutterW - labelW, k.ascii)}
                  </Text>
                </Text>
              </Box>
            );
          }}
        />
      )}
      {wholeRows.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {wholeRows.map((row, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows of one hint
            <Text key={n} {...k.quiet}>{`  ${row}`}</Text>
          ))}
        </Box>
      ) : null}
      <Box marginTop={1}>
        <KeyBar keys={keys} width={room.width} />
      </Box>
    </Box>
  );
}

export interface DialogConfirmProps {
  message: string;
  /** More lines under the question, quiet. */
  detail?: string;
  yes?: string;
  no?: string;
  /** Start on No (for anything destructive). Default false. */
  defaultNo?: boolean;
  onYes(): void;
  onNo?(): void;
}

/**
 * A yes/no question: `y` / `n`, `←→` (or tab) and `enter`, or a click on a button. Closes itself;
 * no goes back to the dialog it was opened from with `back`. Esc closes it with no answer (the
 * dialog options' `onClose` still runs).
 */
export function DialogConfirm({
  message,
  detail,
  yes = "Yes",
  no = "No",
  defaultNo = false,
  onYes,
  onNo,
}: DialogConfirmProps) {
  const k = useKit();
  const entry = useDialogEntry();
  const room = useDialogRoom();
  const [value, setValue] = useState(defaultNo ? "no" : "yes");
  const answer = (id: string): void => {
    if (id === "yes") {
      entry.done();
      onYes();
    } else {
      entry.close();
      onNo?.();
    }
  };
  useKeys((input) => {
    if (input === "y" || input === "Y") answer("yes");
    else if (input === "n" || input === "N") answer("no");
  });
  return (
    <Box flexDirection="column" width={room.width}>
      <Text wrap="wrap" {...strong(k)} {...k.ink}>
        {wrapWords(message, room.width)}
      </Text>
      {detail ? (
        <Text wrap="wrap" {...k.quiet}>
          {wrapWords(detail, room.width)}
        </Text>
      ) : null}
      <Box marginTop={1}>
        <Buttons
          items={[
            { id: "yes", label: `${yes} (y)` },
            { id: "no", label: `${no} (n)` },
          ]}
          value={value}
          onChange={setValue}
          onSubmit={answer}
        />
      </Box>
    </Box>
  );
}

export interface DialogPromptProps {
  /** Drawn first, over the detail and the box. */
  head?: ReactNode;
  /** A quiet line over the box. */
  detail?: string;
  placeholder?: string;
  /** Text the box starts with. */
  initial?: string;
  /** The label of the button that submits: "Send", "Rename". */
  action: string;
  /**
   * Called with the trimmed text on enter or a click on the action button (empty text is
   * ignored). Return or resolve to a string to keep the dialog open with it as an error under the
   * box; anything else closes it. While a promise runs the box takes no input.
   */
  onSubmit(text: string): string | undefined | Promise<string | undefined>;
  /** Called when it closes without a submit: Esc, Cancel, a click outside. */
  onCancel?(): void;
  /** Empty the box when `onSubmit` keeps the dialog open with an error, such as a wrong code. */
  clearOnError?: boolean;
}

/**
 * A line of text to type: a box, then Cancel (Back when opened with `back`) and the action as
 * buttons. The box has the focus first and `enter` there submits. `↓` or tab moves the focus to the
 * buttons (on the action), `←→` and tab move between them, `enter` presses the focused one, `↑` or
 * shift+tab goes back to the box, and typing goes back to the box with that text. Only the focused
 * button is highlighted. Esc cancels. Ctrl+C clears the text first (`useDialog().drafting()` tells
 * the shell not to quit then). While a submit runs it cannot be cancelled, and Ctrl+C quits.
 */
export function DialogPrompt({
  head,
  detail,
  placeholder,
  initial = "",
  action,
  onSubmit,
  onCancel,
  clearOnError = false,
}: DialogPromptProps) {
  const k = useKit();
  const entry = useDialogEntry();
  const room = useDialogRoom();
  const draft = useContext(DraftContext);
  const [value, setValue] = useState(initial);
  // Where the focus is: the box, or the button with this id.
  const [focus, setFocus, getFocus] = useLiveState<"box" | "cancel" | "go">("box");
  // Bumped to put the box's cursor at the end after text typed on the buttons.
  const [typed, setTyped] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);
  // Set at once, so two enters in one read do not both submit.
  const inFlight = useRef(false);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useEffect(() => {
    draft.current = value !== "" && !busy;
    entry.hold(busy);
  }, [draft, entry, value, busy]);
  // Closed by any means but a submit: that is a cancel.
  useEffect(
    () => () => {
      draft.current = false;
      if (!submitted.current) cancel.current?.();
    },
    [draft],
  );

  const submit = async (text: string): Promise<void> => {
    const clean = text.trim();
    if (!clean || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await onSubmit(clean);
    inFlight.current = false;
    if (typeof result === "string") {
      setError(result);
      if (clearOnError) {
        setValue("");
        setTyped((n) => n + 1);
        setFocus("box");
      }
      setBusy(false);
      return;
    }
    submitted.current = true;
    entry.done();
  };
  const press = (id: string): void => {
    if (inFlight.current) return;
    if (id === "go") void submit(value);
    else entry.close();
  };

  useKeys(
    (input, key) => {
      if (key.ctrl && input === "c") {
        // With text, clear it and go back to the box; empty, the shell quits.
        setValue("");
        setError(undefined);
        setTyped((n) => n + 1);
        setFocus("box");
        return;
      }
      const focus = getFocus();
      if (focus === "box") {
        if (key.downArrow || (key.tab && !key.shift)) setFocus("go");
        return;
      }
      if (key.upArrow || (key.tab && key.shift)) setFocus("box");
      else if (key.leftArrow || key.rightArrow || key.tab)
        setFocus(focus === "go" ? "cancel" : "go");
      else if (key.return) press(focus);
      else if (input && !key.ctrl && !key.meta && !key.escape && !key.downArrow) {
        setValue((v) => v + input.replace(/[\r\n]+/g, " "));
        setError(undefined);
        setTyped((n) => n + 1);
        setFocus("box");
      }
    },
    { isActive: !busy },
  );

  return (
    <Box flexDirection="column" width={room.width}>
      {head}
      {detail ? (
        <Text wrap="wrap" {...k.quiet}>
          {wrapWords(detail, room.width)}
        </Text>
      ) : null}
      <Box {...(detail ? { marginTop: 1 } : {})}>
        <Text {...tint(k.c.entry)}>{k.ascii ? "> " : "› "}</Text>
        <TextBox
          key={typed}
          value={value}
          onChange={(v) => {
            setValue(v);
            setError(undefined);
          }}
          onSubmit={(v) => void submit(v)}
          onFocusRequest={() => setFocus("box")}
          focus={!busy && focus === "box"}
          {...(placeholder !== undefined ? { placeholder } : {})}
        />
      </Box>
      {error ? (
        <Text wrap="wrap" {...tint(k.c.error)}>
          {wrapWords(error, room.width)}
        </Text>
      ) : null}
      <Box marginTop={1}>
        <Buttons
          items={[
            { id: "cancel", label: entry.back ? "Back" : "Cancel" },
            { id: "go", label: action },
          ]}
          value={focus}
          onChange={() => undefined}
          onSubmit={press}
          isActive={false}
        />
      </Box>
    </Box>
  );
}
