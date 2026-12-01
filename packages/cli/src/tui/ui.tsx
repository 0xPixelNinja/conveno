/**
 * Small building blocks every screen shares. Colours come from the brand tokens; with NO_COLOR or
 * a terminal without colour every colour is undefined and state is carried by words.
 */

import { homedir } from "node:os";
import {
  type ColorLevel,
  detectColorLevel,
  detectUnicode,
  type Theme,
  tokens,
} from "@conveno/brand";
import { Box, type DOMElement, Text, useInput } from "ink";
import {
  createContext,
  type ReactNode,
  type Ref,
  type RefObject,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ClickInfo, MouseHub } from "./mouse.js";

export type { ClickInfo, MouseButton } from "./mouse.js";

/* ---------- theme ---------- */

export interface Colours {
  ground?: string;
  surface?: string;
  sunken?: string;
  ink?: string;
  quiet?: string;
  rule?: string;
  entry?: string;
  stamp?: string;
  ok?: string;
  warn?: string;
  error?: string;
  info?: string;
  /** Background of the selected row. Not a brand token: a step lighter than `surface`. */
  select?: string;
}

export interface UiTheme {
  c: Colours;
  /** True when the terminal cannot draw Unicode safely. */
  ascii: boolean;
  /** False when there is no colour at all. */
  colour: boolean;
}

/** The selected-row highlight from the approved mockup. */
const SELECT_BG = "#1B2A40";

const NAMES = [
  "ground",
  "surface",
  "sunken",
  "ink",
  "quiet",
  "rule",
  "entry",
  "stamp",
  "ok",
  "warn",
  "error",
  "info",
] as const;

/** Build the UI theme from the environment. Tests pass their own. */
export function makeUiTheme(
  env: Readonly<Record<string, string | undefined>> = process.env,
  opts: { colourLevel?: ColorLevel; unicode?: boolean } = {},
): UiTheme {
  const ctx = {
    env,
    isTTY: Boolean(process.stdout.isTTY),
    platform: process.platform,
  };
  const level = opts.colourLevel ?? detectColorLevel(ctx);
  const unicode = opts.unicode ?? detectUnicode(ctx);
  const c: Colours = {};
  if (level > 0) {
    for (const n of NAMES) c[n] = tokens.color.dark[n];
    c.select = SELECT_BG;
  }
  return { c, ascii: !unicode, colour: level > 0 };
}

/** Same as `makeUiTheme` but from a CLI `Theme`, so the app follows the command line's choices. */
export function uiThemeFrom(theme: Pick<Theme, "colorLevel" | "unicode">): UiTheme {
  return makeUiTheme(process.env, { colourLevel: theme.colorLevel, unicode: theme.unicode });
}

const ThemeContext = createContext<UiTheme | undefined>(undefined);

