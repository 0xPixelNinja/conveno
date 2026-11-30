import type { AutoPauseReason, Message, SessionId } from "@conveno/protocol";
import type { MailboxEntry } from "./mailbox.js";
import { pendingForInjection } from "./mailbox.js";

/**
 * The two limits on auto mode.
 *
 * - The safety brake: at most `brakeLimit` automatic turns per session in any `brakeWindowMs`.
 *   One more pauses auto mode ("paused by limit") until the owner or the orchestrator resumes it.
 *   A session can carry its own limit.
 * - The loop guard: every message carries the number of automatic turns behind it with no person
 *   in between (its hops). A session never continues with a message of `maxHops` or more; auto
 *   mode pauses ("paused by loop guard") until the owner resumes it or a person types a prompt in
 *   that session. Two sessions answering each other add one hop per answer and stop there.
 */
export interface AutoLimits {
  brakeLimit: number;
  brakeWindowMs: number;
  maxHops: number;
}

/** 20 automatic turns per rolling hour; a chain of 10 automatic turns with no person in between. */
export const DEFAULT_AUTO_LIMITS: AutoLimits = {
  brakeLimit: 20,
  brakeWindowMs: 60 * 60_000,
  maxHops: 10,
};

/**
 * Read `CONVENO_AUTO_LIMIT` (turns per window), `CONVENO_AUTO_WINDOW_MINUTES` and
 * `CONVENO_AUTO_MAX_HOPS`. Anything missing or not a positive integer keeps the default.
 */
export function autoLimitsFromEnv(env: Readonly<Record<string, string | undefined>>): AutoLimits {
  const int = (v: string | undefined): number | undefined => {
    if (v === undefined || !/^\d+$/.test(v.trim())) return undefined;
    const n = Number(v.trim());
    return n > 0 ? n : undefined;
  };
  const minutes = int(env.CONVENO_AUTO_WINDOW_MINUTES);
  return {
    brakeLimit: int(env.CONVENO_AUTO_LIMIT) ?? DEFAULT_AUTO_LIMITS.brakeLimit,
    brakeWindowMs: minutes !== undefined ? minutes * 60_000 : DEFAULT_AUTO_LIMITS.brakeWindowMs,
    maxHops: int(env.CONVENO_AUTO_MAX_HOPS) ?? DEFAULT_AUTO_LIMITS.maxHops,
  };
}

export interface AutoState {
  auto: boolean;
  /** Set while auto mode is paused. */
  pausedBy?: AutoPauseReason;
  /** ISO times of recent automatic turns, oldest first. */
  runs: string[];
  /** The session's own brake limit, if it has one. */
  limit?: number;
}

export type AutoDecision =
  | { continue: true; runs: string[] }
  | { continue: false; reason: "off" | "paused" | "nothing"; pause?: undefined }
  /** This call tripped the brake or the loop guard: pause auto mode for this reason. */
  | { continue: false; reason: "pause"; pause: AutoPauseReason };

/**
 * Should a session continue automatically with `candidates` waiting? Pure: the caller stores the
 * new `runs` or the pause. The loop guard is checked first, so a ping-pong is named as such even
 * when it also runs into the brake.
 */
export function decideAutoContinue(
  state: AutoState,
  candidates: readonly Pick<MailboxEntry, "hops">[],
  nowMs: number,
  limits: AutoLimits,
): AutoDecision {
  if (!state.auto) return { continue: false, reason: "off" };
  if (state.pausedBy !== undefined) return { continue: false, reason: "paused" };
  if (candidates.length === 0) return { continue: false, reason: "nothing" };
  if (candidates.some((c) => (c.hops ?? 0) >= limits.maxHops)) {
    return { continue: false, reason: "pause", pause: "loop" };
  }
  const recent = state.runs.filter((t) => nowMs - Date.parse(t) < limits.brakeWindowMs);
  if (recent.length >= (state.limit ?? limits.brakeLimit)) {
    return { continue: false, reason: "pause", pause: "limit" };
  }
  return { continue: true, runs: [...recent, new Date(nowMs).toISOString()] };
}

/**
 * Queued entries that may start an automatic turn: not sent by the session itself (a session never
 * wakes itself) and not daemon notices. Everything else stays queued for the next turn the user
 * starts.
 */
export function autoCandidates(entries: readonly MailboxEntry[], self: SessionId): MailboxEntry[] {
  return pendingForInjection(entries).filter(
    (e) => e.message.from !== self && e.message.kind !== "system",
  );
}

/** Hops of the automatic turn that starts with these entries: one more than the most behind any of them. */
export const turnHops = (entries: readonly Pick<MailboxEntry, "hops">[]): number =>
  entries.reduce((max, e) => Math.max(max, e.hops ?? 0), 0) + 1;

/** Is this message a task from the current orchestrator? */
export const isOrchestratorTask = (m: Message, orchestrator: SessionId | null): boolean =>
  orchestrator !== null && m.from === orchestrator && m.kind !== "system";

/** How a pause reads for people: in `conveno status`, list_sessions and the notice to the session. */
export const pauseLabel = (reason: AutoPauseReason): string =>
  reason === "limit" ? "paused by limit" : "paused by loop guard";
