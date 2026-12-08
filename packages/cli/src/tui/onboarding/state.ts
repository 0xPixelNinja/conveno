// The onboarding's state and its reducer. Pure: the screens dispatch, the runner in the component
// does the work through OnboardingDeps and dispatches what happened.
import type { CliKind } from "@conveno/protocol";
import type { WorkerAccess } from "../../helper-access.js";
import { installQuestion, MISSING_TEXT, updateQuestion } from "./copy.js";
import type { StepResult, ToolInfo } from "./deps.js";

type Step =
  | "welcome"
  | "tools"
  | "remove"
  | "lead"
  | "question"
  | "access"
  | "working"
  | "account"
  | "finish";

type RowState = "waiting" | "working" | "done" | "failed" | "skipped";

interface Question {
  id: string;
  cli: CliKind;
  /** `missing`: picked, not installed, and Conveno cannot install it. */
  kind: "install" | "update" | "option" | "missing";
  optionId?: string;
  title: string;
  text: string;
  defaultYes: boolean;
}

export interface Row {
  cli: CliKind;
  name: string;
  /** `setup`: connect it (after an install or update). `remove`: take Conveno out. */
  kind: "setup" | "remove";
  state: RowState;
  note?: string;
  /** Still to do before connecting. */
  install: boolean;
  update: boolean;
  accept: string[];
  installedNow: boolean;
  /** Everything the details view shows. */
  log: string[];
  /** Why it failed, in full. */
  reason?: string;
  /** Setup approved Conveno inside the tool, so the tool will not ask on first run. */
  approved?: boolean;
  /** Setup changed this tool's settings (false: it was already connected). Unset: assume it did. */
  changed?: boolean;
  /** The step has taken a while: the row says it is still checking and can be skipped. */
  slow?: boolean;
}

export interface State {
  step: Step;
  start: "welcome" | "tools";
  tools: ToolInfo[] | null;
  signedIn: boolean;
  picked: CliKind[];
  lead?: CliKind;
  /** What background helpers may do. Saved when the work is done. */
  access: WorkerAccess;
  /** Tools left out because the person said no to installing them. */
  dropped: CliKind[];
  questions: Question[];
  qIndex: number;
  answers: Record<string, boolean>;
  rows: Row[];
  showDetails: boolean;
  signIn: "idle" | "waiting";
  signInCode?: { url: string; page?: string; code: string };
  /** The person pressed Next before the tools were found: go on as soon as they are. */
  pendingSubmit: boolean;
  /** The person has ticked or unticked something, so a late `loaded` leaves their picks alone. */
  touched: boolean;
  /** One quiet line for the current screen. */
  notice?: string;
  signedInNow: boolean;
  runningTools: CliKind[];
  /** The "Getting helpers ready" row. Absent when there is nothing to download. */
  workers?: { state: "working" | "done" | "skipped"; log: string[] };
  /** The person pressed ctrl+c during setup: the card says it is stopping. */
  stopping: boolean;
}

export type Action =
  | {
      type: "loaded";
      tools: ToolInfo[];
      signedIn: boolean;
      chosen: CliKind[];
      access?: WorkerAccess;
    }
  | { type: "chooseAccess"; access: WorkerAccess }
  | { type: "begin" }
  | { type: "pick"; ids: CliKind[] }
  | { type: "submitTools" }
  | { type: "backToTools" }
  | { type: "confirmRemove"; yes: boolean }
  | { type: "chooseLead"; cli: CliKind }
  | { type: "answer"; yes: boolean }
  | { type: "back" }
  | { type: "rowStart"; cli: CliKind }
  | { type: "rowLine"; cli: CliKind; line: string }
  | { type: "rowInstalled"; cli: CliKind }
  | { type: "rowUpdated"; cli: CliKind }
  | { type: "rowDone"; cli: CliKind; result: StepResult }
  | { type: "retry" }
  | { type: "skip" }
  | { type: "rowSlow"; cli: CliKind }
  | { type: "rowSkipped"; cli: CliKind }
  | { type: "stopping" }
  | { type: "leadAgain"; mode: "retry" | "another" }
  | { type: "toggleDetails" }
  | { type: "continue" }
  | { type: "signInStart" }
  | { type: "signInCode"; info: { url: string; page?: string; code: string } }
  | { type: "signInFailed"; reason: string }
  | { type: "signInDone" }
  | { type: "signInCancel" }
  | { type: "later" }
  | { type: "running"; clis: CliKind[] }
  | { type: "workersStart" }
  | { type: "workersLine"; line: string }
  | { type: "workersDone"; ready: boolean };

