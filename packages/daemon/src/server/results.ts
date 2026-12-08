import { advanceEntry } from "@conveno/core";
import {
  type IpcParams,
  type Message,
  type MessageId,
  newMessageId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  type ResultMeta,
  type SessionId,
  sanitizeLine,
  TASK_TITLE_MAX,
  TEXT_MAX_BYTES,
  type TurnOutcome,
} from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Daemon } from "./context.js";
import { emit, emitMessage, emitSession } from "./events.js";
import { orchestratorNow } from "./lead.js";
import { isKeptResult, MAX_UNREAD_PER_SESSION } from "./messaging.js";

/**
 * A task a lead gave a helper. The turn that carries it posts the helper's final answer back to
 * the lead, like a subagent's result. After its result the newest one stays open for turns the
 * person types in the helper's window only while the task is not done: its last result asked a
 * question, or the turn was interrupted or failed. Kept in the store too, so a result that comes
 * after a daemon restart still reaches the lead.
 */
export interface OpenTask {
  task: MessageId;
  /** Who gets the result. Unset for a first task nobody in particular gave: the lead then. */
  lead?: SessionId;
  title: string;
  /** A result for this task was posted: later turns report only when the person typed them. */
  reported: boolean;
  /**
   * Its last result came back completed with no question: the task is done, and turns the person
   * types in the helper's window stay there (nothing goes to the lead).
   */
  closed?: boolean;
  /**
   * When the person typed in the window while the turn that answered this task ran. Claude Code
   * holds such a prompt and runs it as its own turn right after, with no prompt hook: the next turn
   * that ends without a start Conveno saw is that prompt, and reports here like a typed turn.
   */
  typedQueued?: string;
}

/** Write one helper's open tasks to the store (and drop the row when it has none). */
function persistTasks(daemon: Daemon, id: string): void {
  const tasks = daemon.openTasks.get(id);
  daemon.store.saveTasks(id, tasks && tasks.length > 0 ? JSON.stringify(tasks) : undefined);
}

/** The open tasks kept in the store, after a daemon restart. */
export function restoreTasks(daemon: Daemon): void {
  for (const { sessionId, json } of daemon.store.allTasks()) {
    let list: unknown;
    try {
      list = JSON.parse(json);
    } catch {
      list = undefined;
    }
    const tasks = Array.isArray(list)
      ? list.filter(
          (t): t is OpenTask =>
            typeof t === "object" &&
            t !== null &&
            typeof t.task === "string" &&
            typeof t.title === "string" &&
            typeof t.reported === "boolean" &&
            (t.closed === undefined || typeof t.closed === "boolean") &&
            (t.typedQueued === undefined || typeof t.typedQueued === "string") &&
            (t.lead === undefined || typeof t.lead === "string"),
        )
      : [];
    if (tasks.length > 0 && daemon.store.getSession(sessionId)) {
      daemon.openTasks.set(sessionId, tasks);
    } else daemon.store.saveTasks(sessionId, undefined);
  }
}

const utf8ByteLength = (s: string): number => Buffer.byteLength(s, "utf8");

/** Room left in a result's body for the line that says the answer was cut. */
const CUT_MARGIN_BYTES = 512;

/** The start of a task's text, on one line, so the lead can tell its tasks apart. */
export function taskTitle(m: Message): string {
  const text = m.kind === "text" ? m.body.text : m.kind === "handoff" ? m.body.goal : "";
  const line = sanitizeLine(text.replace(/\s+/g, " ").trim());
  const chars = [...line];
  return chars.length > TASK_TITLE_MAX ? `${chars.slice(0, TASK_TITLE_MAX - 1).join("")}…` : line;
}

/**
 * A message from the lead (or the session that spawned the recipient) to a helper opens a task on
 * it. A message sent record only, one to the lead itself, and one from the person do not. A reply
 * to the same helper keeps the task's title: it continues the task. True when a task was opened.
 */
export function noteTask(daemon: Daemon, message: Message, recipient: SessionRow): boolean {
  const from = message.from as SessionId;
  if (from === OWNER_SESSION_ID || message.kind === "system" || message.quiet === true)
    return false;
  const lead = orchestratorNow(daemon);
  if (recipient.id === lead || recipient.id === from) return false;
  const fromLead = message.fromLead ?? from === lead;
  if (!fromLead && recipient.spawnedBy !== from && recipient.reportsTo !== from) return false;
  const tasks = daemon.openTasks.get(recipient.id) ?? [];
  const open = tasks.at(-1);
  const title =
    open !== undefined && open.lead === from && message.replyTo !== undefined
      ? open.title
      : taskTitle(message);
  // Answered tasks are done with, but for the newest; the rest wait for the turn that carries them.
  const kept = tasks.filter((t) => !t.reported).slice(-(MAX_TASKS - 1));
  daemon.openTasks.set(recipient.id, [
    ...kept,
    { task: message.id, lead: from, title, reported: false },
  ]);
  persistTasks(daemon, recipient.id);
  return true;
}

