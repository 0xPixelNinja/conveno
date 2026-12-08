import {
  appendHookLog,
  claimOrchestrator,
  clearOrchestrator,
  cliDescriptor,
  effectiveHolder,
  leadLogLine,
  readSettings,
} from "@conveno/core";
import {
  isLeadAlias,
  type Message,
  newMessageId,
  REPORTS_TO_ALIAS,
  type SessionId,
} from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import { type Conn, DAEMON_SENDER_ID, type Daemon } from "./context.js";
import { setWatch } from "./done.js";
import { emit, emitMessage, emitSession } from "./events.js";
import { requireCli } from "./ipc.js";
import { rerouteNeeds, tellRerouted } from "./needs.js";
import { tellAsked } from "./permissions.js";
import { moveTasksToLead } from "./results.js";
import { namedOf, requireSession } from "./sessions.js";

/**
 * The lead as routing sees it: the holder, whether it is here, away or offline. Only a holder that
 * ended or is gone counts as none.
 */
export function orchestratorNow(daemon: Daemon): SessionId | null {
  return effectiveHolder(daemon.store.holder(), namedOf(daemon.store.allSessions()))?.id ?? null;
}

/**
 * The saved preferred lead CLI takes the lead when it registers and nobody leads. An away or
 * closed lead still leads: a window of the preferred CLI opening meanwhile does not take the role.
 * The settings are read on each register, so a change needs no restart. It is the normal claim.
 */
export function claimPreferredLead(daemon: Daemon, row: SessionRow): void {
  if (daemon.settingsPath === undefined) return;
  const settings = readSettings(daemon.settingsPath);
  if (settings.leadCli !== row.cli) return;
  // A lead must be one of the tools the user chose.
  if (settings.tools && !settings.tools.includes(row.cli)) return;
  if (orchestratorNow(daemon) !== null) return;
  claim(daemon, row.id, "preferred");
}

export function leadName(daemon: Daemon, id: SessionId | null): string | null {
  return id ? (daemon.store.getSession(id)?.name ?? null) : null;
}

/** One line in `<dataDir>/logs/lead.log` when the holder changed. Never throws. */
export function logLead(
  daemon: Daemon,
  previous: string | null,
  before: SessionId | null,
  after: SessionId | null,
  via: string,
): void {
  if (before === after || !daemon.leadLog) return;
  try {
    appendHookLog(
      daemon.leadLog,
      leadLogLine({ at: daemon.now(), lead: leadName(daemon, after), previous, via }),
    );
  } catch {
    // Ignored.
  }
}

/** What a swap moved from the old lead to the new one. */
export interface Moved {
  messages: number;
  helpers: number;
  asks: number;
  watches: number;
  /** Unanswered tasks the old lead gave, whose results now go to the new lead. */
  tasks: number;
  /** Open needs routed to the old lead's window, now routed to the new one. */
  needs: number;
}

/** Notices about helpers that a swap moves along with the reports sent to `lead`. */
const HELPER_NOTICES = new Set(["helper.note", "needs.you", "permission.asked", "session.done"]);

/**
 * Hand everything that points at the lead from `old` to `next`, inside the claim's transaction:
 * unread reports sent to `lead` (and the old lead's notices about its helpers), the helpers the old
 * lead started while it led, their waiting permission requests and the old lead's done watches on
 * them. Mail sent to the old lead by name stays with it. Helpers it started as a peer, before it
 * led, stay with it too.
 */
function moveToNewLead(
  daemon: Daemon,
  old: SessionId,
  next: SessionId,
): {
  moved: Moved;
  helpers: SessionRow[];
  /** Waiting requests the new lead may answer whose notice did not move with the mail. */
  asks: string[];
  /** Rerouted needs the new lead is told about once the claim commits. */
  notify: Parameters<typeof tellRerouted>[1];
} {
  const helpers = daemon.store
    .allSessions()
    .filter((r) => r.reportsTo === old && r.spawnedAsLead === true && r.id !== next);
  const helperIds = new Set<string>(helpers.map((h) => h.id));
  for (const h of helpers) daemon.store.updateSession(h.id, { reportsTo: next });
  const mail = daemon.store.entries(old, { states: ["queued"] }).filter((e) => {
    const m = e.message;
    if (isLeadAlias(m.to)) return m.kind !== "system" || HELPER_NOTICES.has(m.body.event);
    return m.to === REPORTS_TO_ALIAS && helperIds.has(m.from);
  });
  daemon.store.moveEntries(
    old,
    next,
    mail.map((e) => e.message.id),
  );
  const movedText = mail
    .map((e) => (e.message.kind === "system" ? (e.message.body.detail ?? "") : ""))
    .join("\n");
  const asks: string[] = [];
  let askCount = 0;
  for (const [id, a] of daemon.asks) {
    if (a.spawner === old && helperIds.has(a.worker)) {
      a.spawner = next;
      askCount++;
      if (!movedText.includes(`request ${id},`)) asks.push(id);
    }
  }
  const needs = rerouteNeeds(daemon, old, next, movedText);
  const tasks = moveTasksToLead(daemon, old, next);
  let watches = 0;
  for (const [target, set] of [...daemon.doneWatch]) {
    if (!helperIds.has(target) || !set.has(old)) continue;
    setWatch(daemon, target, old, false);
    setWatch(daemon, target, next, true);
    watches++;
  }
  return {
    moved: {
      messages: mail.length,
      helpers: helpers.length,
      asks: askCount,
      watches,
      tasks,
      needs: needs.count,
    },
    helpers,
    asks,
    notify: needs.notify,
  };
}

