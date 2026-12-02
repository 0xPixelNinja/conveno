// The onboarding screens (tui/DESIGN.md, "Onboarding", steps 1 to 7). One screen per step, built
// from the kit. State lives in `state.ts`; every side effect goes through `OnboardingDeps`.
import type { CliKind } from "@conveno/protocol";
import { Text, useInput } from "ink";
import { useEffect, useReducer, useRef, useState } from "react";
import { ACCESS_TEXT, WORKER_ACCESS } from "../../worker-access.js";
import {
  Buttons,
  Choices,
  Frame,
  type KeyHint,
  Mark,
  Panel,
  Spinner,
  Steps,
  useFrameWidth,
} from "../kit/index.js";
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
  type Row,
  reduce,
  removedTools,
  type State,
  settled,
} from "./state.js";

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

function Welcome({ ready, go }: { ready: boolean; go(): void }) {
  return (
    <Frame keys={[{ k: "enter", label: "start" }]}>
      <Mark animate />
      <Gap />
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
    </Frame>
  );
}

function ToolsStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const w = useWords();
  const tools = s.tools ?? [];
  const keys: KeyHint[] = [
    { k: "space", label: "pick" },
    { k: "enter", label: "next" },
    { k: "esc", label: "back" },
  ];
  return (
    <Frame
      title="Which AI tools do you use?"
      subtitle="Pick any. You can change this later."
      keys={keys}
    >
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
    </Frame>
  );
}

function RemoveStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const [choice, setChoice] = useState("no");
  const names = list(removedTools(s).map((t) => t.name));
  return (
    <Frame
      title={`Remove Conveno from ${names}?`}
      keys={[
        { k: "←→", label: "choose" },
        { k: "enter", label: "ok" },
        { k: "esc", label: "back" },
      ]}
    >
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
    </Frame>
  );
}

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
    <Frame
      title="Who's in charge?"
      subtitle="Who hands out the work? You can change this later."
      keys={[
        { k: "↑↓", label: "move" },
        { k: "enter", label: "choose" },
        { k: "esc", label: "back" },
      ]}
    >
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
    </Frame>
  );
}

function AccessStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const [pick, setPick] = useState<string[]>([s.access]);
  const [focus, setFocus] = useState(WORKER_ACCESS.indexOf(s.access));
  return (
    <Frame
      title="What may background workers do?"
      subtitle="Workers are sessions Conveno starts for you. You can change this later."
      keys={[
        { k: "↑↓", label: "move" },
        { k: "enter", label: "choose" },
        { k: "esc", label: "back" },
      ]}
    >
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
    </Frame>
  );
}

function QuestionStep({ s, dispatch }: { s: State; dispatch(a: Action): void }) {
  const q = s.questions[s.qIndex];
  const [choice, setChoice] = useState(q?.defaultYes ? "yes" : "no");
  if (!q) return null;
  return (
    <Frame
      title={q.title}
      subtitle={`${s.qIndex + 1} of ${s.questions.length}`}
      keys={[
        { k: "←→", label: "choose" },
        { k: "enter", label: "ok" },
        { k: "esc", label: "back" },
      ]}
    >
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
    </Frame>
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

function DetailsPanel({ rows, workers }: { rows: Row[]; workers: string[] }) {
  const { ascii, c } = useTheme();
  const width = useFrameWidth();
  const inner = Math.max(10, width - 4);
  const lines = detailLines(rows, inner, ascii);
  if (workers.length > 0) {
    lines.push("Getting workers ready", ...workers.map((l) => `  ${cut(l, inner - 2, ascii)}`));
  }
  return (
    <Panel title="Details" width={width}>
      <ScrollView
        height={8}
        stickToBottom
        lines={lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static lines
          <Text key={i} wrap="truncate" {...(c.quiet ? { color: c.quiet } : {})}>
            {l}
          </Text>
        ))}
      />
    </Panel>
  );
}

function WorkingStep({ s }: { s: State }) {
  const w = useWords();
  const failed = s.rows.filter((r) => r.state === "failed");
  const done = settled(s);
  const keys: KeyHint[] = [];
  if (failed.length > 0) keys.push({ k: "r", label: "try again" }, { k: "s", label: "skip" });
  if (done) keys.push({ k: "enter", label: "continue" });
  keys.push({ k: "d", label: s.showDetails ? "hide details" : "details" });
  return (
    <Frame title={w("Setting things up…")} keys={keys}>
      <Steps
        rows={s.rows.map((r) => ({
          id: `${r.cli}:${r.kind}`,
          label: r.name,
          state: r.state,
          ...(r.note ? { note: w(r.note) } : {}),
        }))}
      />
      {s.workers ? (
        <Steps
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
      {s.showDetails ? (
        <>
          <Gap />
          <DetailsPanel rows={s.rows} workers={s.workers?.log ?? []} />
        </>
      ) : null}
    </Frame>
  );
}

function AccountStep({ s, signIn, later }: { s: State; signIn(): void; later(): void }) {
  const [choice, setChoice] = useState("later");
  const waiting = s.signIn === "waiting";
  return (
    <Frame
      title="Other computers"
      subtitle="Optional"
      keys={
        waiting
          ? [{ k: "esc", label: "cancel" }]
          : [
              { k: "←→", label: "choose" },
              { k: "enter", label: "ok" },
            ]
      }
    >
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
    </Frame>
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

function FinishStep({ s }: { s: State }) {
  // Only a tool whose settings this setup changed has anything to reload.
  const open = connectedRows(s).filter(
    (r) => r.changed !== false && s.runningTools.includes(r.cli),
  );
  const any = connectedRows(s).length > 0;
  const approvals = firstRunApprovals(s);
  return (
    <Frame
      keys={[
        { k: "enter", label: "open conveno" },
        { k: "q", label: "quit" },
      ]}
    >
      <Mark animate />
      <Gap />
      <Text bold>{any ? "You're all set." : "Setup finished."}</Text>
      <Body>{tryLine(s)}</Body>
      {s.signedInNow ? <Body>You're signed in, so your other computers can join.</Body> : null}
      {open.length > 0 ? <Gap /> : null}
      {open.map((r) => (
        <Line key={r.cli} tone="warn">
          {`${r.name} is open. Restart it to pick up Conveno.`}
        </Line>
      ))}
      {approvals.length > 0 ? (
        <>
          <Gap />
          <Text bold>The first time you open them:</Text>
          {approvals.map((a) => (
            <Body key={a}>{a}</Body>
          ))}
        </>
      ) : null}
      <Gap />
      <Quiet>Run conveno any time to see your team.</Quiet>
    </Frame>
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

  useInput((input, key) => {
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
      return <Welcome ready={s.tools !== null} go={() => dispatch({ type: "begin" })} />;
    case "tools":
      return s.tools ? (
        <ToolsStep s={s} dispatch={dispatch} />
      ) : (
        <Frame keys={[]}>
          <Spinner label="Looking for your AI tools" />
        </Frame>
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
