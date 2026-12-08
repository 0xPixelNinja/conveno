/**
 * The answer dialog for something a session waits on you for: who asks, what, and the choices.
 * A permission shows its options (allow first, deny last). A question shows its options and, when
 * it takes typed answers, a line to type in. A need that can only be answered in the tool's own
 * window, or on another computer, says so and offers Close.
 */
import type { NeedsYou } from "@conveno/protocol";
import { Box, type DOMElement, Text } from "ink";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Store } from "../contract.js";
import {
  Buttons,
  DraftContext,
  KeyBar,
  type KeyHint,
  useDialogEntry,
  useDialogRoom,
  useKeys,
  wrapRows,
  wrapWords,
} from "../kit/index.js";
import { useLiveState } from "../kit/live.js";
import { strong, tint, useKit } from "../kit/util.js";
import { sortedOptions } from "../needs.js";
import { plain, TextBox, useClick } from "../ui.js";
import { clock } from "./util.js";

export interface NeedAnswerInput {
  optionId?: string;
  text?: string;
}

/** Why a dialog closed on its own. */
export type NeedGone = "cleared" | "expired";

export interface NeedDialogProps {
  /** Who asks: `Codex (api-fix)`. */
  who: string;
  need: NeedsYou;
  /** How many other needs wait after this one. */
  more?: number;
  /**
   * Follow the session's needs in the store: the dialog shows the need as it is now and closes
   * itself, with `onGone`, when it clears or its time is up.
   */
  live?: { store: Store; sessionId: string };
  onGone?(why: NeedGone): void;
  /** The session is on another computer: its name. Nothing can be answered from here. */
  elsewhere?: string;
  /** Resolve to a string to keep the dialog open with it as the error. */
  onAnswer(answer: NeedAnswerInput): Promise<string | undefined>;
}