export const initialState = (start: "welcome" | "tools"): State => ({
  step: start,
  start,
  tools: null,
  signedIn: false,
  picked: [],
  access: "full",
  dropped: [],
  questions: [],
  qIndex: 0,
  answers: {},
  rows: [],
  pendingSubmit: false,
  touched: false,
  showDetails: false,
  signIn: "idle",
  signedInNow: false,
  runningTools: [],
  stopping: false,
});

/* ---------- derived ---------- */

const toolOf = (s: State, cli: CliKind): ToolInfo | undefined =>
  s.tools?.find((t) => t.cli === cli);

/** Can Conveno do anything for this tool: it is here, or it can be installed. */
const usable = (t: ToolInfo | undefined): boolean => Boolean(t && (t.installed || t.installable));

/** The picked tools that are going to be set up, in list order. */
export function activeTools(s: State): ToolInfo[] {
  return (s.tools ?? []).filter(
    (t) => s.picked.includes(t.cli) && usable(t) && !s.dropped.includes(t.cli),
  );
}

/** Picked tools that are not here and that Conveno cannot install. */
function missingTools(s: State): ToolInfo[] {
  return (s.tools ?? []).filter(
    (t) => s.picked.includes(t.cli) && !usable(t) && !s.dropped.includes(t.cli),
  );
}

/** Connected tools the person unticked. */
export function removedTools(s: State): ToolInfo[] {
  return (s.tools ?? []).filter((t) => t.connected && !s.picked.includes(t.cli));
}

/** The tools that ended up connected. */
export function connectedRows(s: State): Row[] {
  return s.rows.filter((r) => r.kind === "setup" && r.state === "done");
}

/** Something was connected or removed. */
export const didSomething = (s: State): boolean => s.rows.some((r) => r.state === "done");

export const settled = (s: State): boolean =>
  s.rows.every((r) => r.state === "done" || r.state === "skipped");

export const hasFailed = (s: State): boolean => s.rows.some((r) => r.state === "failed");

function buildQuestions(s: State): Question[] {
  const tools = activeTools(s);
  const out: Question[] = [];
  for (const t of missingTools(s)) {
    out.push({
      id: `missing:${t.cli}`,
      cli: t.cli,
      kind: "missing",
      title: `${t.name} isn't installed`,
      text: t.installHint ?? MISSING_TEXT,
      defaultYes: true,
    });
  }
  for (const t of tools) {
    if (!t.installed) {
      out.push({
        id: `install:${t.cli}`,
        cli: t.cli,
        kind: "install",
        title: `Install ${t.name}?`,
        text: installQuestion(t.name),
        defaultYes: true,
      });
    }
  }
  for (const t of tools) {
    if (t.installed && t.update) {
      out.push({
        id: `update:${t.cli}`,
        cli: t.cli,
        kind: "update",
        title: `Update ${t.name}?`,
        text: updateQuestion(t.name, t.update.major),
        defaultYes: !t.update.major,
      });
    }
  }
  for (const t of tools) {
    for (const o of t.options) {
      out.push({
        id: `option:${t.cli}:${o.id}`,
        cli: t.cli,
        kind: "option",
        optionId: o.id,
        title: `One more thing about ${t.name}`,
        text: o.question,
        defaultYes: o.defaultYes === true,
      });
    }
  }
  return out;
}

