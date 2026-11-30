import type { AutoPauseReason, Message, SessionId } from "@conveno/protocol";
import type { MailboxEntry } from "./mailbox.js";
import { pendingForInjection } from "./mailbox.js";

/**
 * The one limit on auto mode: at most `limit` automatic turns, counted two ways.
 *
 * - Per session: no more than `limit` automatic turns in any rolling `windowMs`.
 * - Per chain: every queued message carries its hops, the number of automatic turns behind it with
 *   no person in between. A session never continues with a message of `limit` hops or more, so
 *   sessions answering each other stop after `limit` rounds, however many of them take part.
 *
 * Either one pauses auto mode ("paused by limit") until the owner resumes it, or the orchestrator
 * does (once per window per session). A session can carry its own limit.
 */
export interface AutoLimits {
  limit: number;
  windowMs: number;
}

/** 20 automatic turns per rolling hour, and chains of at most 20 automatic turns. */
export const DEFAULT_AUTO_LIMITS: AutoLimits = {
  limit: 20,
  windowMs: 60 * 60_000,
};

/**
 * Read `CONVENO_AUTO_LIMIT` (automatic turns) and `CONVENO_AUTO_WINDOW_MINUTES`. Anything missing or
 * not a positive integer keeps the default.
 */
export function autoLimitsFromEnv(env: Readonly<Record<string, string | undefined>>): AutoLimits {
  const int = (v: string | undefined): number | undefined => {
    if (v === undefined || !/^\d+$/.test(v.trim())) return undefined;
    const n = Number(v.trim());
    return n > 0 ? n : undefined;
  };
  const minutes = int(env.CONVENO_AUTO_WINDOW_MINUTES);
  return {
    limit: int(env.CONVENO_AUTO_LIMIT) ?? DEFAULT_AUTO_LIMITS.limit,
    windowMs: minutes !== undefined ? minutes * 60_000 : DEFAULT_AUTO_LIMITS.windowMs,
  };
}

export interface AutoState {
  auto: boolean;
  /** Set while auto mode is paused. */
  pausedBy?: AutoPauseReason;
  /** ISO times of recent automatic turns, oldest first. */
  runs: string[];
  /** The session's own limit, if it has one. */
  limit?: number;
}

export type AutoDecision =
  | { continue: true; runs: string[] }
  | { continue: false; reason: "off" | "paused" | "nothing"; pause?: undefined }
  /** This call reached the limit: pause auto mode. */
  | { continue: false; reason: "pause"; pause: AutoPauseReason };

/**
 * Should a session continue automatically with `candidates` waiting? Pure: the caller stores the
 * new `runs` or the pause.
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
  const limit = state.limit ?? limits.limit;
  const recent = state.runs.filter((t) => nowMs - Date.parse(t) < limits.windowMs);
  if (recent.length >= limit || candidates.some((c) => (c.hops ?? 0) >= limit)) {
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
export const pauseLabel = (_reason: AutoPauseReason): string => "paused by limit";
