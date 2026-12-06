// The onboarding screens (tui/DESIGN.md, "Onboarding"): each step is one centred card (kit/card.tsx)
// with its question as the title, a list and/or text, and buttons at the bottom.
// State lives in `state.ts`; every side effect goes through `OnboardingDeps`.
import type { CliKind } from "@conveno/protocol";
import { Box, Text } from "ink";
import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import { ACCESS_TEXT, WORKER_ACCESS } from "../../worker-access.js";
import {
  CardButtons,
  type CardFocus,
  CardFrame,
  Choices,
  cardInner,
  cellWidth,
  choiceRows,
  type KeyHint,
  Mark,
  Spinner,
  type StepRow,
  Steps,
  stepsHeight,
  useCardFocus,
  useCardRoom,
  useKeys,
  useViewport,
  wrapLines,
  wrapRows,
} from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { plain, ScrollView, useTheme } from "../ui.js";
import {
  FIRST_RUN_APPROVALS,
  SAMPLE_TASK,
  SHORT_NAMES,
  TOOL_ORDER,
  toolName,
  WELCOME_LINES,
} from "./copy.js";
import type { OnboardingDeps } from "./deps.js";
import type { OnboardingProps } from "./props.js";
import {
  type Action,
  activeTools,
  connectedRows,
  didSomething,
  initialState,
  lastLead,
  leadLost,
  progress,
  type Row,
  reduce,
  removedTools,
  type State,
  settled,
} from "./state.js";

/* ---------- keys ---------- */

// Every key in the key bar types its key when clicked, so a click and a key press do the same.
const ENTER = "\r";
const ESC = "\u001b";
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const QUIT: KeyHint = { k: "ctrl+c", label: "quit", priority: -1, send: "\u0003" };
const hint = (k: string, label: string, send?: string, priority = 0): KeyHint => ({
  k,
  label,
  priority,
  ...(send !== undefined ? { send } : {}),
});

interface ButtonDef {
  id: string;
  label: string;
}

/**
 * The key bar for a card with buttons: what Enter does now, how to move, and Esc. `list` says the
 * card has a list above the buttons, `back` that Esc goes back.
 */
function buttonKeys(
  focus: CardFocus,
  items: ButtonDef[],
  o: { list?: boolean; back?: boolean; extra?: KeyHint[] } = {},
): KeyHint[] {
  const label = items.find((b) => b.id === focus.button)?.label ?? "ok";
  const keys: KeyHint[] = [hint("enter", label.toLowerCase(), ENTER, 4)];
  if (o.list) keys.push(hint("↑", "list", UP, 3));
  else if (items.length > 1) keys.push(hint("←→", "choose", undefined, 3));
  keys.push(...(o.extra ?? []));
  if (o.back) keys.push(hint("esc", "back", ESC, 1));
  return keys;
}

/* ---------- the page ---------- */

const useInner = (): number => cardInner(useViewport().columns);

function useWords(): (s: string) => string {
  const { ascii } = useTheme();
  return (s) => plain(s, ascii);
}

/** The words a step shows in one card: its title, where it is in the run, its keys and its rows. */
function Page({
  s,
  title,
  keys,
  need,
  wide = false,
  children,
}: {
  s: State;
  title?: string;
  keys: KeyHint[];
  need: number;
  wide?: boolean;
  children?: ReactNode;
}) {
  const k = useKit();
  const { stages, index } = progress(s);
  return (
    <CardFrame
      {...(title ? { title: plain(title, k.ascii) } : {})}
      stage={{ index, count: stages.length }}
      keys={[...keys, QUIT]}
      need={need}
      {...(wide ? { wide } : {})}
    >
      {children}
    </CardFrame>
  );
}

/* ---------- small pieces ---------- */

type Tone = "ink" | "quiet" | "warn" | "error" | "ok" | "entry";

/** A paragraph, wrapped to the card, one `Text` per row. */
function Para({
  children,
  tone = "ink",
  bold = false,
  centred = false,
}: {
  children: string;
  tone?: Tone;
  bold?: boolean;
  centred?: boolean;
}) {
  const k = useKit();
  const inner = useInner();
  const w = useWords();
  return (
    <>
      {wrapLines(w(children), inner).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: wrapped rows are positional
        <Box key={i} width={inner} {...(centred ? { justifyContent: "center" } : {})}>
          <Text wrap="truncate" {...tint(k.c[tone])} {...(bold ? strong(k) : {})}>
            {line}
          </Text>
        </Box>
      ))}
    </>
  );
}

/** Rows a paragraph takes in this window. */
function useRows(): (text: string) => number {
  const inner = useInner();
  const w = useWords();
  return (text) => wrapLines(w(text), inner).length;
}

const Gap = () => <Text> </Text>;

const list = (names: string[]): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** The two buttons of a yes/no card. */
function Choice({
  items,
  focus,
  centred,
}: {
  items: ButtonDef[];
  focus: CardFocus;
  centred?: boolean;
}) {
  return <CardButtons items={items} {...focus.buttons} {...(centred ? { centred } : {})} />;
}

