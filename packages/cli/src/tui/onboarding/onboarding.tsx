// The onboarding screens (tui/DESIGN.md, "Onboarding", steps 1 to 7), drawn like the home screen:
// a header bar, the step in a titled box (the progress list on its left when wide), and a key bar.
// State lives in `state.ts`; every side effect goes through `OnboardingDeps`.
import type { CliKind } from "@conveno/protocol";
import { Box, Text } from "ink";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { ACCESS_TEXT, WORKER_ACCESS } from "../../worker-access.js";
import {
  atLeast,
  Buttons,
  boxInner,
  budgetRows,
  Choices,
  cellWidth,
  HeaderBar,
  KeyBar,
  type KeyHint,
  Mark,
  Spinner,
  type StepRow,
  Steps,
  TitledBox,
  TOO_NARROW,
  useKeys,
  useViewport,
} from "../kit/index.js";
import { strong, tint, useKit } from "../kit/util.js";
import { WidthContext } from "../kit/width.js";
import { cut, plain, ScrollView, useTheme } from "../ui.js";
import { FIRST_RUN_APPROVALS, SAMPLE_TASK, SHORT_NAMES, toolName, WELCOME_LINES } from "./copy.js";
import type { OnboardingDeps, ToolInfo } from "./deps.js";
import type { OnboardingProps } from "./props.js";
import {
  type Action,
  activeTools,
  connectedRows,
  hasFailed,
  initialState,
  lastLead,
  progress,
  type Row,
  reduce,
  removedTools,
  STAGE_LABELS,
  type State,
  settled,
} from "./state.js";

/* ---------- keys ---------- */

// Every key in the key bar types its key when clicked, so a click and a key press do the same.
const ENTER = "\r";
const ESC = "\u001b";
const QUIT: KeyHint = { k: "ctrl+c", label: "quit", priority: -1, send: "\u0003" };
const hint = (k: string, label: string, send?: string, priority = 0): KeyHint => ({
  k,
  label,
  priority,
  ...(send !== undefined ? { send } : {}),
});

/* ---------- the page ---------- */

/** Width of the progress list on the left (wide windows). */
const STEPS_W = 24;
/** Rows of the large mark: the block c and the word (Unicode), or two lines (ASCII). */
const markHeight = (ascii: boolean): number => (ascii ? 2 : 6);

/** The room the step gets, and how to draw its box there. */
interface Area {
  width: number;
  height: number;
  boxed: boolean;
  /** `Step 2 of 5` on the step's box when there is no progress list. */
  label?: string;
}

const AreaContext = createContext<Area>({ width: 60, height: 20, boxed: true });
const useArea = (): Area => useContext(AreaContext);

/** The progress list: done stages ticked, the current one pointed at, the rest waiting. */
function StageList({ s, width, height }: { s: State; width: number; height: number }) {
  const k = useKit();
  const { stages, index } = progress(s);
  const glyph = k.ascii ? { done: "+", now: ">", next: "." } : { done: "✓", now: "›", next: "·" };
  const inner = boxInner(width, height).width;
  return (
    <TitledBox width={width} height={height} title="Setup">
      {stages.map((st, i) => {
        const done = i < index;
        const now = i === index;
        const mark = done ? glyph.done : now ? glyph.now : glyph.next;
        return (
          <Text key={st} wrap="truncate">
            <Text {...(done ? tint(k.c.ok) : now ? tint(k.c.entry) : k.quiet)}>{`${mark} `}</Text>
            <Text {...(now ? { ...tint(k.c.entry), ...strong(k) } : done ? k.ink : k.quiet)}>
              {cut(STAGE_LABELS[st], inner - 2, k.ascii)}
            </Text>
          </Text>
        );
      })}
    </TitledBox>
  );
}

/**
 * One full-screen page: the header bar, the step (and the progress list when wide), the key bar.
 * The step draws itself in the `Area` it is given, with `StepBox` or several `TitledBox`es.
 */
