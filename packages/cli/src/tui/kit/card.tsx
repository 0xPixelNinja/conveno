/**
 * The centred card: one rounded box in the middle of the window, for a page that is a short run of
 * questions (the onboarding). It is the exception to "every page uses the whole window".
 *
 *            c● conveno                        step 2 of 6
 *            ╭─ Which AI tools do you use? ──────────────╮
 *            │                                           │
 *            │   › [x] Claude Code                       │
 *            │     [ ] Codex                             │
 *            │                                           │
 *            │   [ Next ]   Back                         │
 *            ╰───────────────────────────────────────────╯
 *                          ●  ◆  ○  ○  ○
 *                  space pick · ↓ next · esc back
 *
 * `CardFrame` lays it out: the card is min(64, columns - 4) wide, as tall as its content, centred
 * both ways; the key bar is the last row. When the window is short the dots row drops first, then
 * the header line, then the card takes the rows there are and clips. `useCardFocus` is the one
 * focus model every card uses (a list, then a row of buttons), and `CardButtons` draws the buttons.
 */

import { Box, type DOMElement, Text } from "ink";
import { createContext, type ReactNode, useContext, useRef } from "react";
import { useClick } from "../ui.js";
import { fitKeys, KeyBar, type KeyHint, keysWidth } from "./keybar.js";
import { useKeys } from "./layer.js";
import { useLiveState } from "./live.js";
import { Mark } from "./mark.js";
import { cellWidth, wrapRows } from "./text.js";
import { TitledBox } from "./titled-box.js";
import { strong, tint, useKit } from "./util.js";
import { TOO_NARROW, useViewport } from "./viewport.js";
import { WidthContext } from "./width.js";

/** The widest a card gets. */
const CARD_MAX = 64;
/** The widest a wide card gets (long lines, such as the details of a step). */
const CARD_WIDE_MAX = 110;
/** Border, padding and a two-space indent on the left: what the card takes from its width. */
const CARD_CHROME = 6;

/** Width of the card in a window of `columns`. */
export const cardWidth = (columns: number, wide = false): number =>
  Math.max(0, Math.min(wide ? CARD_WIDE_MAX : CARD_MAX, columns - 4));

/** Columns of text inside the card. */
export const cardInner = (columns: number, wide = false): number =>
  Math.max(0, cardWidth(columns, wide) - CARD_CHROME);

/** The lines `text` takes when wrapped at `width`. A word too long for a row is broken, never cut. */
export const wrapLines = (text: string, width: number): string[] => wrapRows(text, width);

/** Where the card sits in the run: `index` is zero-based. */
export interface CardStage {
  index: number;
  count: number;
}

/** What the body of a card is given: its text width and the rows it has. */
interface CardRoom {
  width: number;
  height: number;
}

const RoomContext = createContext<CardRoom>({ width: 50, height: 10 });
export const useCardRoom = (): CardRoom => useContext(RoomContext);

function Dots({ stage }: { stage: CardStage }) {
  const k = useKit();
  const glyph = k.ascii ? { done: "*", now: ">", next: "." } : { done: "●", now: "◆", next: "○" };
  const dots = Array.from({ length: stage.count }, (_, i) => {
    const done = i < stage.index;
    const now = i === stage.index;
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of dots
      <Text key={i} {...(done ? tint(k.c.ok) : now ? tint(k.c.entry) : k.quiet)}>
        {i > 0 ? "  " : ""}
        {done ? glyph.done : now ? glyph.now : glyph.next}
      </Text>
    );
  });
  return <Box>{dots}</Box>;
}

export interface CardFrameProps {
  /** The question, in the top border. None draws a plain top border. */
  title?: string;
  stage: CardStage;
  keys: KeyHint[];
  /** Rows the body needs, not counting the borders or the blank row under the title. */
  need: number;
  /** Use the width the window has (up to 110 columns) instead of the usual 64. */
  wide?: boolean;
  children?: ReactNode;
}