function buildRows(s: State): Row[] {
  const rows: Row[] = [];
  const blank = {
    accept: [] as string[],
    installedNow: false,
    log: [] as string[],
  };
  for (const cli of s.picked) {
    const t = toolOf(s, cli);
    if (!t || s.dropped.includes(cli)) continue;
    // A tool Conveno cannot install was asked about and dropped before it gets here.
    if (!usable(t)) continue;
    rows.push({
      cli,
      name: t.name,
      kind: "setup",
      state: "waiting",
      install: !t.installed,
      update: Boolean(t.installed && t.update && s.answers[`update:${cli}`]),
      ...blank,
      accept: t.options.filter((o) => s.answers[`option:${cli}:${o.id}`]).map((o) => o.id),
    });
  }
  for (const t of removedTools(s)) {
    rows.push({
      cli: t.cli,
      name: t.name,
      kind: "remove",
      state: "waiting",
      install: false,
      update: false,
      ...blank,
    });
  }
  return rows;
}

/** Leave the questions: ask what helpers may do, or send the person back when nothing is left. */
function startWorking(s: State): State {
  if (buildRows(s).length === 0) {
    return { ...s, step: "tools", notice: "Pick a tool to go on." };
  }
  const { notice: _n, ...rest } = s;
  return { ...rest, step: "access" };
}

/** Set up the rows. */
function runRows(s: State): State {
  const active = activeTools(s);
  // A lead exists only when the person was asked. If their pick was dropped, the first one left leads.
  const lead = s.lead && active.some((t) => t.cli === s.lead) ? s.lead : s.lead && active[0]?.cli;
  const next = { ...s, ...(lead ? { lead } : {}) };
  const rows = buildRows(next);
  if (rows.length === 0) {
    return { ...s, step: "tools", notice: "Pick a tool to go on." };
  }
  const { notice: _n, ...rest } = next;
  return { ...rest, step: "working", rows, showDetails: false };
}

function toQuestions(s: State): State {
  const questions = buildQuestions(s);
  const { notice: _n, ...rest } = s;
  if (questions.length === 0) return startWorking({ ...rest, questions, qIndex: 0 });
  return { ...rest, step: "question", questions, qIndex: 0 };
}

function afterTools(s: State): State {
  const active = activeTools(s);
  if (active.length >= 2) {
    const lead =
      s.lead && active.some((t) => t.cli === s.lead)
        ? s.lead
        : (active.find((t) => t.cli === "claude") ?? active[0])?.cli;
    const { notice: _n, ...rest } = s;
    return { ...rest, step: "lead", ...(lead ? { lead } : {}) };
  }
  const { lead: _l, ...rest } = s;
  return toQuestions(rest);
}

const patchRow = (s: State, cli: CliKind, f: (r: Row) => Row): State => ({
  ...s,
  rows: s.rows.map((r) => (r.cli === cli ? f(r) : r)),
});

const LOG_MAX = 200;
const pushLog = (r: Row, lines: string[]): Row => ({
  ...r,
  log: [...r.log, ...lines].slice(-LOG_MAX),
});