function Page({ s, keys, children }: { s: State; keys: KeyHint[]; children: ReactNode }) {
  const k = useKit();
  const { columns, rows, breakpoint } = useViewport();
  if (breakpoint === "tiny") {
    return (
      <Box width={columns}>
        <Text wrap="truncate" {...k.ink}>
          {cut(TOO_NARROW, columns, k.ascii)}
        </Text>
      </Box>
    );
  }
  const { stages, index } = progress(s);
  const [, bodyH = 0] = budgetRows(rows, [{ fixed: 1 }, { min: 3, grow: 1 }, { fixed: 1 }]);
  const wide = atLeast(breakpoint, "wide");
  const mainW = wide ? columns - STEPS_W - 1 : columns;
  const count = `${index + 1} of ${stages.length}`;
  const area: Area = {
    width: mainW,
    height: bodyH,
    boxed: breakpoint !== "narrow",
    ...(wide ? {} : { label: `Step ${count}` }),
  };
  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <HeaderBar width={columns} middle="setup" counts={[count]} />
      <Box width={columns} height={bodyH} overflow="hidden">
        {wide ? (
          <Box marginRight={1}>
            <StageList s={s} width={STEPS_W} height={bodyH} />
          </Box>
        ) : null}
        <Box flexDirection="column" width={mainW} height={bodyH} overflow="hidden">
          <AreaContext.Provider value={area}>{children}</AreaContext.Provider>
        </Box>
      </Box>
      <KeyBar width={columns} keys={[...keys, QUIT]} />
    </Box>
  );
}

/** The step's box, titled with its question, focused. Fills the area unless `height` says less. */
function StepBox({
  title,
  height,
  first = true,
  grow,
  children,
}: {
  title: string;
  height?: number;
  /** The first box of the step carries the `Step 2 of 5` label. */
  first?: boolean;
  grow?: boolean;
  children?: ReactNode;
}) {
  const a = useArea();
  const k = useKit();
  const h = grow ? undefined : (height ?? a.height);
  const inner = boxInner(a.width, h, a.boxed).width;
  return (
    <TitledBox
      width={a.width}
      {...(h !== undefined ? { height: h } : {})}
      {...(grow ? { grow: true } : {})}
      title={plain(title, k.ascii)}
      {...(first && a.label ? { label: a.label } : {})}
      focused={first}
      boxed={a.boxed}
    >
      <WidthContext.Provider value={inner}>{children}</WidthContext.Provider>
    </TitledBox>
  );
}

/** Widest a list of rows gets, so a note stays near its name in a very wide window. */
const ROWS_MAX = 80;

/** Rows `text` takes when wrapped at `width`. */
const rowsOf = (text: string, width: number): number =>
  Math.max(1, Math.ceil(cellWidth(text) / Math.max(1, width)));

/* ---------- small pieces ---------- */

function useWords(): (s: string) => string {
  const { ascii } = useTheme();
  return (s) => plain(s, ascii);
}

/** A paragraph: wrapped, ink colour. */
function Body({ children }: { children: string }) {
  const { c } = useTheme();
  const w = useWords();
  return <Text {...(c.ink ? { color: c.ink } : {})}>{w(children)}</Text>;
}

function Quiet({ children }: { children: string }) {
  const { c } = useTheme();
  const w = useWords();
  return <Text {...(c.quiet ? { color: c.quiet } : {})}>{w(children)}</Text>;
}

function Line({ tone, children }: { tone: "warn" | "error" | "ok"; children: string }) {
  const { c } = useTheme();
  const w = useWords();
  const colour = c[tone];
  return <Text {...(colour ? { color: colour } : {})}>{w(children)}</Text>;
}

const list = (names: string[]): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

function toolHint(t: ToolInfo): string {
  const parts: string[] = [];
  if (!t.installed && t.connected) parts.push("already connected · not on this computer");
  else if (!t.installed)
    parts.push(t.installable ? "not installed · I can install it" : "not installed");
  else if (t.connected) parts.push("already connected");
  else parts.push("on this computer");
  if (t.installed && t.update) parts.push("needs an update");
  return parts.join(" · ");
}

const Gap = () => <Text> </Text>;

/* ---------- steps ---------- */

/** The large animated mark, when the page has the rows for it. */
function BigMark({ need }: { need?: number }) {
  const a = useArea();
  const k = useKit();
  // Welcome: the box, the mark and a gap, two lines, a gap and the button.
  if (a.height < (need ?? markHeight(k.ascii) + 8)) return null;
  return (
    <>
      <Mark animate />
      <Gap />
    </>
  );
}

function Welcome({ s, go }: { s: State; go(): void }) {
  const ready = s.tools !== null;
  return (
    <Page s={s} keys={ready ? [hint("enter", "start", ENTER, 1)] : []}>
      <StepBox title="Welcome">
        <BigMark />
        {WELCOME_LINES.map((l) => (
          <Body key={l}>{l}</Body>
        ))}
        <Gap />
        {ready ? (
          <Buttons
            items={[{ id: "go", label: "Let's set it up" }]}
            value="go"
            onChange={() => {}}
            onSubmit={go}
          />
        ) : (
          <Spinner label="Looking for your AI tools" />
        )}
      </StepBox>
    </Page>
  );
}

function ToolsStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const w = useWords();
  const tools = s.tools ?? [];
  return (
    <Page
      s={s}
      keys={[
        hint("space", "pick", " ", 2),
        hint("enter", "next", ENTER, 2),
        hint("esc", "back", ESC),
      ]}
    >
      <StepBox title="Which AI tools do you use?">
        <Quiet>Pick any. You can change this later.</Quiet>
        <Gap />
        <Choices
          multi
          items={tools.map((t) => ({ id: t.cli, label: t.name, hint: w(toolHint(t)) }))}
          value={s.picked}
          onChange={(ids) => dispatch({ type: "pick", ids: ids as CliKind[] })}
          onSubmit={() => dispatch({ type: "submitTools" })}
        />
        {s.notice ? (
          <>
            <Gap />
            <Line tone="warn">{s.notice}</Line>
          </>
        ) : null}
      </StepBox>
    </Page>
  );
}

/** Keys of a yes/no step drawn with `Buttons`. */
const BUTTON_KEYS: KeyHint[] = [
  hint("←→", "choose"),
  hint("enter", "ok", ENTER, 2),
  hint("esc", "back", ESC),
];

function RemoveStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const [choice, setChoice] = useState("no");
  const names = list(removedTools(s).map((t) => t.name));
  return (
    <Page s={s} keys={BUTTON_KEYS}>
      <StepBox title={`Remove Conveno from ${names}?`}>
        <Body>{`Conveno will disconnect ${names}. ${removedTools(s).length > 1 ? "They keep" : "It keeps"} working as before.`}</Body>
        <Gap />
        <Buttons
          items={[
            { id: "no", label: "No, keep it" },
            { id: "yes", label: "Yes, remove it" },
          ]}
          value={choice}
          onChange={setChoice}
          onSubmit={(id) => dispatch({ type: "confirmRemove", yes: id === "yes" })}
        />
      </StepBox>
    </Page>
  );
}

/** Keys of a single-choice list. */
const LIST_KEYS: KeyHint[] = [
  hint("↑↓", "move"),
  hint("enter", "choose", ENTER, 2),
  hint("esc", "back", ESC),
];

function LeadStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const tools = activeTools(s);
  const [pick, setPick] = useState<string[]>(s.lead ? [s.lead] : []);
  const [focus, setFocus] = useState(
    Math.max(
      0,
      tools.findIndex((t) => t.cli === s.lead),
    ),
  );
  return (
    <Page s={s} keys={LIST_KEYS}>
      <StepBox title="Who's in charge?">
        <Quiet>Who hands out the work? You can change this later.</Quiet>
        <Gap />
        <Choices
          items={tools.map((t) => ({ id: t.cli, label: t.name }))}
          value={pick}
          onChange={setPick}
          onSubmit={(ids) => {
            const cli = (ids[0] ?? s.lead) as CliKind | undefined;
            if (cli) dispatch({ type: "chooseLead", cli });
          }}
          focusIndex={focus}
          onFocusChange={setFocus}
        />
      </StepBox>
    </Page>
  );
}

function AccessStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const [pick, setPick] = useState<string[]>([s.access]);
  const [focus, setFocus] = useState(WORKER_ACCESS.indexOf(s.access));
  return (
    <Page s={s} keys={LIST_KEYS}>
      <StepBox title="What may background workers do?">
        <Quiet>Workers are sessions Conveno starts for you. You can change this later.</Quiet>
        <Gap />
        <Choices
          items={WORKER_ACCESS.map((id) => ({
            id,
            label: ACCESS_TEXT[id].label,
            hint: ACCESS_TEXT[id].hint,
          }))}
          value={pick}
          onChange={setPick}
          onSubmit={(ids) => {
            const id = WORKER_ACCESS.find((a) => a === (ids[0] ?? s.access)) ?? s.access;
            dispatch({ type: "chooseAccess", access: id });
          }}
          focusIndex={focus}
          onFocusChange={setFocus}
        />
      </StepBox>
    </Page>
  );
}

function QuestionStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const q = s.questions[s.qIndex];
  const [choice, setChoice] = useState(q?.defaultYes ? "yes" : "no");
  if (!q) return null;
  return (
    <Page s={s} keys={BUTTON_KEYS}>
      <StepBox title={q.title}>
        <Quiet>{`Question ${s.qIndex + 1} of ${s.questions.length}`}</Quiet>
        <Gap />
        <Body>{q.text}</Body>
        <Gap />
        <Buttons
          key={q.id}
          items={[
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ]}
          value={choice}
          onChange={setChoice}
          onSubmit={(id) => {
            dispatch({ type: "answer", yes: id === "yes" });
          }}
        />
      </StepBox>
    </Page>
  );
}

/** The details panel's lines: every row's commands, files, backups and output, one per row. */
function detailLines(rows: Row[], width: number, ascii: boolean): string[] {
  const out: string[] = [];
  for (const r of rows) {
    out.push(`${r.name}`);
    if (r.log.length === 0) out.push("  nothing to show yet");
    for (const l of r.log) out.push(`  ${cut(l, width - 2, ascii)}`);
  }
  return out;
}

function DetailsBox({ rows, workers }: { rows: Row[]; workers: string[] }) {
  const { ascii, c } = useTheme();
  const a = useArea();
  const room = boxInner(a.width, a.height, a.boxed);
  const lines = detailLines(rows, room.width, ascii);
  if (workers.length > 0) {
    lines.push(
      "Getting workers ready",
      ...workers.map((l) => `  ${cut(l, room.width - 2, ascii)}`),
    );
  }
  return (
    <StepBox title="Details" first={false} height={a.height}>
      <ScrollView
        height={room.height}
        stickToBottom
        lines={lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static lines
          <Text key={i} wrap="truncate" {...(c.quiet ? { color: c.quiet } : {})}>
            {l}
          </Text>
        ))}
      />
    </StepBox>
  );
}

function stepRows(s: State, w: (x: string) => string): StepRow[] {
  return s.rows.map((r) => ({
    id: `${r.cli}:${r.kind}`,
    label: r.name,
    state: r.state,
    ...(r.note ? { note: w(r.note) } : {}),
  }));
}

function WorkingStep({ s }: { s: State }) {
  const keys: KeyHint[] = [];
  if (hasFailed(s)) keys.push(hint("r", "try again", "r", 2), hint("s", "skip", "s", 2));
  if (settled(s)) keys.push(hint("enter", "continue", ENTER, 3));
  keys.push(hint("d", s.showDetails ? "hide details" : "details", "d", 1));
  return (
    <Page s={s} keys={keys}>
      <WorkingBody s={s} />
    </Page>
  );
}

