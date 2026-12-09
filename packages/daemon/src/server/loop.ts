import { chainLimitOf, pausedNotice } from "@conveno/core";
import type { CliKind, Message, SessionId } from "@conveno/protocol";
import { newMessageId } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Daemon } from "./context.js";
import { DAEMON_SENDER_ID } from "./context.js";
import { emitMessage, emitSession } from "./events.js";
import { openStarterOf } from "./needs.js";

export type WakeStopReason = "quick_wakes" | "chain" | "hourly";

/**
 * Quick idle wakes a CLI takes in a row before it stops taking them by itself. Claude Code
 * (2.1.333+) holds a background hook's wake once more than 8 quick ones came in a row
 * (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`, default 8). A wake is quick when its hook ran under 2 s; a
 * slower one starts the count over, and a prompt the person types clears it. Conveno stops one
 * short of that, at 7, so its last wake can still say so, instead of Claude Code silently holding
 * the next one.
 */
export const QUICK_WAKE_CAP: Partial<Record<CliKind, number>> = { claude: 7 };
/** A wake handed over this long after its listener first asked was certainly not quick. */
export const QUICK_WAKE_MS = 2_000;

/** The session left: its counts go. */
export function forgetLoop(daemon: Daemon, id: string): void {
  daemon.wakeStopped.delete(id);
  daemon.quickWakes.delete(id);
  daemon.listenerSince.delete(id);
  daemon.turnEndTaken.delete(id);
  daemon.pausedAtChain.delete(id);
}

/** Conveno stopped waking `id` by itself. Shown on the session until a turn starts. */
export function stopWaking(
  daemon: Daemon,
  id: string,
  reason: WakeStopReason,
  senders: readonly SessionId[] = [],
  /** Hops of the chain that hit the limit: the notice carries them. */
  hops = 0,
): void {
  if (daemon.wakeStopped.get(id)?.reason === reason) return;
  daemon.wakeStopped.set(id, { reason, since: daemon.iso() });
  if (reason === "chain") daemon.pausedAtChain.set(id, chainLimitOf(daemon.autoLimits));
  emitSession(daemon, id, "updated");
  if (reason !== "quick_wakes") notifyPaused(daemon, id, reason, senders, hops);
}

/**
 * Tell whoever sent what is now held back, and a paused helper's starter, that a limit paused `id`: one plain
 * notice that wakes them, so the person hears of it. Sent once per stop. The notice carries the
 * chain's hops: a turn it starts goes on counting, so what that turn sends is held as well.
 */
function notifyPaused(
  daemon: Daemon,
  id: string,
  which: "hourly" | "chain",
  senders: readonly SessionId[],
  hops: number,
): void {
  const row = daemon.store.getSession(id as SessionId);
  if (!row) return;
  const detail = pausedNotice(row.name, which, daemon.autoLimits);
  const to = new Set<string>([...senders]);
  // A paused helper's starter is told too. Never the paused session itself: it cannot be woken. The
  // person hears of that on Conveno's screen (the banner).
  const starter = openStarterOf(daemon, row);
  if (starter !== undefined) to.add(starter);
  to.delete(id);
  const at = daemon.iso();
  for (const target of to) {
    const t = daemon.store.getSession(target as SessionId);
    if (!t || t.status === "offline") continue;
    const m = {
      id: newMessageId(),
      from: DAEMON_SENDER_ID,
      to: target,
      kind: "system",
      body: { event: "session.paused", detail },
      urgent: false,
      createdAt: at,
    } as Message;
    daemon.store.insertMessage(m, t.id, at, hops);
    emitMessage(daemon, m, t.id);
  }
}

/** Waking works again (a hand-over happened). Returns whether anything changed. */
export function resumeWaking(daemon: Daemon, id: string): boolean {
  daemon.pausedAtChain.delete(id);
  return daemon.wakeStopped.delete(id);
}

/**
 * A back-and-forth pause holds `id`: nothing but the person's messages is handed over. A higher
 * limit (or none) chosen in settings since the pause lifts it, as the banner says.
 */
export function chainHeld(daemon: Daemon, id: string): boolean {
  if (daemon.wakeStopped.get(id)?.reason !== "chain") return false;
  return (
    chainLimitOf(daemon.autoLimits) <= (daemon.pausedAtChain.get(id) ?? Number.POSITIVE_INFINITY)
  );
}

/**
 * What holds a message to `row` back from starting a turn now: a back-and-forth pause (or a message
 * that is itself at the back-and-forth limit, `hops` behind it), or an hourly limit while the hour
 * is full. Undefined when the message would start a turn on its own.
 */
export function pausedNow(
  daemon: Daemon,
  row: SessionRow,
  hops = 0,
): "chain" | "hourly" | undefined {
  if (chainHeld(daemon, row.id) || hops >= chainLimitOf(daemon.autoLimits)) return "chain";
  const now = daemon.now().getTime();
  const recent = row.autoRuns.filter((t) => now - Date.parse(t) < daemon.autoLimits.windowMs);
  return recent.length >= daemon.autoLimits.limit ? "hourly" : undefined;
}

/**
 * The person typed a prompt: every count starts over, the hops of what the session still holds
 * from an earlier chain too, so a new chain never resumes the old count.
 */
export function personTyped(daemon: Daemon, id: string): void {
  daemon.quickWakes.delete(id);
  daemon.wakeStopped.delete(id);
  daemon.pausedAtChain.delete(id);
  daemon.store.resetQueuedHops(id);
  // The hourly count starts over too: a typed turn lifts an hourly pause for good, not for one turn.
  daemon.store.updateSession(id, { autoRuns: [] });
}

/**
 * Before an idle wake of a CLI with a quick-wake cap: may it be handed over? False when Conveno
 * already stopped waking it for quick wakes.
 */
export function mayQuickWake(daemon: Daemon, id: string, cli: CliKind): boolean {
  if (QUICK_WAKE_CAP[cli] === undefined) return true;
  return daemon.wakeStopped.get(id)?.reason !== "quick_wakes";
}

/**
 * An idle wake was handed over. Counts it, and returns the notice to add to it when it is the last
 * one allowed in a row (Conveno then stops waking the session until the person types).
 */
export function countQuickWake(
  daemon: Daemon,
  id: string,
  cli: CliKind,
  askedSinceMs: number,
): Message | undefined {
  const cap = QUICK_WAKE_CAP[cli];
  if (cap === undefined) return undefined;
  const quick = daemon.now().getTime() - askedSinceMs < QUICK_WAKE_MS;
  const n = quick ? (daemon.quickWakes.get(id) ?? 0) + 1 : 0;
  daemon.quickWakes.set(id, n);
  if (n < cap) return undefined;
  stopWaking(daemon, id, "quick_wakes");
  return {
    id: newMessageId(),
    from: DAEMON_SENDER_ID,
    to: id,
    kind: "system",
    body: {
      event: "wake.stopped",
      detail: `Conveno woke this session ${n} times in a row, so it stops here until the user types in this window. Messages that arrive meanwhile wait for their next prompt. Tell the user if work is waiting.`,
    },
    urgent: false,
    createdAt: daemon.iso(),
  } as Message;
}
