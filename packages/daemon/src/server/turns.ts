import { join } from "node:path";
import {
  autoCandidates,
  chainLimitOf,
  decideAutoContinue,
  dropTurnEnd,
  formatContinuation,
  markDelivered,
  RESPONSE_BUDGET_BYTES,
  takeWithinBytes,
  takeWithinChars,
  turnHops,
  turnSpoolDir,
} from "@conveno/core";
import {
  DELIVER_DEFAULT_LIMIT,
  type IpcParams,
  type Message,
  type MessageId,
  OWNER_SESSION_ID,
  type SessionId,
  type TurnDelivery,
} from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Conn, Daemon } from "./context.js";
import { markRead, settleHeld } from "./delivery.js";
import { targetDone } from "./done.js";
import { emit, emitSession } from "./events.js";
import { keepAnswer, postFailedWake, postFinished, stopOrphanedHelpers } from "./helpers.js";
import {
  chainHeld,
  countQuickWake,
  mayQuickWake,
  personTyped,
  resumeWaking,
  stopWaking,
} from "./loop.js";
import { dropNeeds, isSubagentNeedId, needsOf } from "./needs.js";
import { observedNeedId } from "./observe.js";
import { requireOnline, requireSession, touchHook, view } from "./sessions.js";
import {
  clearInterrupted,
  listenerConnected,
  markInterrupted,
  markWoken,
  requeueFor,
  stalledWoken,
} from "./wake.js";

/** Retired listener ids remembered per session, so an old listener learns it was replaced. */
const RETIRED_LISTENERS_MAX = 64;

/**
 * The user typed a prompt: the session is busy, and messages it sends start a new chain (0 hops).
 * A `continuation` keeps the session busy for what Conveno itself asked of it: nothing the person
 * typed, so the person's limit counters do not start over.
 */
export function turnStart(
  daemon: Daemon,
  sessionId: SessionId,
  typed = false,
  /** Conveno continues the turn that just ended (a Stop hook's ask): not a prompt the person typed. */
  continuation = false,
) {
  requireOnline(daemon, sessionId);
  touchHook(daemon, sessionId);
  daemon.turnStartedAt.set(sessionId, daemon.now().getTime());
  // The person typed while a wake that never became a turn waits: it goes back to queued.
  if (typed) requeueStalled(daemon, sessionId);
  const row = requireOnline(daemon, sessionId);
  // A wake that a CLI runs as a user-looking turn (codex queue) fires this hook
  // too. That turn is a continuation of the chain, so it keeps its hops; only a prompt on a
  // session that no wake is working on starts a new chain.
  const fromWake = daemon.woken.has(sessionId) && row.status === "busy";
  const woken = [...(daemon.woken.get(sessionId) ?? [])] as MessageId[];
  settleHeld(daemon, sessionId, woken);
  // A turn started with what the wake handed over: the agent has it.
  markRead(daemon, sessionId, woken);
  daemon.woken.delete(sessionId);
  clearInterrupted(daemon, sessionId);
  daemon.finishedSent.delete(sessionId);
  if (!fromWake && !continuation) personTyped(daemon, sessionId);
  daemon.store.updateSession(
    sessionId,
    fromWake ? { status: "busy" } : { status: "busy", turnHops: 0 },
  );
  emitSession(daemon, sessionId, "updated");
  return { session: view(daemon, requireSession(daemon, sessionId)) };
}

/**
 * A wake the CLI took long ago and never turned into a turn (Grok after a cancelled turn): its
 * messages go back to queued, so neither a later turn of the person's nor an idle notice counts
 * them as shown, and the next wake hands them over again.
 */
function requeueStalled(daemon: Daemon, id: SessionId): void {
  if (stalledWoken(daemon, id) === 0) return;
  requeueFor(daemon, id, [...(daemon.woken.get(id) ?? [])] as MessageId[]);
}

/**
 * Hand the session its waiting messages to continue with, if the wake limit allows it.
 * On a hand-over the session is busy and its turn carries the hops. With `endOfTurn`, nothing
 * handed over means the session is now idle. One transaction.
 */