function WorkingBody({ s }: { s: State }) {
  const w = useWords();
  const a = useArea();
  const failed = s.rows.filter((r) => r.state === "failed");
  const inner = boxInner(a.width, a.height, a.boxed).width;
  const listW = Math.min(inner, ROWS_MAX);
  // The rows box takes what it needs; the details box gets the rest.
  const need =
    (a.boxed ? 2 : 1) +
    s.rows.length +
    (s.workers ? 1 : 0) +
    (failed.length > 0
      ? 1 + failed.reduce((n, r) => n + rowsOf(w(r.reason ?? "Something went wrong."), inner), 0)
      : 0);
  const rowsH = s.showDetails ? Math.min(a.height, need) : a.height;
  const detailsH = a.height - rowsH - (a.boxed ? 0 : 1);
  return (
    <>
      <StepBox title={w("Setting things up…")} height={rowsH}>
        <Steps rows={stepRows(s, w)} width={listW} />
        {s.workers ? (
          <Steps
            width={listW}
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
        {failed.length > 0 ? (
          <>
            <Gap />
            {failed.map((r) => (
              <Line key={r.cli} tone="error">
                {r.reason ?? "Something went wrong."}
              </Line>
            ))}
          </>
        ) : null}
      </StepBox>
      {s.showDetails && detailsH >= 3 ? (
        <>
          {a.boxed ? null : <Gap />}
          <AreaContext.Provider value={{ ...a, height: detailsH }}>
            <DetailsBox rows={s.rows} workers={s.workers?.log ?? []} />
          </AreaContext.Provider>
        </>
      ) : null}
    </>
  );
}

function AccountStep({ s, signIn, later }: { s: State; signIn(): void; later(): void }) {
  const [choice, setChoice] = useState("later");
  const waiting = s.signIn === "waiting";
  return (
    <Page s={s} keys={waiting ? [hint("esc", "cancel", ESC, 2)] : BUTTON_KEYS.slice(0, 2)}>
      <StepBox title="Other computers">
        <Quiet>Optional</Quiet>
        <Gap />
        <Body>Have another computer? Sign in and its tools join your team.</Body>
        <Gap />
        {waiting ? (
          <>
            <Spinner label="Approve in your browser" />
            {s.signInCode ? <Quiet>{`Check the code matches: ${s.signInCode.code}`}</Quiet> : null}
          </>
        ) : (
          <Buttons
            items={[
              { id: "later", label: "Maybe later" },
              { id: "in", label: "Sign in" },
            ]}
            value={choice}
            onChange={setChoice}
            onSubmit={(id) => {
              setChoice("later");
              if (id === "in") signIn();
              else later();
            }}
          />
        )}
        {s.notice && !waiting ? (
          <>
            <Gap />
            <Line tone="warn">{s.notice}</Line>
          </>
        ) : null}
      </StepBox>
    </Page>
  );
}

/** The "try this" line, from the lead and another connected tool. */
export function tryLine(s: State): string {
  const rows = connectedRows(s);
  const lead = lastLead(s);
  if (!lead) return "Nothing was connected. Run conveno setup to try again.";
  const name = toolName(lead);
  const other = rows.find((r) => r.cli !== lead);
  if (other) {
    return `Open ${name} as usual and try: "ask ${SHORT_NAMES[other.cli]} to ${SAMPLE_TASK}"`;
  }
  return s.signedIn
    ? `Open ${name} as usual. It can now reach your other computers.`
    : `Open ${name} as usual. Add more tools any time with conveno setup.`;
}

/**
 * The one-time approvals the connected tools will ask for.
 */
export function firstRunApprovals(s: State): string[] {
  return connectedRows(s).flatMap((r) => {
    const note = FIRST_RUN_APPROVALS[r.cli];
    if (!note || r.approved === true) return [];
    return [note];
  });
}

/** The summary: one box per group (the outcome, the tools, what to restart, first-run approvals). */
function FinishStep({ s }: { s: State }) {
  return (
    <Page s={s} keys={[hint("enter", "open conveno", ENTER, 2), hint("q", "quit", "q", 1)]}>
      <FinishBody s={s} />
    </Page>
  );
}

function FinishBody({ s }: { s: State }) {
  const w = useWords();
  const a = useArea();
  const k = useKit();
  // Only a tool whose settings this setup changed has anything to reload.
  const open = connectedRows(s).filter(
    (r) => r.changed !== false && s.runningTools.includes(r.cli),
  );
  const any = connectedRows(s).length > 0;
  const approvals = firstRunApprovals(s);
  const inner = boxInner(a.width, a.height, a.boxed).width;
  // Each box is as tall as its lines; the last one takes what is left.
  const frame = a.boxed ? 2 : 1;
  const lines = (texts: string[]): number => texts.reduce((n, t) => n + rowsOf(w(t), inner), 0);
  const signedLine = "You're signed in, so your other computers can join.";
  const restart = open.map((r) => `${r.name} is open. Restart it to pick up Conveno.`);
  // Most important first; the tool list is last and takes what is left.
  const groups: { title: string; need: number; body: ReactNode }[] = [];
  if (restart.length > 0) {
    groups.push({
      title: "Restart these",
      need: frame + lines(restart),
      body: restart.map((t) => (
        <Line key={t} tone="warn">
          {t}
        </Line>
      )),
    });
  }
  if (approvals.length > 0) {
    groups.push({
      title: "The first time you open them",
      need: frame + lines(approvals),
      body: approvals.map((t) => <Body key={t}>{t}</Body>),
    });
  }
  if (s.rows.length > 0) {
    groups.push({
      title: "Your tools",
      need: frame + s.rows.length,
      body: <Steps rows={stepRows(s, w)} width={Math.min(inner, ROWS_MAX)} />,
    });
  }
  const tail = groups.reduce((n, g) => n + g.need, 0);
  // The outcome box: the try line, the signed-in line, a gap, the last line; the mark on top when
  // there is room for it.
  const base = frame + lines([tryLine(s), ...(s.signedInNow ? [signedLine] : [])]) + 2;
  const markRows = markHeight(k.ascii) + 1;
  const mark = a.height - tail - base >= markRows;
  const head = groups.length === 0 ? a.height : Math.min(a.height, base + (mark ? markRows : 0));
  let left = a.height - head;
  const heights = groups.map((g, i) => {
    const h = i === groups.length - 1 ? left : Math.min(g.need, left);
    left -= h;
    return h;
  });
  return (
    <>
      <StepBox title={any ? "You're all set." : "Setup finished."} height={head}>
        {mark ? <BigMark need={0} /> : null}
        <Body>{tryLine(s)}</Body>
        {s.signedInNow ? <Body>{signedLine}</Body> : null}
        <Gap />
        <Quiet>Run conveno any time to see your team.</Quiet>
      </StepBox>
      {groups.map((g, i) =>
        (heights[i] ?? 0) > frame ? (
          <StepBox key={g.title} title={g.title} first={false} height={heights[i]}>
            {g.body}
          </StepBox>
        ) : null,
      )}
    </>
  );
}

/* ---------- the app ---------- */

export function Onboarding({ deps, start, onDone }: OnboardingProps) {
  const [s, dispatch] = useReducer(reduce, start, initialState);
  const live = useRef(true);
  const depsRef = useRef<OnboardingDeps>(deps);
  depsRef.current = deps;
  const abort = useRef<AbortController | null>(null);
  const led = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      abort.current?.abort();
    };
  }, []);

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

  // Work through the rows, one at a time: install, update, then connect.
  useEffect(() => {
    if (s.step !== "working") return;
    if (s.rows.some((r) => r.state === "working")) return;
    const next = s.rows.find((r) => r.state === "waiting");
    if (!next) return;
    const d = depsRef.current;
    const cli = next.cli;
    const io = { line: (line: string) => live.current && dispatch({ type: "rowLine", cli, line }) };
    dispatch({ type: "rowStart", cli });
    void (async () => {
      const finish = (result: Action) => {
        if (live.current) dispatch(result);
      };
      try {
        if (next.kind === "remove") {
          finish({ type: "rowDone", cli, result: await d.disconnect(cli, io) });
          return;
        }
        if (next.install) {
          const r = await d.install(cli, io);
          if (!r.ok) return finish({ type: "rowDone", cli, result: r });
          finish({ type: "rowInstalled", cli });
        }
        if (next.update) {
          const r = await d.update(cli, io);
          if (!r.ok) return finish({ type: "rowDone", cli, result: r });
          finish({ type: "rowUpdated", cli });
        }
        finish({ type: "rowDone", cli, result: await d.connect(cli, next.accept, io) });
      } catch (e) {
        finish({
          type: "rowDone",
          cli,
          result: {
            ok: false,
            reason: `Couldn't set up ${next.name}. Press r to try again, or s to skip it.`,
            details: [e instanceof Error ? e.message : String(e)],
          },
        });
      }
    })();
  }, [s.step, s.rows]);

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

  useKeys((input, key) => {
    if (key.escape) {
      if (s.step === "account" && s.signIn === "waiting") cancelSignIn();
      else if (s.step === "tools" && s.start === "tools") onDone("home");
      else if (["tools", "remove", "lead", "question", "access"].includes(s.step))
        dispatch({ type: "back" });
      return;
    }
    if (s.step === "working") {
      if (input === "d") dispatch({ type: "toggleDetails" });
      else if (input === "r" && hasFailed(s)) dispatch({ type: "retry" });
      else if (input === "s" && hasFailed(s)) dispatch({ type: "skip" });
      else if (key.return && settled(s)) dispatch({ type: "continue" });
    } else if (s.step === "finish") {
      if (key.return) onDone("home");
      else if (input === "q") onDone("quit");
    }
  });

  return <OnboardingView s={s} dispatch={dispatch} signIn={signIn} />;
}

/** One screen for a state. The preview script draws these without running anything. */
export function OnboardingView({
  s,
  dispatch,
  signIn,
}: {
  s: State;
  dispatch(a: Action): void;
  signIn(): void;
}) {
  switch (s.step) {
    case "welcome":
      return <Welcome s={s} go={() => dispatch({ type: "begin" })} />;
    case "tools":
      return s.tools ? (
        <ToolsStep s={s} dispatch={dispatch} />
      ) : (
        <Page s={s} keys={[]}>
          <StepBox title="Your tools">
            <Spinner label="Looking for your AI tools" />
          </StepBox>
        </Page>
      );
    case "remove":
      return <RemoveStep s={s} dispatch={dispatch} />;
    case "lead":
      return <LeadStep s={s} dispatch={dispatch} />;
    case "question":
      return <QuestionStep s={s} dispatch={dispatch} />;
    case "access":
      return <AccessStep s={s} dispatch={dispatch} />;
    case "working":
      return <WorkingStep s={s} />;
    case "account":
      return <AccountStep s={s} signIn={signIn} later={() => dispatch({ type: "later" })} />;
    case "finish":
      return <FinishStep s={s} />;
  }
}
