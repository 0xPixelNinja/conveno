import type { Message, SessionId } from "@conveno/protocol";
import type { MailboxEntry } from "./mailbox.js";
import { pendingForInjection } from "./mailbox.js";

/**
 * Waking is always on. The loop guard has two limits.
 *
 * - Per session (`limit` in `windowMs`): no more than `limit` automatic turns in any rolling
 *   window. Old runs fall out of the window by themselves, so there is nothing to resume.
 * - Per chain (`chain`): every queued message carries its hops, the number of automatic turns
 *   behind it with no person in between. A session never continues with a message of `chain` hops
 *   or more, so sessions answering each other stop after `chain` rounds, however many of them take
 *   part. A turn the user types resets the chain. `chain` is never above `limit`.
 *
 * Messages held back this way stay queued and arrive with the next prompt; the session shows why
 * (`Session.wakeStopped`).
 *
 * Why 60 an hour and chains of 20: a lead with a handful of busy helpers is woken by each of their
 * replies, so 20 an hour (the old limit) stopped real teams before lunch. A loop between agents is
 * caught by the chain limit after 20 rounds whatever the hourly limit is, so the hourly limit only
 * has to bound cost: 60 is about one automatic turn a minute, sustained.
 */
export interface AutoLimits {
  limit: number;
  windowMs: number;
  /** Longest chain of automatic turns. Absent: same as `limit`. */
  chain?: number;
}

/** 60 automatic turns per rolling hour, and chains of at most 20 automatic turns. */
export const DEFAULT_AUTO_LIMITS: Required<AutoLimits> = {
  limit: 60,
  windowMs: 60 * 60_000,
  chain: 20,
};

/** The chain limit in force: `chain`, never above `limit`. */
export const chainLimitOf = (l: AutoLimits): number => Math.min(l.chain ?? l.limit, l.limit);

/**
 * Read `CONVENO_AUTO_LIMIT` (automatic turns per window), `CONVENO_AUTO_WINDOW_MINUTES` and
 * `CONVENO_AUTO_CHAIN` (longest chain). Anything missing or not a positive integer keeps the
 * default. A `CONVENO_AUTO_LIMIT` below the default chain also shortens the chain.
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
    chain: int(env.CONVENO_AUTO_CHAIN) ?? DEFAULT_AUTO_LIMITS.chain,
  };
}

export interface AutoState {
  /** ISO times of recent automatic turns, oldest first. */
  runs: string[];
}

export type AutoDecision =
  | { continue: true; runs: string[] }
  | { continue: false; reason: "nothing" }
  | { continue: false; reason: "limit"; which: "hourly" | "chain" };

/**
 * Should a session continue automatically with `candidates` waiting? Pure: the caller stores the
 * new `runs`.
 */
export function decideAutoContinue(
  state: AutoState,
  candidates: readonly Pick<MailboxEntry, "hops">[],
  nowMs: number,
  limits: AutoLimits,
): AutoDecision {
  if (candidates.length === 0) return { continue: false, reason: "nothing" };
  const recent = state.runs.filter((t) => nowMs - Date.parse(t) < limits.windowMs);
  const chain = chainLimitOf(limits);
  if (candidates.some((c) => (c.hops ?? 0) >= chain)) {
    return { continue: false, reason: "limit", which: "chain" };
  }
  if (recent.length >= limits.limit) return { continue: false, reason: "limit", which: "hourly" };
  return { continue: true, runs: [...recent, new Date(nowMs).toISOString()] };
}

/**
 * Daemon notices that may wake a session: a helper started waiting on the person, a helper the
 * session asked about finished.
 */
export const WAKING_NOTICES: ReadonlySet<string> = new Set(["needs.you", "session.done"]);

/**
 * Queued entries that may start an automatic turn: not sent by the session itself (a session never
 * wakes itself), not sent "record only" (`quiet`), and no daemon notices except `WAKING_NOTICES`.
 * Everything else stays queued until the next turn the person starts, or a hook shows it mid-turn.
 */
export function autoCandidates(entries: readonly MailboxEntry[], self: SessionId): MailboxEntry[] {
  return pendingForInjection(entries).filter((e) => {
    const m = e.message;
    if (m.from === self || m.quiet === true) return false;
    return m.kind !== "system" || WAKING_NOTICES.has(m.body.event);
  });
}

/** Hops of the automatic turn that starts with these entries: one more than the most behind any of them. */
export const turnHops = (entries: readonly Pick<MailboxEntry, "hops">[]): number =>
  entries.reduce((max, e) => Math.max(max, e.hops ?? 0), 0) + 1;

/** Is this message a task from the current orchestrator? */
export const isOrchestratorTask = (m: Message, orchestrator: SessionId | null): boolean =>
  orchestrator !== null && m.from === orchestrator && m.kind !== "system";