export function ThemeProvider({ theme, children }: { theme?: UiTheme; children: ReactNode }) {
  const value = useMemo(() => theme ?? makeUiTheme(), [theme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): UiTheme {
  return useContext(ThemeContext) ?? FALLBACK;
}

const FALLBACK: UiTheme = { c: {}, ascii: true, colour: false };

/* ---------- mouse ---------- */

const MouseContext = createContext<MouseHub | undefined>(undefined);
/** The shell provides the hub that turns terminal mouse reports into clicks and wheel turns. */
export const MouseProvider = MouseContext.Provider;
const ScopeContext = createContext(true);

/** Everything below gets no mouse events while `active` is false (a screen under an overlay). */
export function MouseScope({ active, children }: { active: boolean; children: ReactNode }) {
  const outer = useContext(ScopeContext);
  return <ScopeContext.Provider value={outer && active}>{children}</ScopeContext.Provider>;
}

function useTarget(
  kind: "click" | "wheel",
  ref: RefObject<DOMElement | null>,
  fn: (a: never) => void,
  isActive: boolean | undefined,
): void {
  const hub = useContext(MouseContext);
  const scope = useContext(ScopeContext);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const activeRef = useRef(true);
  activeRef.current = (isActive ?? true) && scope;
  useEffect(() => {
    if (!hub) return;
    const call = (a: unknown): void => (fnRef.current as (a: unknown) => void)(a);
    return hub.register({
      kind,
      el: () => ref.current,
      active: () => activeRef.current,
      ...(kind === "click" ? { click: call } : { wheel: call }),
    });
  }, [hub, kind, ref]);
}

/** Make a Box react to clicks. The handler gets the position inside the box. */
export function useClick(
  ref: RefObject<DOMElement | null>,
  onClick: (e: ClickInfo) => void,
  opts?: { isActive?: boolean },
): void {
  useTarget("click", ref, onClick, opts?.isActive);
}

/** Make a Box a wheel target. `delta` is -1 (up) or +1 (down) per notch. */
export function useWheel(
  ref: RefObject<DOMElement | null>,
  onWheel: (delta: number) => void,
  opts?: { isActive?: boolean },
): void {
  useTarget("wheel", ref, onWheel, opts?.isActive);
}

const NO_SUBSCRIBE = (): (() => void) => () => undefined;

/** Whether the mouse is on, to show hints like "click to open". */
export function useMouseEnabled(): boolean {
  const hub = useContext(MouseContext);
  return useSyncExternalStore(hub?.subscribe ?? NO_SUBSCRIBE, hub?.getEnabled ?? (() => false));
}

/** For the Setup switch: the state, whether it can be on at all, and a setter that is kept. */
export function useMouseControl(): {
  enabled: boolean;
  /** False without a terminal that can send mouse reports. */
  available: boolean;
  /** True when `CONVENO_MOUSE=0` overrides the saved choice. */
  forcedOff: boolean;
  set(on: boolean): void;
} {
  const hub = useContext(MouseContext);
  const enabled = useMouseEnabled();
  return {
    enabled,
    available: hub?.available ?? false,
    forcedOff: hub?.forcedOff ?? false,
    set: (on) => hub?.setEnabled(on, true),
  };
}

/** Type keys into the app as if pressed (used by key bar clicks). */
export function useTypeKeys(): ((keys: string) => void) | undefined {
  const hub = useContext(MouseContext);
  return hub ? (k) => hub.press(k) : undefined;
}

/** A ready-made clickable piece of text. */
export function Clickable({
  onClick,
  children,
  isActive,
}: {
  onClick: (e: ClickInfo) => void;
  children: ReactNode;
  isActive?: boolean;
}) {
  const ref = useRef<DOMElement>(null);
  useClick(ref, onClick, isActive === undefined ? undefined : { isActive });
  return <Box ref={ref}>{children}</Box>;
}

/* ---------- text ---------- */

/** Cut a string to `width` columns, with an ellipsis. */
export function cut(text: string, width: number, ascii = false): string {
  const dots = ascii ? "..." : "…";
  const chars = [...text];
  if (width <= 0) return "";
  if (chars.length <= width) return text;
  if (width <= dots.length) return dots.slice(0, width);
  return chars.slice(0, width - dots.length).join("") + dots;
}

/** Swap the few Unicode glyphs the app uses for plain ones, when the terminal needs that. */
export function plain(text: string, ascii: boolean): string {
  if (!ascii) return text;
  return text
    .replace(/·/g, "-")
    .replace(/⏎/g, "Enter")
    .replace(/↑↓/g, "Up/Down")
    .replace(/›/g, ">")
    .replace(/…/g, "...");
}

/** One line of text, cut with `…`. Never wraps. */
export function Ell({
  width,
  color,
  bold,
  dim,
  children,
}: {
  width: number;
  color?: string | undefined;
  bold?: boolean;
  dim?: boolean;
  children: string;
}) {
  const { ascii } = useTheme();
  const one = children.replace(/\s*\n\s*/g, " ");
  return (
    <Text
      wrap="truncate"
      {...(color ? { color } : {})}
      {...(bold ? { bold } : {})}
      {...(dim ? { dimColor: dim } : {})}
    >
      {cut(one, width, ascii)}
    </Text>
  );
}

const CHIPS: Record<string, string> = {
  claude: "cl",
  codex: "cx",
  opencode: "oc",
  antigravity: "ag",
  grok: "gr",
  cursor: "cu",
  copilot: "cp",
};

/** Two-letter monogram of a CLI. */
export function chipText(cli: string): string {
  return CHIPS[cli] ?? cli.slice(0, 2).toLowerCase();
}

/** A CLI chip, always 4 columns: ` ag ` on the surface colour, or `[ag]` without colour. */
export const CHIP_WIDTH = 4;

export function Chip({ cli, dim }: { cli: string; dim?: boolean }) {
  const { c } = useTheme();
  const text = chipText(cli).padEnd(2).slice(0, 2);
  if (!c.surface) return <Text {...(dim ? { dimColor: true } : {})}>{`[${text}]`}</Text>;
  return (
    <Text
      bold
      backgroundColor={c.surface}
      {...(c.entry ? { color: c.entry } : {})}
      {...(dim ? { dimColor: true } : {})}
    >{` ${text} `}</Text>
  );
}

/** A small, dim, uppercase section label. */
export function Label({ children }: { children: string }) {
  const { c, ascii } = useTheme();
  return (
    <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>
      {plain(children.toUpperCase(), ascii)}
    </Text>
  );
}

/** `⏎ send` style key hint. */
export function Keycap({ k, label }: { k: string; label?: string }) {
  const { c } = useTheme();
  return (
    <Text>
      <Text bold {...(c.ink ? { color: c.ink } : {})}>
        {k}
      </Text>
      {label ? <Text {...(c.quiet ? { color: c.quiet } : {})}> {label}</Text> : null}
    </Text>
  );
}

/** A bordered box. */
export function Card({
  accent,
  width,
  fill,
  children,
}: {
  accent?: string | undefined;
  width?: number | string;
  /** Paint the inside with the surface colour, so an overlay stands out. */
  fill?: boolean;
  children: ReactNode;
}) {
  const { c, ascii } = useTheme();
  const color = accent ?? c.rule;
  return (
    <Box
      flexDirection="column"
      borderStyle={ascii ? "classic" : "round"}
      {...(color ? { borderColor: color } : {})}
      paddingX={1}
      {...(fill && c.surface ? { backgroundColor: c.surface } : {})}
      {...(width !== undefined ? { width } : {})}
    >
      {children}
    </Box>
  );
}

/* ---------- time ---------- */

/** "now", "3m", "2h", "2 days ago". */
export function relTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}

/** "now", "3m", "2h", "4d": always short enough for a narrow column. */
export function relCompact(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const m = Math.floor(Math.max(0, now - t) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/* ---------- paths ---------- */

/**
 * The home folder as `~`. Knows this machine's home and the usual homes of other machines:
 * `/home/x`, `/Users/x`, and `C:\Users\x` or `C:/Users/x` in any case. Separators stay as given.
 */
export function homePath(path: string, home: string = homedir()): string {
  const h = home.replace(/[\\/]+$/, "");
  if (h !== "" && path.length >= h.length) {
    const head = path.slice(0, h.length);
    const next = path[h.length];
    const same = /^[A-Za-z]:/.test(h) ? head.toLowerCase() === h.toLowerCase() : head === h;
    if (same && (next === undefined || next === "/" || next === "\\")) {
      return `~${path.slice(h.length)}`;
    }
  }
  return path.replace(
    /^(?:\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/i,
    "~",
  );
}

/**
 * A folder for a column `width` wide: home as `~`, and when it is too long, cut from the left so
 * the end stays: `…/NOV-2026/win-trouble`. Separators are kept as the path has them.
 */
export function shortPath(path: string, width: number, ascii = false, home?: string): string {
  const dots = ascii ? "..." : "…";
  const p = homePath(path, home);
  if (width <= 0) return "";
  if ([...p].length <= width) return p;
  const sep = p.lastIndexOf("\\") > p.lastIndexOf("/") ? "\\" : "/";
  const parts = p.split(/[\\/]+/).filter((x) => x !== "");
  const kept: string[] = [];
  let used = dots.length + 1;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i] ?? "";
    const add = [...part].length + (kept.length > 0 ? 1 : 0);
    if (used + add > width) break;
    used += add;
    kept.unshift(part);
  }
  if (kept.length > 0) return `${dots}${sep}${kept.join(sep)}`;
  const last = [...(parts[parts.length - 1] ?? p)];
  return dots + last.slice(Math.max(0, last.length - (width - dots.length))).join("");
}

/* ---------- frame ---------- */

/** A full-width bar on the surface colour. */
export function Band({ width, children }: { width: number; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <Box
      width={width}
      height={1}
      flexShrink={0}
      paddingX={1}
      {...(c.surface ? { backgroundColor: c.surface } : {})}
    >
      {children}
    </Box>
  );
}

/** A horizontal rule. */
export function Rule({ width }: { width: number }) {
  const { c, ascii } = useTheme();
  return (
    <Text {...(c.rule ? { color: c.rule } : { dimColor: true })}>
      {(ascii ? "-" : "─").repeat(Math.max(0, width))}
    </Text>
  );
}

/**
 * The side panel: sunken colour, a vertical rule on its left. `width` includes the rule and one
 * column of padding each side, so the text inside gets `width - 3`.
 */
export const paneInner = (width: number): number => Math.max(4, width - 3);

export function Pane({
  width,
  height,
  children,
}: {
  width: number;
  height?: number;
  children: ReactNode;
}) {
  const { c, ascii } = useTheme();
  return (
    <Box
      width={width}
      flexShrink={0}
      flexDirection="column"
      overflow="hidden"
      borderStyle={ascii ? "classic" : "single"}
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      {...(c.rule ? { borderColor: c.rule } : { borderDimColor: true })}
      {...(c.sunken ? { backgroundColor: c.sunken, borderLeftBackgroundColor: c.sunken } : {})}
      paddingX={1}
      {...(height !== undefined ? { height } : {})}
    >
      {children}
    </Box>
  );
}

/** Widest the main part of a screen gets before the rest stays empty. */
export const MAX_MAIN = 130;

/**
 * Split a screen into main part and side panel. On very wide terminals the main part stops at
 * `maxMain` and the panel sits right after it. Without a panel, main is capped alone.
 */
export function splitWidths(
  columns: number,
  panel: boolean,
  opts: { panelW?: number; maxMain?: number } = {},
): { mainW: number; panelW: number } {
  const maxMain = opts.maxMain ?? MAX_MAIN;
  if (!panel) return { mainW: Math.min(columns, maxMain), panelW: 0 };
  const panelW = opts.panelW ?? (columns >= 160 ? 40 : 36);
  return { mainW: Math.min(maxMain, Math.max(30, columns - panelW)), panelW };
}

/** One cell of a table row: `w` columns wide, the last `gap` of them empty. Never overflows. */
export function Cell({
  w,
  gap = 2,
  color,
  bold,
  dim,
  children,
}: {
  w: number;
  gap?: number;
  color?: string | undefined;
  bold?: boolean;
  dim?: boolean;
  children: string;
}) {
  return (
    <Box width={w} flexShrink={0}>
      <Ell
        width={Math.max(0, w - gap)}
        color={color}
        {...(bold ? { bold } : {})}
        {...(dim ? { dim } : {})}
      >
        {children}
      </Ell>
    </Box>
  );
}

/** A table row. The selected one gets the highlight across the whole width. */
export function Row({
  width,
  selected,
  children,
}: {
  width: number;
  selected?: boolean;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Box
      width={width}
      flexShrink={0}
      {...(selected && c.select ? { backgroundColor: c.select } : {})}
    >
      {children}
    </Box>
  );
}

/** The header row of a table: small, dim capitals. */
export function HeaderRow({
  width,
  cols,
}: {
  width: number;
  cols: { w: number; text: string; gap?: number }[];
}) {
  const { c } = useTheme();
  return (
    <Box width={width} flexShrink={0}>
      {cols.map((col) => (
        <Cell
          key={col.text || col.w}
          w={col.w}
          {...(col.gap !== undefined ? { gap: col.gap } : {})}
          color={c.quiet}
          dim={!c.quiet}
        >
          {col.text.toUpperCase()}
        </Cell>
      ))}
    </Box>
  );
}

/* ---------- lists ---------- */

/** A list that keeps the selected row in view and says how many rows are hidden. */
export function ScrollList<T>({
  items,
  selected,
  height,
  renderItem,
  keyOf,
  onSelect,
  onActivate,
  isActive,
}: {
  items: T[];
  selected: number;
  height: number;
  renderItem(item: T, isSelected: boolean, index: number): ReactNode;
  keyOf(item: T, index: number): string;
  /** A click on a row, or the wheel, moves the selection here. */
  onSelect?(index: number): void;
  /** A click on the selected row, or a double-click, opens it. */
  onActivate?(index: number): void;
  /** False while the screen is not the one being used. Default true. */
  isActive?: boolean;
}) {
  const { c, ascii } = useTheme();
  const box = useRef<DOMElement>(null);
  const h = Math.max(1, height);
  const total = items.length;
  let slots = h;
  let start = 0;
  if (total > h) {
    // Reserve a row for each "N more" line that is showing.
    for (let pass = 0; pass < 3; pass++) {
      const room = Math.max(1, h - (start > 0 ? 1 : 0) - (start + slots < total ? 1 : 0));
      slots = room;
      if (selected < start) start = selected;
      if (selected >= start + slots) start = selected - slots + 1;
      start = Math.max(0, Math.min(start, total - slots));
    }
  }
  const end = Math.min(total, start + slots);
  const view = useRef({ start, end, selected, total });
  view.current = { start, end, selected, total };
  useClick(
    box,
    (e) => {
      if (e.button !== "left") return;
      const v = view.current;
      const kids = box.current?.childNodes ?? [];
      const first = v.start > 0 ? 1 : 0;
      for (let i = v.start; i < v.end; i++) {
        const kid = kids[first + i - v.start];
        const y = kid && "yogaNode" in kid ? kid.yogaNode : undefined;
        if (!y) continue;
        const top = y.getComputedTop();
        if (e.y < top || e.y >= top + y.getComputedHeight()) continue;
        if (i !== v.selected) onSelect?.(i);
        if (i === v.selected || e.double) onActivate?.(i);
        return;
      }
    },
    { isActive: (isActive ?? true) && (onSelect !== undefined || onActivate !== undefined) },
  );
  useWheel(
    box,
    (d) => {
      const v = view.current;
      onSelect?.(Math.max(0, Math.min(v.total - 1, v.selected + d)));
    },
    { isActive: (isActive ?? true) && onSelect !== undefined },
  );
  if (total === 0) return null;
  const above = start;
  const below = total - end;
  const dots = ascii ? "..." : "…";
  const quiet = c.quiet ? { color: c.quiet } : { dimColor: true };
  return (
    <Box ref={box} flexDirection="column">
      {above > 0 ? <Text {...quiet}>{`${dots} ${above} more`}</Text> : null}
      {items.slice(start, end).map((item, i) => (
        <Box key={keyOf(item, start + i)}>
          {renderItem(item, start + i === selected, start + i)}
        </Box>
      ))}
      {below > 0 ? <Text {...quiet}>{`${dots} ${below} more`}</Text> : null}
    </Box>
  );
}

/* ---------- scroll view ---------- */

export interface ScrollViewHandle {
  scrollToBottom(): void;
  scrollToTop(): void;
  /** Move the view `n` lines down (negative: up) and stop following new lines. */
  scrollBy(n: number): void;
}

/**
 * Text that scrolls by line. Each entry of `lines` is exactly one row (cut or wrapped by the
 * caller). The wheel scrolls it while the pointer is over it; PgUp/PgDn/Home/End scroll it while
 * `isActive`. With `stickToBottom` it follows new lines while you are at the bottom and stays put
 * once you scroll up. `onAtBottomChange` says when you are at the bottom or not, and `handleRef`
 * lets the screen jump to the newest line ("↓ 3 new").
 */
export function ScrollView({
  lines,
  height,
  stickToBottom = false,
  isActive = true,
  onAtBottomChange,
  onReachTop,
  handleRef,
  wheelStep = 3,
}: {
  lines: ReactNode[];
  height: number;
  stickToBottom?: boolean;
  isActive?: boolean;
  onAtBottomChange?(atBottom: boolean): void;
  /** A scroll up (wheel, PgUp, Home) that lands on or stays at the first line. */
  onReachTop?(): void;
  handleRef?: Ref<ScrollViewHandle>;
  wheelStep?: number;
}) {
  const box = useRef<DOMElement>(null);
  const h = Math.max(1, height);
  const max = Math.max(0, lines.length - h);
  const [pos, setPos] = useState({ top: 0, pinned: true });
  const top = stickToBottom && pos.pinned ? max : Math.min(pos.top, max);
  const atBottom = top >= max;
  const cur = useRef({ top, max, h });
  cur.current = { top, max, h };
  const moveTo = (to: number): number => {
    const n = Math.max(0, Math.min(cur.current.max, to));
    // Several turns can arrive before the next render.
    cur.current.top = n;
    setPos({ top: n, pinned: n >= cur.current.max });
    return n;
  };
  const reach = useRef(onReachTop);
  reach.current = onReachTop;
  const up = (to: number): void => {
    if (moveTo(to) === 0) reach.current?.();
  };
  const by = (d: number): void =>
    d < 0 ? up(cur.current.top + d) : void moveTo(cur.current.top + d);
  useImperativeHandle(handleRef, () => ({
    scrollToBottom: () => void moveTo(Number.POSITIVE_INFINITY),
    scrollToTop: () => void moveTo(0),
    scrollBy: (n: number) => {
      // The lines may not be drawn yet, so the new position is kept as asked and cut at draw time.
      const t = Math.max(0, cur.current.top + n);
      cur.current.top = t;
      setPos({ top: t, pinned: false });
    },
  }));
  useWheel(box, (d) => by(d * wheelStep), { isActive });
  useInput(
    (_input, key) => {
      if (key.pageUp) by(-Math.max(1, cur.current.h - 1));
      else if (key.pageDown) by(Math.max(1, cur.current.h - 1));
      else if (key.home) up(0);
      else if (key.end) moveTo(Number.POSITIVE_INFINITY);
    },
    { isActive },
  );
  const told = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (told.current === atBottom) return;
    told.current = atBottom;
    onAtBottomChange?.(atBottom);
  });
  return (
    <Box ref={box} flexDirection="column" height={h} overflow="hidden">
      {lines.slice(top, top + h).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional.
        <Box key={top + i} flexShrink={0}>
          {typeof line === "string" ? <Text>{line}</Text> : line}
        </Box>
      ))}
    </Box>
  );
}