export function continueWith(
  daemon: Daemon,
  row: SessionRow,
  allow: boolean,
  endOfTurn: boolean,
  maxBytes = RESPONSE_BUDGET_BYTES,
  maxChars?: number,
  /**
   * Called when the session goes idle with nothing more to do. Returns a session that just got a
   * finished note from it, which then gets no `session.done` notice too.
   */
  onFinished?: () => SessionId | undefined,
): TurnDelivery {
  const nowMs = daemon.now().getTime();
  const at = daemon.iso();
  // A session a limit paused takes nothing automatic until the person writes: not the next
  // message of the session it loops with, not a notice. An hourly pause also ends
  // once the hour has room again (the limit decides that below), so only a back-and-forth pause
  // holds here.
  const held = chainHeld(daemon, row.id);
  let stopped: "chain" | "hourly" | undefined;
  let senders: SessionId[] = [];
  let stoppedHops = 0;
  let finished = false;
  let fromPerson = false;
  const res = daemon.store.tx(() => {
    const queued = daemon.store.entries(row.id, { states: ["queued"] });
    const waiting = autoCandidates(queued, row.id);
    // A message at the chain limit stays queued while fresher ones go on: an old chain that stopped
    // never holds back, nor lends its count to, what the person started since.
    const chain = chainLimitOf(daemon.autoLimits);
    const fresh = waiting.filter((e) => e.message.kind === "system" || (e.hops ?? 0) < chain);
    const isPerson = (e: (typeof waiting)[number]) =>
      e.message.from === OWNER_SESSION_ID && e.message.kind !== "system";
    const candidates = !allow
      ? []
      : held
        ? waiting.filter(isPerson)
        : fresh.some((e) => e.message.kind !== "system")
          ? fresh
          : waiting;
    // A message from the person is never held back by a limit: it is the session's typed prompt
    // (a background helper has no window to type in), so it is not an automatic turn and the
    // chain starts over.
    fromPerson = candidates.some(isPerson);
    const decision = fromPerson
      ? { continue: true as const, runs: row.autoRuns }
      : decideAutoContinue({ runs: row.autoRuns }, candidates, nowMs, daemon.autoLimits);
    if (decision.continue) {
      const fit = takeWithinBytes(candidates.slice(0, DELIVER_DEFAULT_LIMIT), maxBytes);
      const { taken, preview } =
        maxChars === undefined
          ? { taken: fit }
          : takeWithinChars(fit, maxChars, (ms, cut) =>
              formatContinuation(ms, queued.length - (cut ? 0 : ms.length)),
            );
      const updated = markDelivered(
        taken,
        taken.map((e) => e.message.id),
        at,
      );
      for (const e of updated) daemon.store.saveEntry(row.id, e);
      daemon.store.updateSession(row.id, {
        status: "busy",
        autoRuns: decision.runs,
        // A preview's message stays queued, but the turn it starts still carries its hops.
        turnHops: fromPerson ? 0 : turnHops(preview ? fit.slice(0, 1) : taken),
      });
      if (preview) return { messages: [preview], remaining: queued.length };
      return { messages: updated.map((e) => e.message), remaining: queued.length - taken.length };
    }
    // Over the limit: the messages stay queued. The window slides on its own, so the next wake
    // or end of turn tries again; a message at the hop limit waits for the next prompt a person types.
    if (decision.reason === "limit") {
      stopped = decision.which;
      senders = candidates.map((e) => e.message.from as SessionId);
      stoppedHops = candidates.reduce((max, e) => Math.max(max, e.hops ?? 0), 0);
    }
    if (endOfTurn) {
      daemon.store.updateSession(row.id, { status: "idle", turnHops: 0 });
      // Nothing left that could start another turn: the session is done for now.
      finished = row.status === "busy" && (waiting.length === 0 || stopped !== undefined || held);
    }
    return { messages: [] as Message[], remaining: queued.length };
  });
  if (res.messages.length > 0) {
    daemon.finishedSent.delete(row.id);
    touchHook(daemon, row.id);
    if (fromPerson) personTyped(daemon, row.id);
    else if (daemon.wakeStopped.get(row.id)?.reason !== "quick_wakes") resumeWaking(daemon, row.id);
  }
  if (stopped !== undefined) stopWaking(daemon, row.id, stopped, senders, stoppedHops);
  if (finished) targetDone(daemon, row, "finished", onFinished?.());
  const statusChanged =
    res.messages.length > 0 ? row.status !== "busy" : endOfTurn && row.status !== "idle";
  if (statusChanged) emitSession(daemon, row.id, "updated");
  return res;
}

export function turnEnd(
  daemon: Daemon,
  p: IpcParams<"turn.end">,
  /** A turn end replayed from the spool: when the CLI said the turn ended. */
  endedAt?: number,
): TurnDelivery {
  if (p.idle === true) requeueStalled(daemon, p.sessionId);
  const row = requireOnline(daemon, p.sessionId);
  touchHook(daemon, p.sessionId);
  if (p.outcome !== undefined) {
    // Taken: the hook's spool copy must never be replayed, for this turn or a later one.
    daemon.turnEndTaken.set(row.id, endedAt ?? daemon.now().getTime());
    const dir = daemon.hostAt?.dataDir;
    if (p.spool !== undefined && dir !== undefined) dropTurnEnd(join(turnSpoolDir(dir), p.spool));
  }
  // A prompt the window showed is over once its turn is: Codex's shared server may have restarted
  // and never said so, and a Claude Code permission hook can end without clearing its need. A
  // background subagent's prompt can outlive the main turn, so it stays.
  if (row.deliveryTier !== "acp") {
    let cleared = false;
    if (row.cli === "codex") {
      for (const w of ["approval", "question"] as const) {
        cleared = dropNeeds(daemon, row.id, observedNeedId(row.cli, w)) > 0 || cleared;
      }
    }
    for (const n of needsOf(daemon, row.id)) {
      if (n.kind !== "permission" || isSubagentNeedId(n.id)) continue;
      // A replayed end may come after a restart forgot the next turn's start: keep what came later.
      if (endedAt !== undefined && Date.parse(n.since) > endedAt) continue;
      cleared = dropNeeds(daemon, row.id, n.id, "cancelled") > 0 || cleared;
    }
    if (cleared) emitSession(daemon, row.id, "updated");
  }
  keepAnswer(daemon, row, p);
  postFailedWake(daemon, row, p, [...(daemon.woken.get(p.sessionId) ?? [])]);
  const d = endTurn(daemon, row, p, () => postFinished(daemon, row, p));
  stopOrphanedHelpers(daemon);
  return d;
}

