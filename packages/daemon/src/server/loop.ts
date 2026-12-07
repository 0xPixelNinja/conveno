import type { CliKind, Message } from "@conveno/protocol";
import { newMessageId } from "@conveno/protocol";
import type { Daemon } from "./context.js";
import { DAEMON_SENDER_ID } from "./context.js";
import { emitSession } from "./events.js";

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
}

/** Conveno stopped waking `id` by itself. Shown on the session until a turn starts. */
export function stopWaking(daemon: Daemon, id: string, reason: WakeStopReason): void {
  if (daemon.wakeStopped.get(id)?.reason === reason) return;
  daemon.wakeStopped.set(id, { reason, since: daemon.iso() });
  emitSession(daemon, id, "updated");
}

/** Waking works again (a hand-over happened). Returns whether anything changed. */
export function resumeWaking(daemon: Daemon, id: string): boolean {
  return daemon.wakeStopped.delete(id);
}

/** The person typed a prompt: every count starts over. */
export function personTyped(daemon: Daemon, id: string): void {
  daemon.quickWakes.delete(id);
  daemon.wakeStopped.delete(id);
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