/* ---------- steps ---------- */

/** Width of the large mark: the block c and the line out of it (Unicode), or `c ----*`. */
const markWidth = (ascii: boolean): number => (ascii ? 7 : 15);
const markHeight = (ascii: boolean): number => (ascii ? 2 : 6);

function Welcome({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const k = useKit();
  const { rows } = useViewport();
  const inner = useInner();
  const count = useRows();
  const [first = "", second = ""] = WELCOME_LINES;
  const focus = useCardFocus({
    buttons: ["go"],
    onPress: () => dispatch({ type: "begin" }),
  });
  const text = count(first) + count(second) + 2;
  // The mark needs its rows and a gap, and the card its borders, header, dots and key bar.
  const mark = rows >= text + markHeight(k.ascii) + 1 + 9;
  const items = [{ id: "go", label: "Let's set it up" }];
  return (
    <Page s={s} keys={buttonKeys(focus, items)} need={text + (mark ? markHeight(k.ascii) + 1 : 0)}>
      <Box flexDirection="column" width={inner} alignItems="center">
        {mark ? (
          <>
            <Box width={markWidth(k.ascii)}>
              <Mark animate />
            </Box>
            <Gap />
          </>
        ) : null}
        <Para centred>{first}</Para>
        <Para tone="quiet" centred>
          {second}
        </Para>
        <Gap />
        <Choice items={items} focus={focus} centred />
      </Box>
    </Page>
  );
}

const TOOLS_SUB = "Pick the ones you use. You can change this later.";

function ToolsWait({ s }: { s: State }) {
  return (
    <Page s={s} title="Which AI tools do you use?" keys={[hint("esc", "back", ESC, 1)]} need={1}>
      <Spinner label="Checking your tools…" />
    </Page>
  );
}

function ToolsStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const count = useRows();
  const items = TOOL_ORDER.map((cli) => ({ id: cli, label: toolName(cli) }));
  const buttons = [
    { id: "next", label: "Next" },
    { id: "back", label: "Back" },
  ];
  const toggle = (i: number): void => {
    const id = items[i]?.id;
    if (!id) return;
    dispatch({
      type: "pick",
      ids: s.picked.includes(id) ? s.picked.filter((c) => c !== id) : [...s.picked, id],
    });
  };
  const focus = useCardFocus({
    items: items.length,
    buttons: buttons.map((b) => b.id),
    primary: "next",
    onItem: toggle,
    onPress: (id) => dispatch({ type: id === "next" ? "submitTools" : "back" }),
  });
  const keys =
    focus.zone === "list"
      ? [hint("space", "pick", " ", 4), hint("↓", "next", DOWN, 3), hint("esc", "back", ESC, 1)]
      : buttonKeys(focus, buttons, { list: true, back: true });
  return (
    <Page
      s={s}
      title="Which AI tools do you use?"
      keys={keys}
      need={count(TOOLS_SUB) + 1 + items.length + 1 + 1}
    >
      <Para tone="quiet">{TOOLS_SUB}</Para>
      <Gap />
      <Choices
        multi
        items={items}
        value={s.picked}
        onChange={(ids) => dispatch({ type: "pick", ids: ids as CliKind[] })}
        onSubmit={() => {}}
        {...focus.list}
      />
      {s.notice ? <Para tone="warn">{s.notice}</Para> : <Gap />}
      <CardButtons items={buttons} {...focus.buttons} />
    </Page>
  );
}

function RemoveStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const count = useRows();
  const gone = removedTools(s);
  const names = list(gone.map((t) => t.name));
  const text = `Conveno will disconnect ${names}. ${gone.length > 1 ? "They keep" : "It keeps"} working as before.`;
  const items = [
    { id: "no", label: "No, keep it" },
    { id: "yes", label: "Yes, remove it" },
  ];
  const focus = useCardFocus({
    buttons: ["no", "yes"],
    primary: "no",
    shortcuts: { y: "yes", n: "no" },
    onPress: (id) => dispatch({ type: "confirmRemove", yes: id === "yes" }),
  });
  return (
    <Page
      s={s}
      title={`Remove Conveno from ${names}?`}
      keys={buttonKeys(focus, items, { back: true })}
      need={count(text) + 2}
    >
      <Para>{text}</Para>
      <Gap />
      <Choice items={items} focus={focus} />
    </Page>
  );
}

/** Keys of a list that is chosen from and goes on. */
const LIST_KEYS: KeyHint[] = [
  hint("↑↓", "move"),
  hint("enter", "choose", ENTER, 4),
  hint("esc", "back", ESC, 1),
];

function LeadStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const count = useRows();
  const tools = activeTools(s);
  const sub = "Who hands out the work? You can change this later.";
  const [pick, setPick] = useState<string[]>(s.lead ? [s.lead] : []);
  const choose = (cli: CliKind | undefined): void => {
    if (cli) dispatch({ type: "chooseLead", cli });
  };
  const focus = useCardFocus({
    items: tools.length,
    start: Math.max(
      0,
      tools.findIndex((t) => t.cli === s.lead),
    ),
    onPress: () => {},
    onItem: (i) => choose(tools[i]?.cli),
  });
  return (
    <Page s={s} title="Who's in charge?" keys={LIST_KEYS} need={count(sub) + 1 + tools.length}>
      <Para tone="quiet">{sub}</Para>
      <Gap />
      <Choices
        items={tools.map((t) => ({ id: t.cli, label: t.name }))}
        value={pick}
        onChange={setPick}
        onSubmit={(ids) => choose((ids[0] ?? s.lead) as CliKind | undefined)}
        {...focus.list}
      />
    </Page>
  );
}

function AccessStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const count = useRows();
  const inner = useInner();
  const sub = "Workers are sessions Conveno starts for you. You can change this later.";
  const [pick, setPick] = useState<string[]>([s.access]);
  const choose = (id: string | undefined): void => {
    const access = WORKER_ACCESS.find((a) => a === (id ?? s.access)) ?? s.access;
    dispatch({ type: "chooseAccess", access });
  };
  const focus = useCardFocus({
    items: WORKER_ACCESS.length,
    start: WORKER_ACCESS.indexOf(s.access),
    onPress: () => {},
    onItem: (i) => choose(WORKER_ACCESS[i]),
  });
  const items = WORKER_ACCESS.map((id) => ({
    id,
    label: ACCESS_TEXT[id].label,
    hint: ACCESS_TEXT[id].hint,
  }));
  return (
    <Page
      s={s}
      title="What may background workers do?"
      keys={LIST_KEYS}
      need={count(sub) + 1 + choiceRows(items, inner)}
    >
      <Para tone="quiet">{sub}</Para>
      <Gap />
      <Choices
        items={items}
        value={pick}
        onChange={setPick}
        onSubmit={(ids) => choose(ids[0])}
        {...focus.list}
      />
    </Page>
  );
}

function QuestionStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const count = useRows();
  const q = s.questions[s.qIndex];
  const missing = q?.kind === "missing";
  const items = missing
    ? [
        { id: "skip", label: "Skip it" },
        { id: "back", label: "Back to the list" },
      ]
    : [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ];
  const focus = useCardFocus({
    buttons: items.map((b) => b.id),
    primary: missing ? "skip" : q?.defaultYes ? "yes" : "no",
    ...(missing ? {} : { shortcuts: { y: "yes", n: "no" } }),
    onPress: (id) => {
      if (id === "back") dispatch({ type: "backToTools" });
      else dispatch({ type: "answer", yes: id === "yes" || id === "skip" });
    },
  });
  if (!q) return null;
  const counter = missing ? [] : [`Question ${s.qIndex + 1} of ${s.questions.length}`];
  return (
    <Page
      s={s}
      title={q.title}
      keys={buttonKeys(focus, items, { back: true })}
      need={counter.length * 2 + count(q.text) + 2}
    >
      {counter.map((c) => (
        <Box key={c} flexDirection="column">
          <Para tone="quiet">{c}</Para>
          <Gap />
        </Box>
      ))}
      <Para>{q.text}</Para>
      <Gap />
      <Choice items={items} focus={focus} />
    </Page>
  );
}

/** The details panel's lines: every row's commands, files, backups and output. */
/** The details, wrapped: a command, a path or an error in them is never cut. They scroll. */
function detailLines(rows: Row[], workers: string[], width: number): string[] {
  const out: string[] = [];
  const add = (l: string): void => {
    out.push(...wrapRows(l, width - 2).map((row) => `  ${row}`));
  };
  for (const r of rows) {
    out.push(`${r.name}`);
    if (r.log.length === 0) out.push("  nothing to show yet");
    for (const l of r.log) add(l);
  }
  if (workers.length > 0) {
    out.push("Getting workers ready");
    for (const l of workers) add(l);
  }
  return out;
}

function stepRows(s: State, w: (x: string) => string): StepRow[] {
  return s.rows.map((r) => ({
    id: `${r.cli}:${r.kind}`,
    label: r.name,
    state: r.state,
    ...(r.note ? { note: w(r.note) } : {}),
  }));
}

/** Wait this long on one tool before saying it is still being checked. */
const SLOW_MS = 4000;

function WorkingStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const w = useWords();
  const { columns } = useViewport();
  // The details use the width the window has; the rest of the card keeps its usual width.
  const inner = cardInner(columns, s.showDetails);
  const failed = s.rows.filter((r) => r.state === "failed");
  const slow = s.rows.filter((r) => r.state === "working" && r.slow);
  const buttons: ButtonDef[] = [];
  if (s.stopping) {
    // Nothing to press while it stops.
  } else if (failed.length > 0) {
    buttons.push({ id: "retry", label: "Try again" }, { id: "skip", label: "Skip" });
  } else if (slow.length > 0) {
    buttons.push({ id: "skipslow", label: "Skip it" });
  } else if (settled(s)) {
    buttons.push({ id: "continue", label: "Continue" });
  }
  if (!s.stopping) buttons.push({ id: "details", label: "Details" });
  const focus = useCardFocus({
    buttons: buttons.map((b) => b.id),
    shortcuts: {
      ...(failed.length > 0 ? { r: "retry", s: "skip" } : {}),
      ...(failed.length === 0 && slow.length > 0 ? { s: "skipslow" } : {}),
      d: "details",
    },
    onPress: (id) => {
      if (id === "retry") dispatch({ type: "retry" });
      else if (id === "skip") dispatch({ type: "skip" });
      else if (id === "skipslow") {
        for (const r of slow) dispatch({ type: "rowSkipped", cli: r.cli });
      } else if (id === "details") dispatch({ type: "toggleDetails" });
      else dispatch({ type: "continue" });
    },
  });
  const notes = [
    ...slow.map((r) => `Still checking ${r.name}… Press s to skip it.`),
    ...(s.stopping ? ["Stopping. One moment."] : []),
  ];
  const reasons = failed.flatMap((r) =>
    wrapLines(w(r.reason ?? "Something went wrong."), inner).map((line) => ({ cli: r.cli, line })),
  );
  const fixed =
    stepsHeight(stepRows(s, w), inner) +
    (s.workers ? 1 : 0) +
    (reasons.length > 0 ? 1 + reasons.length : 0) +
    notes.length +
    2;
  const lines = s.showDetails ? detailLines(s.rows, s.workers?.log ?? [], inner) : [];
  const need = fixed + (s.showDetails ? 2 + Math.max(4, Math.min(lines.length, 12)) : 0);
  return (
    <Page
      s={s}
      title={w("Setting things up…")}
      wide={s.showDetails}
      keys={
        s.stopping
          ? []
          : buttonKeys(focus, buttons, {
              extra: [
                ...(failed.length === 0 && slow.length > 0 ? [hint("s", "skip", "s", 2)] : []),
                hint("d", s.showDetails ? "hide details" : "details", "d", 1),
              ],
            })
      }
      need={need}
    >
      <WorkingBody s={s} reasons={reasons} notes={notes} lines={lines} fixed={fixed}>
        <CardButtons items={buttons} {...focus.buttons} />
      </WorkingBody>
    </Page>
  );
}

function WorkingBody({
  s,
  reasons,
  notes,
  lines,
  fixed,
  children,
}: {
  s: State;
  reasons: { cli: CliKind; line: string }[];
  notes: string[];
  lines: string[];
  fixed: number;
  children: ReactNode;
}) {
  const w = useWords();
  const k = useKit();
  const room = useCardRoom();
  const inner = room.width;
  // In a small window the details take the card: the rows above them give way, because the
  // details name every tool themselves.
  const roomy = room.height - fixed - 2;
  const tight = s.showDetails && roomy < 4;
  const detailsH = tight ? room.height - notes.length - 3 : roomy;
  const [hidden, setHidden] = useState({ above: 0, below: 0 });
  return (
    <>
      {tight ? null : <Steps rows={stepRows(s, w)} width={inner} />}
      {s.workers && !tight ? (
        <Steps
          width={inner}
          rows={[
            {
              id: "workers",
              label: "Getting workers ready",
              state: s.workers.state,
              ...(s.workers.state === "done"
                ? { note: "ready" }
                : s.workers.state === "skipped"
                  ? { note: "they will download on first use" }
                  : {}),
            },
          ]}
        />
      ) : null}
      {reasons.length > 0 && !tight ? (
        <>
          <Gap />
          {reasons.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: wrapped rows are positional
            <Text key={`${r.cli}${i}`} wrap="truncate" {...tint(k.c.error)}>
              {r.line}
            </Text>
          ))}
        </>
      ) : null}
      {notes.map((n) => (
        <Text key={n} wrap="truncate" {...k.quiet}>
          {w(n)}
        </Text>
      ))}
      {s.showDetails && detailsH >= 2 ? (
        <>
          {tight ? null : <Gap />}
          <Text wrap="truncate" {...k.quiet}>
            {plain(
              `Details${hidden.above > 0 ? "   ↑ more above" : ""}${hidden.below > 0 ? "   ↓ more below" : ""}`,
              k.ascii,
            )}
          </Text>
          <ScrollView
            height={detailsH}
            stickToBottom
            onWindow={setHidden}
            lines={lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static lines
              <Text key={i} wrap="truncate" {...k.quiet}>
                {l}
              </Text>
            ))}
          />
        </>
      ) : null}
      <Gap />
      {children}
    </>
  );
}

function AccountStep({
  s,
  signIn,
  later,
  cancel,
}: {
  s: State;
  signIn(): void;
  later(): void;
  cancel(): void;
}) {
  return s.signIn === "waiting" ? (
    <AccountWaiting s={s} cancel={cancel} />
  ) : (
    <AccountAsk s={s} signIn={signIn} later={later} />
  );
}

const ACCOUNT_TEXT = "Have another computer? Sign in and its tools join your team.";