function endTurn(
  daemon: Daemon,
  row: SessionRow,
  p: IpcParams<"turn.end">,
  onFinished: () => SessionId | undefined,
): TurnDelivery {
  if (p.interrupted) {
    // What a wake handed over stays with the CLI until the person continues: keep it as woken,
    // counted unread now. The session is idle and is not woken again until a turn starts.
    markInterrupted(daemon, p.sessionId);
    return continueWith(daemon, row, false, true, RESPONSE_BUDGET_BYTES, undefined, onFinished);
  }
  settleHeld(daemon, p.sessionId, daemon.woken.get(p.sessionId) ?? []);
  // The turn that carried the delivered messages is over: the agent was shown them.
  markRead(daemon, p.sessionId);
  daemon.woken.delete(p.sessionId);
  clearInterrupted(daemon, p.sessionId);
  // A session waiting on a question stays that way; only a busy turn ends.
  if (row.status === "waiting_on_question") return continueWith(daemon, row, false, false);
  return continueWith(
    daemon,
    row,
    p.allowContinue,
    true,
    RESPONSE_BUDGET_BYTES,
    p.maxChars,
    onFinished,
  );
}

/**
 * An idle-wake listener asks for work. The newest listener of a session wins: an older one gets
 * `superseded` and stops. A busy session is not woken; its messages wait for the end of the turn.
 */
export function turnWake(daemon: Daemon, conn: Conn, p: IpcParams<"turn.wake">) {
  const row = requireOnline(daemon, p.sessionId);
  // The session moved to another conversation: this listener serves the old one and stops.
  if (p.nativeId !== undefined && row.nativeId !== undefined && p.nativeId !== row.nativeId) {
    return { messages: [], remaining: daemon.store.unreadCount(row.id), superseded: true };
  }
  const known = daemon.listeners.get(row.id);
  if (known?.retired.includes(p.listenerId)) {
    return { messages: [], remaining: daemon.store.unreadCount(row.id), superseded: true };
  }
  const wasConnected = listenerConnected(daemon, row.id);
  if (known?.current !== p.listenerId) {
    const retired = known ? [...known.retired, known.current].slice(-RETIRED_LISTENERS_MAX) : [];
    daemon.listeners.set(row.id, { current: p.listenerId, retired, conn });
    daemon.listenerSince.set(row.id, daemon.now().getTime());
    // Tell the replaced listener, which waits for events of this session, to ask again and stop.
    if (known) {
      emit(
        daemon,
        { event: "session.updated", data: { session: view(daemon, row), change: "updated" } },
        row.id,
      );
    }
  } else {
    known.conn = conn;
  }
  // A listener asks: whatever made its wake's route stale is over.
  daemon.wakeIssues.delete(row.id);
  // The session became wakeable: other devices see the new tier.
  if (!wasConnected) daemon.relay?.sessionsChanged();
  // A message from the person starts every count over, the quick-wake stop included.
  const waiting = autoCandidates(daemon.store.entries(row.id, { states: ["queued"] }), row.id);
  if (
    row.status === "idle" &&
    waiting.some((e) => e.message.from === OWNER_SESSION_ID && e.message.kind !== "system")
  ) {
    personTyped(daemon, row.id);
  }
  // Conveno stopped waking it after quick wakes in a row: messages wait for the person's prompt.
  const mayWake = row.status === "idle" && mayQuickWake(daemon, row.id, row.cli);
  const d = continueWith(daemon, row, mayWake, false, RESPONSE_BUDGET_BYTES, p.maxChars);
  if (d.messages.length === 0) return { ...d, superseded: false };
  markWoken(daemon, row.id, d.messages);
  const since = daemon.listenerSince.get(row.id) ?? daemon.now().getTime();
  const notice = countQuickWake(daemon, row.id, row.cli, since);
  return { ...d, messages: notice ? [...d.messages, notice] : d.messages, superseded: false };
}