/* ---------- text box ---------- */

/**
 * The shell provides this. A text box with unsent text tells it when Ctrl+C cleared that text,
 * so the shell shows a hint instead of quitting.
 */
const DraftContext = createContext<{ cleared(): void }>({ cleared: () => undefined });
export const DraftProvider = DraftContext.Provider;

export interface TextBoxProps {
  value: string;
  onChange(v: string): void;
  onSubmit(v: string): void;
  placeholder?: string;
  focus: boolean;
  multiline?: boolean;
  /** Called on Esc while focused. */
  onCancel?: () => void;
  /** A click on the box asks for focus (mouse). Without it the box is not clickable. */
  onFocusRequest?: () => void;
}

/** A small input. Enter sends; Shift+Enter (or Ctrl+J) adds a line when `multiline`. */
export function TextBox({
  value,
  onChange,
  onSubmit,
  placeholder,
  focus,
  multiline,
  onCancel,
  onFocusRequest,
}: TextBoxProps) {
  const { c, ascii } = useTheme();
  const area = useRef<DOMElement>(null);
  useClick(area, () => onFocusRequest?.(), { isActive: onFocusRequest !== undefined });
  const [cursor, setCursor] = useState(value.length);
  const pos = Math.min(cursor, value.length);
  const draft = useContext(DraftContext);

  useInput(
    (input, key) => {
      if (key.ctrl && input === "c") {
        if (value !== "") {
          onChange("");
          setCursor(0);
          draft.cleared();
        }
        return;
      }
      if (key.escape) {
        onCancel?.();
        return;
      }
      if (key.return) {
        if (multiline && key.shift) {
          onChange(`${value.slice(0, pos)}\n${value.slice(pos)}`);
          setCursor(pos + 1);
        } else onSubmit(value);
        return;
      }
      if (key.leftArrow) return setCursor(Math.max(0, pos - 1));
      if (key.rightArrow) return setCursor(Math.min(value.length, pos + 1));
      if (key.ctrl && input === "a") return setCursor(0);
      if (key.ctrl && input === "e") return setCursor(value.length);
      if (key.ctrl && input === "u") {
        onChange(value.slice(pos));
        return setCursor(0);
      }
      if (key.backspace || key.delete) {
        if (pos === 0) return;
        onChange(value.slice(0, pos - 1) + value.slice(pos));
        return setCursor(pos - 1);
      }
      if (key.ctrl && input === "j" && multiline) {
        onChange(`${value.slice(0, pos)}\n${value.slice(pos)}`);
        return setCursor(pos + 1);
      }
      if (key.ctrl || key.meta || key.upArrow || key.downArrow || key.tab) return;
      if (input) {
        const clean = multiline ? input.replace(/\r\n?/g, "\n") : input.replace(/[\r\n]+/g, " ");
        onChange(value.slice(0, pos) + clean + value.slice(pos));
        setCursor(pos + clean.length);
      }
    },
    { isActive: focus },
  );

  const quiet = c.quiet ? { color: c.quiet } : { dimColor: true };
  const wrap = (node: ReactNode) => (onFocusRequest ? <Box ref={area}>{node}</Box> : node);
  if (value.length === 0) {
    return wrap(
      <Text>
        {focus ? <Text inverse> </Text> : null}
        <Text {...quiet}>{placeholder ?? ""}</Text>
      </Text>,
    );
  }
  const before = value.slice(0, pos);
  const at = value[pos] ?? " ";
  const after = value.slice(pos + 1);
  void ascii;
  return wrap(
    <Text>
      {before}
      {focus ? <Text inverse>{at === "\n" ? " \n" : at}</Text> : at}
      {after}
    </Text>,
  );
}