function Row({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  const ref = useRef<DOMElement>(null);
  useClick(ref, onClick);
  return <Box ref={ref}>{children}</Box>;
}

const NO_UNSUBSCRIBE = (): (() => void) => () => undefined;

export function NeedDialog({
  who,
  need: first,
  more: firstMore = 0,
  live,
  onGone,
  elsewhere,
  onAnswer,
}: NeedDialogProps) {
  const k = useKit();
  const entry = useDialogEntry();
  const sessions = useSyncExternalStore(
    live ? live.store.subscribe : NO_UNSUBSCRIBE,
    live ? () => live.store.getState().sessions : () => undefined,
  );
  const liveNeeds = live ? sessions?.find((s) => s.id === live.sessionId)?.needsYou : undefined;
  const found = live ? liveNeeds?.find((n) => n.id === first.id) : first;
  const need = found ?? first;
  const more = live && found ? (liveNeeds?.length ?? 1) - 1 : firstMore;
  const room = useDialogRoom();
  const draft = useContext(DraftContext);
  const options = sortedOptions(need.options);
  const box = need.allowText;
  const total = options.length + (box ? 1 : 0);
  const inline = need.answerable === "here" && !elsewhere && total > 0;
  const [at, setAt, getAt] = useLiveState(0);
  const [text, setText] = useLiveState("");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const onBox = box && at === options.length;

  useEffect(() => {
    draft.current = text !== "" && !busy;
    entry.hold(busy);
    return () => {
      draft.current = false;
    };
  }, [draft, entry, text, busy]);

  // The need cleared (answered in its own window, or the helper stopped) or ran out of time:
  // there is nothing left to answer, so the dialog goes. Not while our own answer is on its way.
  const gone = useRef(onGone);
  gone.current = onGone;
  const closeGone = (why: NeedGone): void => {
    if (inFlight.current) return;
    entry.close();
    gone.current?.(why);
  };
  const closeGoneRef = useRef(closeGone);
  closeGoneRef.current = closeGone;
  const missing = live !== undefined && found === undefined;
  // `busy` is a dependency so a failed answer for a need that went meanwhile closes it too.
  useEffect(() => {
    if (missing && !busy) closeGoneRef.current("cleared");
  }, [missing, busy]);
  const expiresAt = need.expiresAt ? Date.parse(need.expiresAt) : Number.NaN;
  useEffect(() => {
    if (Number.isNaN(expiresAt)) return;
    const t = setTimeout(
      () => closeGoneRef.current("expired"),
      Math.min(Math.max(0, expiresAt - Date.now()), 2_000_000_000),
    );
    return () => clearTimeout(t);
  }, [expiresAt]);

  const send = async (answer: NeedAnswerInput): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    const result = await onAnswer(answer);
    inFlight.current = false;
    if (typeof result === "string") {
      setError(result);
      setBusy(false);
      return;
    }
    entry.done();
  };
  const pick = (i: number): void => {
    const o = options[i];
    if (o) void send({ optionId: o.id });
  };
  const submitText = (value: string): void => {
    const clean = value.trim();
    if (clean) void send({ text: clean });
  };

  useKeys(
    (input, key) => {
      if (!inline) return;
      const now = Math.min(getAt(), total - 1);
      const inBox = box && now === options.length;
      if (key.upArrow) setAt(Math.max(0, now - 1));
      else if (key.downArrow || (key.tab && !key.shift)) setAt(Math.min(total - 1, now + 1));
      else if (key.tab) setAt(Math.max(0, now - 1));
      else if (key.return) {
        if (!inBox) pick(now);
      } else if (box && !inBox && input && !key.ctrl && !key.meta && !key.escape) {
        // Typing on an option goes to the text line, as in the other prompts.
        setAt(options.length);
        setText((v) => v + input.replace(/[\r\n]+/g, " "));
        setError(undefined);
      }
    },
    { isActive: !busy },
  );

  const w = room.width;
  const head = wrapRows(`${who} ${need.kind === "permission" ? "asks permission" : "asks you"}`, w);
  const textRows = wrapRows(plain(need.text, k.ascii), w);
  const optionRows = options.map((o) => wrapRows(plain(o.label, k.ascii), Math.max(1, w - 2)));
  const expires = need.expiresAt ? clock(Date.parse(need.expiresAt)) : undefined;
  const expiryText = expires && inline ? `It stops waiting at ${expires}.` : undefined;
  const closeNote = elsewhere
    ? `Answer this on ${elsewhere}.`
    : need.answerable === "in-window" || total === 0
      ? "Answer this in its own window."
      : undefined;
  const errorRows = error ? wrapRows(error, w).length : 0;
  // Rows besides the text. When the text would be cut, the spare rows go first: the time it
  // stops waiting, the blank under the text, then the blank above the key bar.
  const rowsFor = (level: number): number =>
    head.length +
    (need.tool ? wrapRows(`Tool  ${need.tool}`, w).length : 0) +
    (level >= 2 ? 0 : 1) + // blank under the text
    (inline
      ? optionRows.reduce((n, r) => n + r.length, 0) +
        (box ? 1 : 0) +
        errorRows +
        (expiryText && level < 1 ? 1 : 0)
      : wrapRows(closeNote ?? "", w).length + 1) +
    (more > 0 ? 1 : 0) +
    (level >= 3 ? 0 : 1) + // the blank above the key bar
    1; // the key bar
  let level = 0;
  while (level < 3 && textRows.length > Math.max(2, room.height - rowsFor(level))) level++;
  const expiryLine = level < 1 ? expiryText : undefined;
  const budget = Math.max(2, room.height - rowsFor(level));
  const shownText =
    textRows.length > budget
      ? [...textRows.slice(0, budget - 1), `${textRows[budget - 1]?.trimEnd() ?? ""}…`]
      : textRows;

  const keys: KeyHint[] = inline
    ? [
        { k: "↑↓", label: "move" },
        { k: "enter", label: onBox ? "send" : "pick" },
        { k: "esc", label: entry.back ? "back" : "close", priority: 1, run: () => entry.close() },
      ]
    : [{ k: "esc", label: entry.back ? "back" : "close", run: () => entry.close() }];
  const pointer = k.ascii ? ">" : "›";

  return (
    <Box flexDirection="column" width={w}>
      <Text wrap="wrap" {...strong(k)} {...k.ink}>
        {head.join("\n")}
      </Text>
      {need.tool ? (
        <Text wrap="wrap" {...k.quiet}>
          {wrapRows(`Tool  ${plain(need.tool, k.ascii)}`, w).join("\n")}
        </Text>
      ) : null}
      <Text wrap="wrap" {...k.ink}>
        {shownText.join("\n")}
      </Text>
      {more > 0 ? (
        <Text wrap="truncate" {...k.quiet}>
          {more === 1 ? "1 more is waiting after this." : `${more} more are waiting after this.`}
        </Text>
      ) : null}
      {level >= 2 ? null : <Text> </Text>}
      {inline ? (
        <Box flexDirection="column">
          {options.map((o, i) => {
            const on = at === i;
            return (
              <Row
                key={o.id}
                onClick={() => {
                  setAt(i);
                  pick(i);
                }}
              >
                <Text wrap="truncate">
                  <Text {...tint(k.c.entry)}>{on ? `${pointer} ` : "  "}</Text>
                  <Text {...(on ? { ...tint(k.c.entry), ...strong(k) } : k.ink)}>
                    {optionRows[i]?.join(`\n  `)}
                  </Text>
                </Text>
              </Row>
            );
          })}
          {box ? (
            <Box>
              <Text {...tint(k.c.entry)}>{onBox ? `${pointer} ` : "  "}</Text>
              <TextBox
                value={text}
                onChange={(v) => {
                  setText(v);
                  setError(undefined);
                }}
                onSubmit={submitText}
                onFocusRequest={() => setAt(options.length)}
                focus={!busy && onBox}
                placeholder={options.length > 0 ? "or type an answer" : "type an answer"}
              />
            </Box>
          ) : null}
          {error ? (
            <Text wrap="wrap" {...tint(k.c.error)}>
              {wrapWords(error, w)}
            </Text>
          ) : null}
          {expiryLine ? (
            <Text wrap="truncate" {...k.quiet}>
              {expiryLine}
            </Text>
          ) : null}
        </Box>
      ) : (
        <Box flexDirection="column">
          <Text wrap="wrap" {...k.ink}>
            {wrapWords(closeNote ?? "", w)}
          </Text>
          <Box marginTop={1}>
            <Buttons
              items={[{ id: "close", label: "Close" }]}
              value="close"
              onChange={() => undefined}
              onSubmit={() => entry.close()}
            />
          </Box>
        </Box>
      )}
      <Box marginTop={level >= 3 ? 0 : 1}>
        <KeyBar keys={keys} width={w} />
      </Box>
    </Box>
  );
}