export function reduce(s: State, a: Action): State {
  switch (a.type) {
    case "loaded": {
      // The first setup starts with nothing ticked. A later one ticks what was chosen before and
      // what is already connected (a saved choice that lost a tool must not turn adding one into
      // removing the others), unless the person already ticked something while the tools were
      // being looked up.
      const known = new Set(a.tools.map((t) => t.cli));
      const before =
        a.chosen.length === 0
          ? []
          : [...new Set([...a.chosen, ...a.tools.filter((t) => t.connected).map((t) => t.cli)])];
      const loaded: State = {
        ...s,
        tools: a.tools,
        signedIn: a.signedIn,
        picked: s.touched ? s.picked : before.filter((c) => known.has(c)),
        pendingSubmit: false,
        ...(a.access ? { access: a.access } : {}),
      };
      return s.pendingSubmit ? reduce(loaded, { type: "submitTools" }) : loaded;
    }
    case "chooseAccess":
      return s.step === "access" ? runRows({ ...s, access: a.access }) : s;
    case "begin":
      return s.step === "welcome" ? { ...s, step: "tools" } : s;
    case "pick": {
      const { notice: _n, ...rest } = s;
      return { ...rest, picked: a.ids, touched: true };
    }
    case "submitTools": {
      if (s.picked.length === 0) return { ...s, notice: "Pick at least one." };
      const { notice: _n, ...rest } = s;
      // The tools are still being looked up: wait for them, then go on by itself.
      if (!s.tools) return { ...rest, pendingSubmit: true };
      if (removedTools(rest).length > 0) return { ...rest, step: "remove" };
      return afterTools({ ...rest, dropped: [], answers: {} });
    }
    case "backToTools": {
      const { notice: _n, workers: _w, ...rest } = s;
      return {
        ...rest,
        step: "tools",
        rows: [],
        questions: [],
        qIndex: 0,
        answers: {},
        dropped: [],
        showDetails: false,
        runningTools: [],
      };
    }
    case "confirmRemove":
      return a.yes ? afterTools({ ...s, dropped: [], answers: {} }) : { ...s, step: "tools" };
    case "chooseLead":
      return toQuestions({ ...s, lead: a.cli, dropped: [], answers: {} });
    case "answer": {
      const q = s.questions[s.qIndex];
      if (!q) return s;
      let next: State = { ...s, answers: { ...s.answers, [q.id]: a.yes } };
      // "yes" to a missing tool is "skip it": it drops out like a declined install.
      if ((q.kind === "install" && !a.yes) || q.kind === "missing") {
        next = {
          ...next,
          dropped: [...s.dropped, q.cli],
          questions: s.questions.filter((x, i) => i <= s.qIndex || x.cli !== q.cli),
        };
      }
      const qIndex = s.qIndex + 1;
      next = { ...next, qIndex };
      if (qIndex >= next.questions.length) return startWorking(next);
      return next;
    }
    case "back": {
      const { notice: _n, ...rest } = s;
      switch (s.step) {
        case "tools":
          if (s.pendingSubmit) return { ...rest, pendingSubmit: false };
          return s.start === "welcome" ? { ...rest, step: "welcome" } : s;
        case "remove":
          return { ...rest, step: "tools" };
        case "lead":
          return { ...rest, step: "tools" };
        case "question": {
          if (s.qIndex > 0) {
            // A "no" to an install drops its tool and its questions; going back asks again.
            return toQuestionsAt(rest, s.qIndex - 1);
          }
          return activeTools(rest).length >= 2
            ? { ...rest, step: "lead" }
            : { ...rest, step: "tools" };
        }
        case "access": {
          if (s.questions.length > 0) return toQuestionsAt(rest, s.questions.length - 1);
          return activeTools(rest).length >= 2
            ? { ...rest, step: "lead" }
            : { ...rest, step: "tools" };
        }
        default:
          return s;
      }
    }
    case "rowStart":
      return patchRow(s, a.cli, (r) => ({
        ...r,
        state: "working",
        note: r.install
          ? "installing…"
          : r.update
            ? "updating…"
            : r.kind === "remove"
              ? "removing…"
              : "connecting…",
      }));
    case "rowLine":
      return patchRow(s, a.cli, (r) => pushLog(r, [a.line]));
    case "rowInstalled":
      return patchRow(s, a.cli, (r) => ({
        ...r,
        install: false,
        installedNow: true,
        note: r.update ? "updating…" : "connecting…",
      }));
    case "rowUpdated":
      return patchRow(s, a.cli, (r) => ({ ...r, update: false, note: "connecting…" }));
    case "rowDone":
      return patchRow(s, a.cli, (r) => {
        const withLog = pushLog(r, a.result.details ?? []);
        if (!a.result.ok) {
          const { note: _n, ...rest } = withLog;
          return {
            ...rest,
            state: "failed",
            reason: a.result.reason,
            note: r.kind === "remove" ? "couldn't remove" : "couldn't connect",
          };
        }
        const { reason: _r, ...rest } = withLog;
        return {
          ...rest,
          ...(a.result.approved === undefined ? {} : { approved: a.result.approved }),
          ...(a.result.changed === undefined ? {} : { changed: a.result.changed }),
          state: "done",
          note:
            a.result.note ??
            (r.kind === "remove"
              ? "removed"
              : r.installedNow
                ? "installed and connected"
                : "connected"),
        };
      });
    case "retry":
      return {
        ...s,
        rows: s.rows.map((r) => {
          if (r.state !== "failed") return r;
          const { reason: _r, slow: _s, ...rest } = r;
          return { ...rest, state: "waiting", note: "waiting" };
        }),
      };
    case "skip":
      return {
        ...s,
        rows: s.rows.map((r) => {
          if (r.state !== "failed") return r;
          const { reason: _r, ...rest } = r;
          return { ...rest, state: "skipped", note: "skipped" };
        }),
      };
    case "rowSlow":
      return patchRow(s, a.cli, (r) => (r.state === "working" ? { ...r, slow: true } : r));
    case "rowSkipped":
      return patchRow(s, a.cli, (r) => {
        const { reason: _r, slow: _s, ...rest } = r;
        return { ...rest, state: "skipped", note: "skipped, it was slow" };
      });
    case "stopping":
      return { ...s, stopping: true };
    case "leadAgain": {
      // The lead did not connect. Try it once more, or hand the lead to a tool that did.
      if (a.mode === "another") {
        const next = connectedRows(s).find((r) => r.cli !== s.lead)?.cli;
        const { lead: _l, ...rest } = s;
        return {
          ...rest,
          ...(next ? { lead: next } : {}),
          step: "lead",
          rows: [],
          questions: [],
          qIndex: 0,
          answers: {},
          dropped: [],
          showDetails: false,
          runningTools: [],
        };
      }
      return {
        ...s,
        step: "working",
        showDetails: false,
        rows: s.rows.map((r) => {
          if (r.cli !== s.lead || r.state === "done") return r;
          const { reason: _r, slow: _s, ...rest } = r;
          return { ...rest, state: "waiting", note: "waiting" };
        }),
      };
    }
    case "toggleDetails":
      return { ...s, showDetails: !s.showDetails };
    case "continue": {
      if (s.step !== "working" || !settled(s)) return s;
      // Nothing was set up: there is nothing to sign in for.
      return {
        ...s,
        step: s.signedIn || !didSomething(s) ? "finish" : "account",
        showDetails: false,
      };
    }
    case "signInStart": {
      const { notice: _n, signInCode: _c, ...rest } = s;
      return { ...rest, signIn: "waiting" };
    }
    case "signInCode":
      return { ...s, signInCode: a.info };
    case "signInFailed": {
      const { signInCode: _c, ...rest } = s;
      return { ...rest, signIn: "idle", notice: a.reason };
    }
    case "signInDone": {
      const { signInCode: _c, notice: _n, ...rest } = s;
      return { ...rest, signIn: "idle", signedIn: true, signedInNow: true, step: "finish" };
    }
    case "signInCancel": {
      const { signInCode: _c, ...rest } = s;
      return { ...rest, signIn: "idle" };
    }
    case "later": {
      const { notice: _n, ...rest } = s;
      return { ...rest, step: "finish" };
    }
    case "running":
      return { ...s, runningTools: a.clis };
    case "workersStart":
      return { ...s, workers: { state: "working", log: [] } };
    case "workersLine":
      return s.workers ? { ...s, workers: { ...s.workers, log: [...s.workers.log, a.line] } } : s;
    case "workersDone":
      return s.workers
        ? { ...s, workers: { ...s.workers, state: a.ready ? "done" : "skipped" } }
        : s;
  }
}