/** "a (busy), b (waiting for the user: run tests)": the helpers a new lead takes over. */
function helperSummary(daemon: Daemon, helpers: SessionRow[]): string {
  return helpers
    .slice(0, 8)
    .map((h) => {
      const need = daemon.needs.get(h.id)?.[0];
      const state =
        need !== undefined
          ? `waiting for the user: ${need.text.slice(0, 80)}`
          : h.status === "offline"
            ? "offline"
            : h.awaySince !== undefined
              ? "away"
              : h.status === "busy"
                ? "busy"
                : "idle";
      return `${h.name} (${state})`;
    })
    .join(", ")
    .concat(helpers.length > 8 ? `, and ${helpers.length - 8} more` : "");
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function claim(daemon: Daemon, sessionId: SessionId, via: string) {
  requireSession(daemon, sessionId);
  const at = daemon.iso();
  const sent: Message[] = [];
  let prevName: string | null = null;
  let holder: SessionId | null = null;
  let swap: ReturnType<typeof moveToNewLead> | undefined;
  // One transaction: the holder, the moves and the notices change together, so a helper's report
  // racing the claim lands on exactly one side and is moved if it landed on the old lead.
  const res = daemon.store.tx(() => {
    holder = daemon.store.holder();
    const rows = daemon.store.allSessions();
    const r = claimOrchestrator(holder, sessionId, namedOf(rows));
    prevName = leadName(daemon, holder);
    if (r.notices.length === 0) return r;
    daemon.store.setHolder(r.orchestrator, via, at);
    if (r.previous) swap = moveToNewLead(daemon, r.previous, r.orchestrator);
    const me = rows.find((x) => x.id === r.orchestrator) as SessionRow;
    for (const n of r.notices) {
      let detail = n.detail;
      if (n.event === "orchestrator.granted" && swap) {
        const { moved, helpers } = swap;
        if (helpers.length > 0)
          detail += ` Helpers reporting to you: ${helperSummary(daemon, helpers)}.`;
        if (moved.tasks > 0) {
          detail += ` ${plural(moved.tasks, "task you were waiting on was", "tasks you were waiting on were")} handed to you: their results come to you.`;
        }
        if (moved.messages > 0) {
          detail += ` ${plural(moved.messages, "unread report from before was", "unread reports from before were")} moved to you.`;
        }
      }
      if (n.event === "orchestrator.revoked") {
        const who = cliDescriptor(me.cli)?.name ?? me.cli;
        detail = `${who} (${me.name}) is the lead now.${swap && swap.helpers.length > 0 ? " Your helpers report to it." : ""} Messages you send are no longer tasks.`;
      }
      const m: Message = {
        id: newMessageId(),
        from: DAEMON_SENDER_ID,
        to: n.to,
        kind: "system",
        body: { event: n.event, detail: detail.slice(0, 2000) },
        urgent: false,
        createdAt: at,
      };
      daemon.store.insertMessage(m, n.to, at);
      sent.push(m);
    }
    return r;
  });
  logLead(daemon, prevName, holder, res.orchestrator, via);
  if (res.notices.length > 0) {
    const s = swap as ReturnType<typeof moveToNewLead> | undefined;
    // With "lead answers helpers" on, the new lead is told about requests it may now answer.
    for (const id of s?.asks ?? []) {
      const a = daemon.asks.get(id);
      const worker = a ? daemon.store.getSession(a.worker) : undefined;
      if (!a || !worker || a.what === undefined) continue;
      const left =
        a.deadlineMs === undefined ? 0 : Math.max(1_000, a.deadlineMs - daemon.now().getTime());
      tellAsked(daemon, res.orchestrator, worker.name, id, a.what, left, a.fallback ?? "deny");
    }
    tellRerouted(daemon, s?.notify ?? []);
    emit(daemon, {
      event: "orchestrator.changed",
      data: {
        orchestrator: res.orchestrator,
        previous: res.previous,
        epoch: daemon.store.leadEpoch(),
        ...(s ? { moved: s.moved } : {}),
      },
    });
    emitSession(daemon, sessionId, "updated");
    if (res.previous) emitSession(daemon, res.previous, "updated");
    for (const h of s?.helpers ?? []) emitSession(daemon, h.id, "updated");
    for (const m of sent) emitMessage(daemon, m, m.to as SessionId);
    // Moved reports may wake the new lead.
    if (s && s.moved.messages > 0) emitSession(daemon, res.orchestrator, "updated");
  }
  return { orchestrator: res.orchestrator, previous: res.previous };
}

/**
 * The person clears the lead: nobody leads afterwards, and the old lead is told. Its mail and
 * helpers stay with it; a helper's report to `lead` then goes to the session it reports to.
 */
export function clearLead(daemon: Daemon, conn: Conn) {
  requireCli(conn, "clear the lead");
  const holder = daemon.store.holder();
  const res = clearOrchestrator(holder, namedOf(daemon.store.allSessions()));
  const prevName = leadName(daemon, holder);
  const at = daemon.iso();
  const sent: Message[] = [];
  daemon.store.tx(() => {
    daemon.store.setHolder(null, "clear", at);
    for (const n of res.notices) {
      const m: Message = {
        id: newMessageId(),
        from: DAEMON_SENDER_ID,
        to: n.to,
        kind: "system",
        body: { event: n.event, detail: n.detail },
        urgent: false,
        createdAt: at,
      };
      daemon.store.insertMessage(m, n.to, at);
      sent.push(m);
    }
  });
  logLead(daemon, prevName, holder, null, "clear");
  if (holder !== null) {
    emit(daemon, {
      event: "orchestrator.changed",
      data: { orchestrator: null, previous: holder, epoch: daemon.store.leadEpoch() },
    });
    if (res.previous) emitSession(daemon, res.previous, "updated");
    for (const m of sent) emitMessage(daemon, m, m.to as SessionId);
  }
  return { previous: res.previous };
}