/** Tasks one helper keeps waiting for their turn. */
const MAX_TASKS = 20;

/**
 * A session started with a task as its first prompt (`session.register`'s `firstTask`): keep the
 * task as a message in its mailbox, already shown, and as its open task. The spawner gets the
 * result; with no spawner (started from a terminal), the lead at the time the turn ends.
 */
export function openFirstTask(daemon: Daemon, row: SessionRow, text: string): void {
  const spawner = row.spawnedBy ? daemon.store.getSession(row.spawnedBy) : undefined;
  const at = daemon.iso();
  const m = {
    id: newMessageId(),
    from: spawner?.id ?? OWNER_SESSION_ID,
    to: row.id,
    kind: "text",
    body: { text },
    urgent: false,
    createdAt: at,
    fromName: spawner?.name ?? OWNER_ALIAS,
    ...(spawner ? { fromCli: spawner.cli } : {}),
    quiet: true,
  } as Message;
  daemon.store.tx(() => {
    daemon.store.insertMessage(m, row.id, at);
    for (const e of daemon.store.entries(row.id, { ids: [m.id] })) {
      daemon.store.saveEntry(row.id, advanceEntry(e, "read", at));
    }
  });
  daemon.openTasks.set(row.id, [
    { task: m.id, ...(spawner ? { lead: spawner.id } : {}), title: taskTitle(m), reported: false },
  ]);
  persistTasks(daemon, row.id);
}

/**
 * A lead swap: the tasks the old lead gave (to helpers and to any window) now report to the new
 * lead, so their results go to whoever leads when they are posted. Tasks the old lead gave the new
 * lead itself are dropped. Returns how many unanswered tasks moved.
 */
export function moveTasksToLead(daemon: Daemon, old: SessionId, next: SessionId): number {
  let moved = 0;
  for (const [worker, tasks] of [...daemon.openTasks]) {
    if (!tasks.some((t) => t.lead === old)) continue;
    if (worker === next) {
      const left = tasks.filter((t) => t.lead !== old);
      if (left.length === 0) daemon.openTasks.delete(worker);
      else daemon.openTasks.set(worker, left);
    } else {
      for (const t of tasks) {
        if (t.lead !== old) continue;
        t.lead = next;
        if (!t.reported) moved++;
      }
    }
    persistTasks(daemon, worker);
  }
  return moved;
}

/**
 * Mark a turn the person typed in the window, so a result can say so. `midTurn`: typed while a
 * turn ran, so the CLI may hold it and run it after that turn's result (`OpenTask.typedQueued`).
 * A prompt that starts a turn of its own means a held one, if any, was run inside the last turn.
 */
export function noteTypedTurn(daemon: Daemon, id: SessionId, midTurn = false): void {
  const at = daemon.iso();
  daemon.typedTurns.set(id, at);
  if (midTurn) daemon.typedMidTurn.set(id, at);
  else {
    daemon.typedMidTurn.delete(id);
    dropTypedQueued(daemon, id);
  }
  readKeptResults(daemon, id);
}

/** No held prompt is waiting to run in `id` any more. */
function dropTypedQueued(daemon: Daemon, id: string): void {
  const tasks = daemon.openTasks.get(id);
  if (!tasks?.some((t) => t.typedQueued !== undefined)) return;
  for (const t of tasks) delete t.typedQueued;
  persistTasks(daemon, id);
}

/** The session is gone or merged into another: its task and turn notes go with it. */
export function moveTask(daemon: Daemon, from: SessionId, into?: SessionId): void {
  const t = daemon.openTasks.get(from);
  daemon.openTasks.delete(from);
  daemon.typedTurns.delete(from);
  daemon.typedMidTurn.delete(from);
  daemon.resultTurns.delete(from);
  persistTasks(daemon, from);
  if (t && into !== undefined && !daemon.openTasks.has(into)) {
    daemon.openTasks.set(into, t);
    persistTasks(daemon, into);
  }
  // Tasks this session gave are dropped: there is nobody to post their results to.
  for (const [worker, tasks] of daemon.openTasks) {
    for (const task of tasks) if (task.lead === from && into !== undefined) task.lead = into;
    const left = tasks.filter((task) => task.lead !== from);
    if (left.length === 0) daemon.openTasks.delete(worker);
    else daemon.openTasks.set(worker, left);
    persistTasks(daemon, worker);
  }
}