function AccountAsk({ s, signIn, later }: { s: State; signIn(): void; later(): void }) {
  const count = useRows();
  const items = [
    { id: "later", label: "Maybe later" },
    { id: "in", label: "Sign in" },
  ];
  const focus = useCardFocus({
    buttons: ["later", "in"],
    primary: "later",
    onPress: (id) => (id === "in" ? signIn() : later()),
  });
  return (
    <Page
      s={s}
      title="Other computers"
      keys={buttonKeys(focus, items)}
      need={count(ACCOUNT_TEXT) + 2 + (s.notice ? 1 + count(s.notice) : 0)}
    >
      <Para>{ACCOUNT_TEXT}</Para>
      {s.notice ? (
        <>
          <Gap />
          <Para tone="warn">{s.notice}</Para>
        </>
      ) : null}
      <Gap />
      <Choice items={items} focus={focus} />
    </Page>
  );
}

function AccountWaiting({ s, cancel }: { s: State; cancel(): void }) {
  const count = useRows();
  const items = [{ id: "cancel", label: "Cancel" }];
  const focus = useCardFocus({ buttons: ["cancel"], onPress: cancel });
  const info = s.signInCode;
  const code = info ? `Check the code matches: ${info.code}` : undefined;
  const lost = info?.page
    ? "Didn't open? Go to this page and type the code:"
    : "Didn't open? Go to:";
  // The address has a row of its own, never cut, so it can be read and copied.
  const page = info ? (info.page ?? info.url) : undefined;
  return (
    <Page
      s={s}
      title="Other computers"
      keys={[hint("enter", "cancel", ENTER, 4), hint("esc", "cancel", ESC, 1)]}
      need={1 + (code && page ? count(code) + 1 + count(lost) + count(page) : 0) + 2}
    >
      <Spinner label="Approve in your browser" />
      {code && page ? (
        <>
          <Para tone="quiet">{code}</Para>
          <Gap />
          <Para tone="quiet">{lost}</Para>
          <Para>{page}</Para>
        </>
      ) : null}
      <Gap />
      <Choice items={items} focus={focus} />
    </Page>
  );
}

/** What the person should try, in two parts: the line, and the example (in the entry colour). */
function tryParts(s: State): { text: string; example?: string } {
  const rows = connectedRows(s);
  const lead = lastLead(s);
  if (!lead) return { text: "" };
  const name = toolName(lead);
  const other = rows.find((r) => r.cli !== lead);
  if (other) {
    return {
      text: `Open ${name} as usual and try:`,
      example: `"ask ${SHORT_NAMES[other.cli]} to ${SAMPLE_TASK}"`,
    };
  }
  return {
    text: s.signedIn
      ? `Open ${name} as usual.`
      : `Open ${name} as usual. Add more tools any time with conveno setup.`,
  };
}

/** The one-time approvals the connected tools will ask for. */
function firstRunApprovals(s: State): string[] {
  return connectedRows(s).flatMap((r) => {
    const note = FIRST_RUN_APPROVALS[r.cli];
    if (!note || r.approved === true) return [];
    return [note];
  });
}

