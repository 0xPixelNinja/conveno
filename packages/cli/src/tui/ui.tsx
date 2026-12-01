/**
 * Small building blocks every screen shares. Colours come from the brand tokens; with NO_COLOR or
 * a terminal without colour every colour is undefined and state is carried by words.
 */
import {
  type ColorLevel,
  detectColorLevel,
  detectUnicode,
  type Theme,
  tokens,
} from "@conveno/brand";
import { Box, Text, useInput } from "ink";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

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
}

export interface UiTheme {
  c: Colours;
  /** True when the terminal cannot draw Unicode safely. */
  ascii: boolean;
  /** False when there is no colour at all. */
  colour: boolean;
}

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
  if (level > 0) for (const n of NAMES) c[n] = tokens.color.dark[n];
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

export function Chip({ cli }: { cli: string }) {
  const { c } = useTheme();
  return <Text {...(c.quiet ? { color: c.quiet } : {})}>{chipText(cli)}</Text>;
}

/** A small, dim, uppercase section label. */
export function Label({ children }: { children: string }) {
  const { c } = useTheme();
  return (
    <Text {...(c.quiet ? { color: c.quiet } : { dimColor: true })}>{children.toUpperCase()}</Text>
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
  children,
}: {
  accent?: string | undefined;
  width?: number | string;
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

/* ---------- lists ---------- */

/** A list that keeps the selected row in view and says how many rows are hidden. */
export function ScrollList<T>({
  items,
  selected,
  height,
  renderItem,
  keyOf,
}: {
  items: T[];
  selected: number;
  height: number;
  renderItem(item: T, isSelected: boolean, index: number): ReactNode;
  keyOf(item: T, index: number): string;
}) {
  const { c, ascii } = useTheme();
  const h = Math.max(1, height);
  const total = items.length;
  if (total === 0) return null;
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
  const above = start;
  const below = total - end;
  const dots = ascii ? "..." : "…";
  const quiet = c.quiet ? { color: c.quiet } : { dimColor: true };
  return (
    <Box flexDirection="column">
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
}: TextBoxProps) {
  const { c, ascii } = useTheme();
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
  if (value.length === 0) {
    return (
      <Text>
        {focus ? <Text inverse> </Text> : null}
        <Text {...quiet}>{placeholder ?? ""}</Text>
      </Text>
    );
  }
  const before = value.slice(0, pos);
  const at = value[pos] ?? " ";
  const after = value.slice(pos + 1);
  void ascii;
  return (
    <Text>
      {before}
      {focus ? <Text inverse>{at === "\n" ? " \n" : at}</Text> : at}
      {after}
    </Text>
  );
}