/** The card, its header line, the dots under it and the key bar, laid out for this window. */
export function CardFrame({ title, stage, keys, need, wide = false, children }: CardFrameProps) {
  const k = useKit();
  const { columns, rows } = useViewport();
  if (columns < 40) {
    return (
      <Box width={columns}>
        <Text wrap="truncate" {...k.ink}>
          {TOO_NARROW}
        </Text>
      </Box>
    );
  }
  const w = cardWidth(columns, wide);
  const avail = Math.max(1, rows - 1);
  const inner = cardInner(columns, wide);
  // A title too long for the top border (the question a step asks, in a narrow window) is not
  // cut there: it goes inside the card, wrapped, in bold.
  const titleInside = title !== undefined && cellWidth(title) > w - 6;
  // The title's rows and a blank row under them.
  const titleRows = titleInside ? [...wrapRows(title, inner), ""] : [];
  // Borders and the blank row under the title come on top of the body.
  const full = need + 3 + titleRows.length;
  const showDots = 1 + full + 2 <= avail;
  const showHeader = 1 + full <= avail;
  const above = showHeader ? 1 : 0;
  const below = showDots ? 2 : 0;
  const height = Math.max(1, Math.min(full, avail - above - below));
  const fitted = fitKeys(keys, columns, k.ascii);
  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box
        flexDirection="column"
        width={columns}
        height={avail}
        alignItems="center"
        justifyContent="center"
        overflow="hidden"
      >
        {showHeader ? (
          <Box width={w} justifyContent="space-between" flexShrink={0}>
            <Text>
              <Mark size="small" />
              <Text {...strong(k)} {...k.ink}>
                {" conveno"}
              </Text>
            </Text>
            <Text {...k.quiet}>{`step ${stage.index + 1} of ${stage.count}`}</Text>
          </Box>
        ) : null}
        <TitledBox width={w} height={height} {...(title && !titleInside ? { title } : {})} focused>
          <Box flexDirection="column" width={w - 4} paddingLeft={2}>
            <Text> </Text>
            {titleRows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows of one title
              <Text key={i} {...strong(k)} {...k.ink}>
                {row || " "}
              </Text>
            ))}
            <WidthContext.Provider value={inner}>
              <RoomContext.Provider
                value={{ width: inner, height: Math.max(0, height - 3 - titleRows.length) }}
              >
                {children}
              </RoomContext.Provider>
            </WidthContext.Provider>
          </Box>
        </TitledBox>
        {showDots ? (
          <Box marginTop={1} flexShrink={0}>
            <Dots stage={stage} />
          </Box>
        ) : null}
      </Box>
      <Box width={columns} justifyContent="center" flexShrink={0}>
        <KeyBar width={Math.min(columns, keysWidth(fitted, k.ascii))} keys={fitted} />
      </Box>
    </Box>
  );
}

/* ---------- buttons ---------- */

export interface CardButtonItem {
  id: string;
  label: string;
}

export interface CardButtonsProps {
  items: CardButtonItem[];
  /** The button with the focus, when the buttons have it. */
  focused?: string | undefined;
  /** The button Enter would press from the list: drawn `[ Label ]` while the list has the focus. */
  primary?: string | undefined;
  /** The buttons have the focus. */
  active?: boolean;
  onFocus(id: string): void;
  onPress(id: string): void;
  /** Centre the row in the card. Default left. */
  centred?: boolean;
}

function CardButton({
  label,
  focused,
  marked,
  onClick,
}: {
  label: string;
  focused: boolean;
  marked: boolean;
  onClick: () => void;
}) {
  const k = useKit();
  const ref = useRef<DOMElement>(null);
  useClick(ref, onClick);
  const text = focused || marked ? `[ ${label} ]` : `  ${label}  `;
  const style = focused
    ? {
        ...strong(k),
        ...(k.c.entry ? { backgroundColor: k.c.entry } : {}),
        ...tint(k.c.entry ? (k.c.ground ?? "black") : undefined),
      }
    : marked
      ? { ...tint(k.c.entry), ...strong(k) }
      : k.ink;
  return (
    <Box ref={ref} flexShrink={0}>
      <Text {...style}>{text}</Text>
    </Box>
  );
}

/** A row of buttons. The focused one is filled with the entry colour inside `[ ]`. */
export function CardButtons({
  items,
  focused,
  primary,
  active = true,
  onFocus,
  onPress,
  centred,
}: CardButtonsProps) {
  const room = useCardRoom();
  return (
    <Box {...(centred ? { justifyContent: "center", width: room.width } : {})}>
      {items.map((item) => (
        <CardButton
          key={item.id}
          label={item.label}
          focused={active && item.id === focused}
          marked={!active && item.id === primary}
          onClick={() => {
            onFocus(item.id);
            onPress(item.id);
          }}
        />
      ))}
    </Box>
  );
}

/* ---------- focus ---------- */

export interface CardFocusOptions {
  /** Rows in the list. 0 for a card with only buttons. */
  items?: number;
  /** The row the focus starts on. */
  start?: number;
  /** Buttons, in order. May change while the card is open. */
  buttons?: string[];
  /** The button the focus lands on coming from the list, and the one a card starts on. */
  primary?: string;
  /** Enter or space on a list row: toggle it (a multi list) or choose it (a single one). */
  onItem?(index: number): void;
  onPress(id: string): void;
  /** Keys that press a button at once, such as `{ y: "yes", n: "no" }`. */
  shortcuts?: Record<string, string>;
  isActive?: boolean;
}