function FinishStep({
  s,
  dispatch,
  onDone,
}: {
  s: State;
  dispatch(a: Action): void;
  onDone(r: "home" | "quit"): void;
}) {
  const k = useKit();
  const w = useWords();
  const inner = useInner();
  const text = (t: string, tone: Tone = "ink", bold = false): ReactNode[] =>
    wrapLines(w(t), inner).map((line, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: wrapped rows are positional
      <Text key={`${t}${i}`} wrap="truncate" {...tint(k.c[tone])} {...(bold ? strong(k) : {})}>
        {line}
      </Text>
    ));
  const connected = connectedRows(s);
  const done = s.rows.filter((r) => r.state === "done");
  const nothing = !didSomething(s);
  // The tool the person put in charge did not connect: say so, and offer to fix it.
  const leadMissing = leadLost(s);
  const leadName = s.lead ? toolName(s.lead) : "";
  const { rows } = useViewport();
  // `level` 0 is the full page; 1 leaves out the last quiet line; 2 leaves out the blank rows too.
  const build = (level: number): ReactNode[] => {
    const blank = (n: number): ReactNode[] => (level >= 2 ? [] : [<Text key={`gap${n}`}> </Text>]);
    const lines: ReactNode[] = [];
    if (nothing) {
      lines.push(
        ...text("Nothing was set up.", "ink", true),
        ...blank(1),
        ...text("No tool was connected. Go back to the list to try again.", "quiet"),
      );
    } else {
      lines.push(...text(connected.length > 0 ? "Conveno is ready." : "All done.", "ink", true));
      lines.push(...blank(1));
      const labelW = Math.max(0, ...done.map((r) => r.name.length));
      for (const r of done) {
        const note = w(r.note ?? "");
        // A note too long for the row goes under the name, wrapped, never cut.
        const under = note !== "" && 2 + labelW + 3 + cellWidth(note) > inner;
        lines.push(
          <Text key={`${r.cli}:${r.kind}`} wrap="truncate">
            <Text {...tint(k.c.ok)}>{k.ascii ? "+ " : "✓ "}</Text>
            <Text {...k.ink}>{r.name.padEnd(labelW)}</Text>
            {under ? null : <Text {...k.quiet}>{`   ${note}`}</Text>}
          </Text>,
        );
        if (under) {
          lines.push(
            ...wrapRows(note, inner - 2).map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows of one note
              <Text key={`${r.cli}:${r.kind}:${i}`} {...k.quiet}>{`  ${row}`}</Text>
            )),
          );
        }
      }
      if (leadMissing) {
        lines.push(
          ...blank(2),
          ...text(`${leadName} didn't connect, so no one is in charge yet.`, "warn"),
          ...text("Try it again, or pick another tool to lead.", "quiet"),
        );
      } else {
        const tryIt = tryParts(s);
        if (tryIt.text) {
          lines.push(...blank(2), ...text(tryIt.text));
          if (tryIt.example) lines.push(...text(tryIt.example, "entry"));
        }
      }
      if (s.signedInNow) {
        lines.push(
          ...text(
            "You're signed in. To start your 14-day trial or link another computer, choose Other computers in Conveno.",
          ),
        );
      }
      // Only a tool whose settings this setup changed has anything to reload.
      const open = connected.filter((r) => r.changed !== false && s.runningTools.includes(r.cli));
      if (open.length > 0) {
        lines.push(...blank(3));
        for (const r of open) {
          lines.push(...text(`${r.name} is open. Restart it to pick up Conveno.`, "warn"));
        }
      }
      const approvals = firstRunApprovals(s);
      if (approvals.length > 0) {
        lines.push(...blank(4), ...text("The first time you open them:", "quiet"));
        for (const a of approvals) lines.push(...text(a));
      }
      if (level === 0) {
        lines.push(...blank(5), ...text("Run conveno any time to see your team.", "quiet"));
      }
    }
    return lines;
  };
  // The card alone: borders, the blank row under the title, a gap and the buttons, and the key bar.
  // The dots and the header line give way before the words do.
  const lines =
    [0, 1, 2].map((l) => build(l)).find((l) => l.length + 2 + 3 + 1 <= rows) ?? build(2);

  const items: ButtonDef[] = nothing
    ? [
        { id: "back", label: "Back to the list" },
        { id: "quit", label: "Quit" },
      ]
    : leadMissing
      ? [
          { id: "again", label: "Try again" },
          { id: "another", label: "Pick another lead" },
          { id: "home", label: "Open my team" },
        ]
      : [{ id: "home", label: "Open my team" }];
  const focus = useCardFocus({
    buttons: items.map((b) => b.id),
    onPress: (id) => {
      if (id === "back") dispatch({ type: "backToTools" });
      else if (id === "again") dispatch({ type: "leadAgain", mode: "retry" });
      else if (id === "another") dispatch({ type: "leadAgain", mode: "another" });
      else onDone(id === "quit" ? "quit" : "home");
    },
  });
  return (
    <Page
      s={s}
      keys={buttonKeys(focus, items, {
        extra: [hint("q", "quit", "q", 2)],
      })}
      need={lines.length + 2}
    >
      <FinishBody lines={lines}>
        <CardButtons items={items} {...focus.buttons} />
      </FinishBody>
    </Page>
  );
}

function FinishBody({ lines, children }: { lines: ReactNode[]; children: ReactNode }) {
  const room = useCardRoom();
  return (
    <>
      <ScrollView lines={lines} height={Math.max(1, Math.min(lines.length, room.height - 2))} />
      <Gap />
      {children}
    </>
  );
}

/* ---------- the app ---------- */

/** How long ctrl+c waits for the step that is running to finish before it gives up on it. */
const STOP_WAIT_MS = 4000;

/** One step of the work, running now. */
interface Running {
  cli: CliKind;
  ctl: AbortController;
  /** The person skipped this tool while it ran. */
  skipped: boolean;
  promise: Promise<void>;
}

/** The line printed after the app closes, from what the stopped setup did. */
function stopLine(
  done: { set: string[]; removed: string[] },
  unfinished: string | undefined,
): string {
  const parts: string[] = [];
  if (done.set.length > 0) {
    parts.push(`${list(done.set)} ${done.set.length > 1 ? "were" : "was"} set up`);
  }
  if (done.removed.length > 0) parts.push(`Conveno was taken out of ${list(done.removed)}`);
  const first =
    parts.length === 0
      ? "Setup stopped. Nothing was changed."
      : `Setup stopped. ${parts.join(", ")}; the rest wasn't.`;
  return unfinished
    ? `${first} ${unfinished} may not have finished. Run conveno doctor to check.`
    : first;
}