/** True when the text's last line asks something. */
export function endsWithQuestion(text: string): boolean {
  const lines = text.trim().split(/\r?\n/);
  const last = (lines[lines.length - 1] ?? "").trim().replace(/[*_`)\]"'\s]+$/, "");
  return last.endsWith("?");
}

/** `text` cut to fit a message, with a line that says where the rest is. */
function fitBody(text: string, worker: string): string {
  if (utf8ByteLength(text) <= TEXT_MAX_BYTES) return text;
  const note = `\n\n[The answer was too long for one message and was cut. The rest is in ${worker}'s window.]`;
  let cut = text.slice(0, TEXT_MAX_BYTES - CUT_MARGIN_BYTES);
  while (utf8ByteLength(cut) > TEXT_MAX_BYTES - CUT_MARGIN_BYTES - utf8ByteLength(note)) {
    cut = cut.slice(0, Math.floor(cut.length * 0.95));
  }
  return `${cut}${note}`;
}

/** The status line for a turn whose answer is not shown. */
function statusOf(outcome: TurnOutcome, worker: string): string {
  switch (outcome) {
    case "interrupted":
      return `${worker}'s turn was interrupted before it finished.`;
    case "failed":
      return `${worker}'s turn failed before it finished.`;
    case "refused":
      return `The model refused to continue ${worker}'s turn.`;
    case "max_tokens":
      return `${worker}'s model ran out of room before it finished.`;
    default:
      return `${worker} finished the turn, but Conveno could not read its answer. Ask it, or look at its window.`;
  }
}

/**
 * The tasks the turn that just ended carried: handed over (not queued) and shown to the agent (not
 * held behind the running turn nor refused), oldest first, from the lead of the oldest.
 */
function carriedTasks(daemon: Daemon, row: SessionRow, tasks: OpenTask[]): OpenTask[] {
  const waiting = tasks.filter((t) => !t.reported);
  if (waiting.length === 0) return [];
  const entries = new Map(
    daemon.store.entries(row.id, { ids: waiting.map((t) => t.task) }).map((e) => [e.message.id, e]),
  );
  const carried = waiting.filter((t) => {
    const e = entries.get(t.task);
    return (
      e !== undefined && e.state !== "queued" && e.outcome !== "held" && e.outcome !== "refused"
    );
  });
  const first = carried[0];
  return first ? carried.filter((t) => t.lead === first.lead) : [];
}

/**
 * The CLI reported the end of a turn (`outcome` set). When the turn carried tasks (the one that
 * started or continued it, and any handed over during it), post one result to the lead: the
 * helper's final answer, as a reply to the first. A turn the person typed while no task waited
 * reports to the newest task, marked `afterPerson`, but only while that task is not done (see
 * `OpenTask.closed`). Keyed on the CLI's turn id, so a turn reported twice posts once. The result
 * is posted even when the helper messaged the lead itself meanwhile (`alsoSent` counts those), so
 * the lead always hears the turn ended. Returns the lead the turn reported to.
 */
export function postResult(
  daemon: Daemon,
  row: SessionRow,
  p: Pick<IpcParams<"turn.end">, "outcome" | "finalText" | "nativeTurnId">,
): SessionId | undefined {
  if (p.outcome === undefined) return undefined;
  const tasks = daemon.openTasks.get(row.id);
  if (!tasks || tasks.length === 0) return undefined;
  let carried = carriedTasks(daemon, row, tasks);
  let afterPerson = false;
  let typedAt = daemon.typedTurns.get(row.id);
  if (carried.length === 0) {
    // The newest task already answered: a task still waiting was not part of this turn.
    const newest = tasks.findLast((x) => x.reported);
    // A prompt the person typed while that task's turn ran, and the CLI held: it runs as the next
    // turn, which Conveno never saw start (the session is idle, no wake). Only that next turn.
    const held = newest?.typedQueued;
    if (held !== undefined) dropTypedQueued(daemon, row.id);
    if (held !== undefined && row.status === "idle" && !daemon.woken.has(row.id)) {
      typedAt = held;
    } else if (typedAt === undefined || newest === undefined || newest.closed === true) {
      // A task whose result came back done is closed: the person's own chat stays in the window.
      return undefined;
    }
    carried = [newest as OpenTask];
    afterPerson = true;
  }
  const t = carried[0] as OpenTask;
  // One result per task and CLI turn: a Claude Code prompt keeps its id across the turns a Stop
  // hook continues, which may carry a new task.
  const turnKey = p.nativeTurnId === undefined ? undefined : `${t.task}/${p.nativeTurnId}`;
  if (turnKey !== undefined && daemon.resultTurns.get(row.id) === turnKey) return undefined;
  const leadId = t.lead ?? orchestratorNow(daemon) ?? undefined;
  const lead =
    leadId === undefined || leadId === row.id ? undefined : daemon.store.getSession(leadId);
  // Nobody leads and nobody gave the task (started in a terminal): keep the result for the person.
  const forPerson = !lead && t.lead === undefined && leadId === undefined;
  if (!lead && !forPerson) {
    // The lead that gave the task is gone. A first task with nobody to tell waits for a lead.
    if (t.lead !== undefined) {
      const left = tasks.filter((x) => x.lead !== t.lead);
      if (left.length === 0) daemon.openTasks.delete(row.id);
      else daemon.openTasks.set(row.id, left);
      persistTasks(daemon, row.id);
    }
    return undefined;
  }
  const mailbox = lead?.id ?? row.id;
  let since: string;
  if (afterPerson) since = typedAt as string;
  else {
    // Messages the helper sent since the task arrived, even in the turn before, are counted.
    const entry = daemon.store.entries(row.id, { ids: [t.task] })[0];
    since = entry?.queuedAt ?? daemon.iso();
  }
  const text = (p.finalText ?? "").trim();
  const question = text !== "" && p.outcome === "completed" && endsWithQuestion(text);
  // The person typed while this turn ran: the CLI may run that as the next turn.
  const mid = afterPerson ? undefined : daemon.typedMidTurn.get(row.id);
  const typedMid = mid !== undefined && mid >= since ? mid : undefined;
  const markReported = () => {
    for (const c of carried) {
      c.reported = true;
      // Done: the person's later chat in the window is theirs. Asked, cut short or failed: still open.
      c.closed = p.outcome === "completed" && !question;
      if (typedMid !== undefined && c === carried[0]) c.typedQueued = typedMid;
      else delete c.typedQueued;
    }
    persistTasks(daemon, row.id);
    daemon.typedTurns.delete(row.id);
    daemon.typedMidTurn.delete(row.id);
    if (turnKey !== undefined) daemon.resultTurns.set(row.id, turnKey);
  };
  // The lead's mailbox is full: the result is dropped, and the task counts as reported, so the
  // next turn's answer is never posted as this task's.
  if (daemon.store.unreadCount(mailbox) >= MAX_UNREAD_PER_SESSION) {
    markReported();
    return undefined;
  }
  // The helper messaged the lead itself meanwhile: the result still comes, so the lead hears the
  // turn ended, and says how many messages came before it.
  const alsoSent = lead ? daemon.store.sentSince(row.id, lead.id, since) : 0;
  const who = row.name;
  const meta: ResultMeta = { task: t.task, title: t.title, outcome: p.outcome };
  if (alsoSent > 0) meta.alsoSent = alsoSent;
  const also = carried.slice(1).map((c) => c.title);
  if (also.length > 0) meta.alsoFor = also.slice(0, 5);
  let body: string;
  if (text === "") {
    meta.noText = true;
    body = statusOf(p.outcome, who);
  } else {
    body = fitBody(text, who);
    if (question) meta.question = true;
  }
  if (afterPerson) meta.afterPerson = true;
  const at = daemon.iso();
  const m = {
    id: newMessageId(),
    from: row.id,
    to: lead ? lead.id : OWNER_ALIAS,
    kind: "text",
    body: { text: body },
    urgent: false,
    createdAt: at,
    fromName: row.name,
    fromCli: row.cli,
    replyTo: t.task,
    result: meta,
    // For the person, not for any session: it wakes nobody, and the helper's own agent never sees it.
    ...(lead ? {} : { quiet: true }),
  } as Message;
  daemon.store.insertMessage(m, mailbox, at, row.turnHops);
  markReported();
  if (lead) emitMessage(daemon, m, lead.id);
  else {
    // The screen hears of it; the helper's own agent does not.
    emit(daemon, { event: "message.received", data: { message: m } });
    emitSession(daemon, row.id, "updated");
  }
  return lead?.id;
}

/**
 * The results kept for the person (no lead to send them to) are read: the person typed in this
 * session's window, so they have seen its screen.
 */
export function readKeptResults(daemon: Daemon, id: SessionId): void {
  const kept = daemon.store.entries(id, { states: ["queued"] }).filter(isKeptResult);
  if (kept.length === 0) return;
  const at = daemon.iso();
  daemon.store.tx(() => {
    for (const e of kept) daemon.store.saveEntry(id, advanceEntry(e, "read", at));
  });
}