export interface CardFocus {
  zone: "list" | "buttons";
  item: number;
  button: string | undefined;
  /** Spread on `Choices`: the keys are the card's, the focus follows `item`. */
  list: {
    focusIndex: number;
    onFocusChange(i: number): void;
    isActive: false;
    showFocus: boolean;
  };
  /** Spread on `CardButtons`. */
  buttons: {
    focused: string | undefined;
    primary: string | undefined;
    active: boolean;
    onFocus(id: string): void;
    onPress(id: string): void;
  };
}

/**
 * The one focus model of a card. The focus is on a list row or on a button.
 *
 * - On the list: down, `j` and tab go to the next row, and from the last row onto the primary
 *   button; up, `k` and shift+tab go back; right jumps to the buttons. Space and enter act on the
 *   row.
 * - On the buttons: left and right move between them (they wrap), tab and down go on, up, `k` and
 *   shift+tab go back to the last row of the list (with no list they move between buttons the
 *   other way). Enter and space press the focused one.
 * - A shortcut key presses its button wherever the focus is. Esc and ctrl+c are the page's.
 *
 * Buttons are named by id, so a button that appears or goes away (Retry, Continue) never leaves
 * the focus on nothing: it falls back to the primary one.
 */
export function useCardFocus(o: CardFocusOptions): CardFocus {
  const count = o.items ?? 0;
  const ids = o.buttons ?? [];
  const primary = o.primary !== undefined && ids.includes(o.primary) ? o.primary : ids[0];
  const [zoneIs, setZone, getZone] = useLiveState<"list" | "buttons">(
    count > 0 ? "list" : "buttons",
  );
  const [item, setItem, getItem] = useLiveState(o.start ?? 0);
  const [picked, setButton, getPicked] = useLiveState<string | undefined>(undefined);

  // Key handlers read through the getters: several keys can arrive before a render.
  const zoneOf = (z: "list" | "buttons"): "list" | "buttons" =>
    count > 0 && (z === "list" || ids.length === 0) ? "list" : "buttons";
  const rowOf = (i: number): number => Math.min(i, Math.max(0, count - 1));
  const buttonOf = (b: string | undefined): string | undefined =>
    b !== undefined && ids.includes(b) ? b : primary;
  const zone = zoneOf(zoneIs);
  const row = rowOf(item);
  const button = buttonOf(picked);

  const toButtons = (id?: string): void => {
    setZone("buttons");
    setButton(id);
  };
  const toList = (): void => setZone("list");
  const moveButton = (by: number): void => {
    const at = Math.max(0, ids.indexOf(buttonOf(getPicked()) ?? ""));
    const next = ids[(((at + by) % ids.length) + ids.length) % ids.length];
    if (next !== undefined) setButton(next);
  };

  useKeys(
    (input, key) => {
      if (key.ctrl || key.meta || key.escape) return;
      const zone = zoneOf(getZone());
      const row = rowOf(getItem());
      const button = buttonOf(getPicked());
      const shortcut = o.shortcuts?.[input];
      if (shortcut !== undefined && ids.includes(shortcut)) {
        o.onPress(shortcut);
        return;
      }
      const down = key.downArrow || input === "j";
      const up = key.upArrow || input === "k";
      const forward = down || (key.tab && !key.shift);
      const back = up || (key.tab && key.shift);
      const act = key.return || input === " ";
      if (zone === "list") {
        if (forward) {
          if (row < count - 1) setItem(row + 1);
          else if (ids.length > 0) toButtons();
        } else if (back) {
          if (row > 0) setItem(row - 1);
        } else if (key.rightArrow) {
          if (ids.length > 0) toButtons();
        } else if (act) o.onItem?.(row);
        return;
      }
      if (ids.length === 0) return;
      if (key.rightArrow) moveButton(1);
      else if (key.leftArrow) moveButton(-1);
      else if (count > 0 && back) {
        setItem(count - 1);
        toList();
      } else if (forward) moveButton(1);
      else if (back) moveButton(-1);
      else if (act && button !== undefined) o.onPress(button);
    },
    { isActive: o.isActive ?? true },
  );

  return {
    zone,
    item: row,
    button,
    list: {
      focusIndex: row,
      onFocusChange: (i) => {
        setItem(i);
        toList();
      },
      isActive: false,
      showFocus: zone === "list",
    },
    buttons: {
      focused: button,
      primary,
      active: zone === "buttons",
      onFocus: (id) => toButtons(id),
      onPress: o.onPress,
    },
  };
}