/** Show question `index` again, forgetting the answers from there on. */
function toQuestionsAt(s: State, index: number): State {
  const answers: Record<string, boolean> = {};
  const all = buildQuestions({ ...s, dropped: [] });
  const keep = new Set(all.slice(0, index).map((q) => q.id));
  for (const [k, v] of Object.entries(s.answers)) if (keep.has(k)) answers[k] = v;
  const dropped = s.dropped.filter(
    (c) => answers[`install:${c}`] === false || answers[`missing:${c}`] === true,
  );
  const next = { ...s, answers, dropped };
  const questions = buildQuestions(next);
  return { ...next, step: "question", questions, qIndex: Math.min(index, questions.length - 1) };
}

/** The person picked a lead, and that tool did not end up connected. */
export function leadLost(s: State): boolean {
  if (!s.lead || !didSomething(s)) return false;
  return !connectedRows(s).some((r) => r.cli === s.lead);
}

/** Text of the finish screen's "try this" line. */
export function lastLead(s: State): CliKind | undefined {
  const done = connectedRows(s).map((r) => r.cli);
  if (s.lead && done.includes(s.lead)) return s.lead;
  return done[0];
}

/* ---------- progress ---------- */

/** A group of screens in the progress list. `remove` counts as `tools`, `question` as `questions`. */
export type Stage =
  | "welcome"
  | "tools"
  | "lead"
  | "questions"
  | "access"
  | "working"
  | "account"
  | "finish";