export function Onboarding({
  deps,
  start,
  onDone,
  slowMs = SLOW_MS,
  stopWaitMs = STOP_WAIT_MS,
  stopRef,
}: OnboardingProps) {
  const [s, dispatch] = useReducer(reduce, start, initialState);
  const sRef = useRef(s);
  sRef.current = s;
  const live = useRef(true);
  const running = useRef<Running | null>(null);
  const stopping = useRef(false);
  const probeCtl = useRef<AbortController | null>(null);
  const probed = useRef(false);
  const finished = useRef<{ set: string[]; removed: string[] }>({ set: [], removed: [] });
  const [tick, bump] = useState(0);
  const depsRef = useRef<OnboardingDeps>(deps);
  depsRef.current = deps;
  const abort = useRef<AbortController | null>(null);
  const led = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      abort.current?.abort();
      probeCtl.current?.abort();
      running.current?.ctl.abort();
    };
  }, []);

  // ctrl+c while the tools are being set up: stop between files (what was written is put back),
  // wait a moment for the step that is running, and say what happened. Elsewhere it just leaves.
  useEffect(() => {
    if (!stopRef) return;
    stopRef.current = async () => {
      if (sRef.current.step !== "working") return undefined;
      if (stopping.current) return undefined;
      stopping.current = true;
      dispatch({ type: "stopping" });
      probeCtl.current?.abort();
      const run = running.current;
      run?.ctl.abort();
      let unfinished: string | undefined;
      if (run) {
        const quick = await Promise.race([
          run.promise.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), stopWaitMs)),
        ]);
        if (!quick) unfinished = sRef.current.rows.find((r) => r.cli === run.cli)?.name;
      }
      return stopLine(finished.current, unfinished);
    };
    return () => {
      stopRef.current = undefined;
    };
  }, [stopRef, stopWaitMs]);

  // Look at what is on this computer.
  useEffect(() => {
    const d = depsRef.current;
    void Promise.all([
      d.detect(),
      d.signedIn().catch(() => false),
      d.chosen().catch(() => [] as CliKind[]),
      d.workerAccess().catch(() => undefined),
    ]).then(([tools, signedIn, chosen, access]) => {
      if (live.current)
        dispatch({ type: "loaded", tools, signedIn, chosen, ...(access ? { access } : {}) });
    });
  }, []);

  // Save the choice once, when the work is done: the tools that were set up, and the lead among
  // them (there is one only when it was asked about). Nothing is saved when nothing got set up.
  useEffect(() => {
    if (s.step !== "account" && s.step !== "finish") return;
    if (led.current) return;
    led.current = true;
    void depsRef.current.saveWorkerAccess(s.access).catch(() => {});
    const tools = connectedRows(s).map((r) => r.cli);
    if (tools.length === 0) return;
    const lead = s.lead && tools.includes(s.lead) ? s.lead : undefined;
    void depsRef.current.saveChoice(tools, lead).catch(() => {});
  }, [s]);

  // Look at every tool at once, so one that hangs costs one wait, not one for each question.
  useEffect(() => {
    if (s.step !== "working" || probed.current) return;
    probed.current = true;
    const clis = s.rows.filter((r) => r.kind === "setup").map((r) => r.cli);
    if (clis.length === 0) return;
    const ctl = new AbortController();
    probeCtl.current = ctl;
    void depsRef.current.probe(clis, { signal: ctl.signal }).catch(() => undefined);
  }, [s.step, s.rows]);

  // Work through the rows, one at a time: install, update, then connect.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` re-runs this when a step ends.
  useEffect(() => {
    if (s.step !== "working" || stopping.current || running.current) return;
    if (s.rows.some((r) => r.state === "working")) return;
    const next = s.rows.find((r) => r.state === "waiting");
    if (!next) return;
    const d = depsRef.current;
    const cli = next.cli;
    const ctl = new AbortController();
    const io = {
      line: (line: string) => live.current && dispatch({ type: "rowLine", cli, line }),
      signal: ctl.signal,
    };
    dispatch({ type: "rowStart", cli });
    const timer = setTimeout(() => {
      if (live.current && !stopping.current) dispatch({ type: "rowSlow", cli });
    }, slowMs);
    const run = { cli, ctl, skipped: false } as Running;
    const step = async (): Promise<Action> => {
      try {
        if (next.kind === "remove")
          return { type: "rowDone", cli, result: await d.disconnect(cli, io) };
        if (next.install) {
          const r = await d.install(cli, io);
          if (!r.ok) return { type: "rowDone", cli, result: r };
          if (live.current && !stopping.current && !run.skipped)
            dispatch({ type: "rowInstalled", cli });
        }
        if (next.update) {
          const r = await d.update(cli, io);
          if (!r.ok) return { type: "rowDone", cli, result: r };
          if (live.current && !stopping.current && !run.skipped)
            dispatch({ type: "rowUpdated", cli });
        }
        return { type: "rowDone", cli, result: await d.connect(cli, next.accept, io) };
      } catch (e) {
        return {
          type: "rowDone",
          cli,
          result: {
            ok: false,
            reason: `Couldn't set up ${next.name}. Try again, or skip it.`,
            details: [e instanceof Error ? e.message : String(e)],
          },
        };
      }
    };
    run.promise = step().then((result) => {
      clearTimeout(timer);
      running.current = null;
      if (result.type === "rowDone" && result.result.ok && result.result.changed !== false) {
        finished.current[next.kind === "remove" ? "removed" : "set"].push(next.name);
      }
      if (live.current && !stopping.current) {
        // A tool the person skipped stays skipped, unless it got connected after all.
        const ok = result.type === "rowDone" && result.result.ok;
        if (!run.skipped || ok) dispatch(result);
        bump((n) => n + 1);
      }
    });
    running.current = run;
  }, [s.step, s.rows, tick, slowMs]);

  // Get the workers' adapters ready while the tools are set up. Quiet: it only shows when there is
  // something to download, and nothing it does can fail the setup.
  const warmed = useRef(false);
  useEffect(() => {
    if (s.step !== "working" || warmed.current) return;
    warmed.current = true;
    const clis = s.rows
      .filter((r) => r.kind === "setup" && r.state !== "skipped")
      .map((r) => r.cli);
    if (clis.length === 0) return;
    void depsRef.current
      .prepareWorkers(clis, {
        start: () => live.current && dispatch({ type: "workersStart" }),
        line: (line) => live.current && dispatch({ type: "workersLine", line }),
      })
      .catch(() => false)
      .then((ready) => {
        if (live.current) dispatch({ type: "workersDone", ready });
      });
  }, [s.step, s.rows]);

  // Back on the list (after "Nothing was set up"): the next run saves and warms up again.
  useEffect(() => {
    if (s.step !== "tools" && s.step !== "lead") return;
    led.current = false;
    warmed.current = false;
    probed.current = false;
  }, [s.step]);

  // Working again after a try again from the finish screen: save the result again.
  useEffect(() => {
    if (s.step === "working") led.current = false;
  }, [s.step]);

  // Which of the connected tools are open right now.
  useEffect(() => {
    if (s.step !== "finish") return;
    const clis = connectedRows(s).map((r) => r.cli);
    if (clis.length === 0) return;
    void depsRef.current
      .running(clis)
      .catch(() => [] as CliKind[])
      .then((r) => {
        if (live.current) dispatch({ type: "running", clis: r });
      });
  }, [s.step, s]);

  const signIn = (): void => {
    const ctl = new AbortController();
    abort.current = ctl;
    dispatch({ type: "signInStart" });
    void depsRef.current
      .signIn({
        signal: ctl.signal,
        onCode: (info) => {
          if (live.current && !ctl.signal.aborted) dispatch({ type: "signInCode", info });
        },
      })
      .catch(() => ({ ok: false as const, reason: "Couldn't sign you in." }))
      .then((r) => {
        if (!live.current || ctl.signal.aborted) return;
        dispatch(r.ok ? { type: "signInDone" } : { type: "signInFailed", reason: r.reason });
      });
  };
  const cancelSignIn = (): void => {
    abort.current?.abort();
    dispatch({ type: "signInCancel" });
  };

  // Back on the first list leaves for home when the onboarding was opened from there.
  const send = (a: Action): void => {
    if (a.type === "rowSkipped") {
      const run = running.current;
      if (run && run.cli === a.cli) {
        run.skipped = true;
        run.ctl.abort();
      }
    }
    if (a.type === "retry" || (a.type === "leadAgain" && a.mode === "retry")) {
      // Look again: what a hanging tool did last time is not an answer.
      depsRef.current.resetProbes();
      probed.current = false;
    }
    if (a.type === "back" && s.step === "tools" && s.start === "tools" && !s.pendingSubmit) {
      onDone("home");
    } else dispatch(a);
  };

  useKeys((input, key) => {
    if (key.escape) {
      if (s.step === "account" && s.signIn === "waiting") cancelSignIn();
      else if (["tools", "remove", "lead", "question", "access"].includes(s.step)) {
        send({ type: "back" });
      }
      return;
    }
    if (s.step === "finish" && input === "q") onDone("quit");
  });

  return (
    <OnboardingView s={s} dispatch={send} signIn={signIn} cancel={cancelSignIn} onDone={onDone} />
  );
}