export const STAGE_LABELS: Record<Stage, string> = {
  welcome: "Welcome",
  tools: "Your tools",
  lead: "Who leads",
  questions: "Questions",
  access: "Helpers",
  working: "Setting up",
  account: "Other computers",
  finish: "Done",
};

const STAGE_ORDER: readonly Stage[] = [
  "welcome",
  "tools",
  "lead",
  "questions",
  "access",
  "working",
  "account",
  "finish",
];

const stageOf = (step: Step): Stage =>
  step === "remove" ? "tools" : step === "question" ? "questions" : step;

/**
 * The stages this run goes through, as far as is known now, and where it is. Display only: the
 * reducer decides the real path. Stages that will be skipped are left out.
 */
export function progress(s: State): { stages: Stage[]; index: number } {
  const current = stageOf(s.step);
  const past = (stage: Stage): boolean => STAGE_ORDER.indexOf(current) > STAGE_ORDER.indexOf(stage);
  // Until the person has gone on from the list, nothing found in the background may change the
  // count (the tools and the sign-in arrive while they read the welcome): only what they ticked
  // themselves counts, and the other computers step is assumed. From then on it is what it is.
  const decided = past("tools");
  const has: Record<Stage, boolean> = {
    welcome: s.start === "welcome",
    tools: true,
    // Assumed until they leave the list, so ticking tools never changes the count on screen.
    lead: current === "lead" || (decided ? s.lead !== undefined : true),
    questions:
      current === "questions" ||
      (past("lead")
        ? s.questions.length > 0
        : decided
          ? buildQuestions(s).length > 0
          : // A tool that asks something (Codex's approval) will bring a question, ticked or not,
            // so the total does not jump when the list is left.
            (s.tools ?? []).some((t) => t.installed && t.options.length > 0)),
    access: true,
    working: true,
    account: current === "account" || !decided || !s.signedIn || s.signedInNow,
    finish: true,
  };
  const stages = STAGE_ORDER.filter((x) => has[x]);
  return { stages, index: Math.max(0, stages.indexOf(current)) };
}