/** One screen for a state. The preview script draws these without running anything. */
export function OnboardingView({
  s,
  dispatch,
  signIn,
  cancel = () => {},
  onDone = () => {},
}: {
  s: State;
  dispatch(a: Action): void;
  signIn(): void;
  cancel?(): void;
  onDone?(r: "home" | "quit"): void;
}) {
  switch (s.step) {
    case "welcome":
      return <Welcome s={s} dispatch={dispatch} />;
    case "tools":
      return s.pendingSubmit ? <ToolsWait s={s} /> : <ToolsStep s={s} dispatch={dispatch} />;
    case "remove":
      return <RemoveStep s={s} dispatch={dispatch} />;
    case "lead":
      return <LeadStep s={s} dispatch={dispatch} />;
    case "question":
      return <QuestionStep key={s.questions[s.qIndex]?.id} s={s} dispatch={dispatch} />;
    case "access":
      return <AccessStep s={s} dispatch={dispatch} />;
    case "working":
      return <WorkingStep s={s} dispatch={dispatch} />;
    case "account":
      return (
        <AccountStep
          s={s}
          signIn={signIn}
          later={() => dispatch({ type: "later" })}
          cancel={cancel}
        />
      );
    case "finish":
      return <FinishStep s={s} dispatch={dispatch} onDone={onDone} />;
  }
}
