import type { Message, SessionId } from "@conveno/protocol";
import type { MailboxEntry } from "./mailbox.js";
import { pendingForInjection } from "./mailbox.js";
import type { Settings } from "./settings.js";

/**
 * Waking is always on. The loop guard has two limits.
 *
 * - Per session (`limit` in `windowMs`): no more than `limit` automatic turns in any rolling
 *   window. Old runs fall out of the window by themselves, so there is nothing to resume.
 * - Per chain (`chain`): every queued message carries its hops, the number of automatic turns
 *   behind it with no person in between. A session never continues with a message of `chain` hops
 *   or more, so sessions answering each other stop after `chain` rounds, however many of them take
 *   part. A turn the user types resets the chain. A chain is never above `limit`, unless it is no limit.
 *
 * Messages held back this way stay queued and arrive with the next prompt; the session shows why
 * (`Session.wakeStopped`).
 *
 * Conveno's own bookkeeping notices (`WAKING_NOTICES`: a helper finished, a helper needs the
 * person) are not hops and not automatic turns: they never count toward either limit and are never
 * held back by one.
 *
 * Why 300 an hour and chains of 100: limits must never stop real lead and helper work. A lead with
 * a handful of busy helpers is woken by each of their replies. A loop between agents is still
 * caught by the chain limit whatever the hourly limit is, so the hourly limit only bounds cost:
 * 300 is five automatic turns a minute, sustained. When a limit does stop a session, the lead and
 * the sender get a plain notice (`pausedNotice`).
 */
export interface AutoLimits {
  limit: number;
  windowMs: number;
  /** Longest chain of automatic turns. Absent: same as `limit`. */
  chain?: number;
}

/** 300 automatic turns per rolling hour, and chains of at most 100 automatic turns. */
export const DEFAULT_AUTO_LIMITS: Required<AutoLimits> = {
  limit: 300,
  windowMs: 60 * 60_000,
  chain: 100,
};

/** The chain limit in force: `chain`, never above `limit`; a chain of "no limit" is none whatever the hourly limit. */
export const chainLimitOf = (l: AutoLimits): number =>
  l.chain === Number.POSITIVE_INFINITY ? l.chain : Math.min(l.chain ?? l.limit, l.limit);

/**
 * The limits in force: what `CONVENO_AUTO_LIMIT`, `CONVENO_AUTO_WINDOW_MINUTES` and
 * `CONVENO_AUTO_CHAIN` say, else the user's choice in settings (`autoTurnsPerHour`, `autoHops`;
 * `0` is no limit), else the defaults.
 */
export function autoLimitsOf(
  env: Readonly<Record<string, string | undefined>>,
  settings: Pick<Settings, "autoTurnsPerHour" | "autoHops">,
): AutoLimits {
  const fromEnv = autoLimitsFromEnv(env);
  const has = (v: string | undefined): boolean => v !== undefined && /^\s*[1-9]\d*\s*$/.test(v);
  const saved = (n: number | undefined): number | undefined =>
    n === undefined ? undefined : n === 0 ? Number.POSITIVE_INFINITY : n;
  return {
    ...fromEnv,
    limit: has(env.CONVENO_AUTO_LIMIT)
      ? fromEnv.limit
      : (saved(settings.autoTurnsPerHour) ?? fromEnv.limit),
    chain: has(env.CONVENO_AUTO_CHAIN)
      ? (fromEnv.chain as number)
      : (saved(settings.autoHops) ?? (fromEnv.chain as number)),
  };
}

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

/** The part of a queued entry the limits look at. `message` is absent in plain hop counts. */
export type CountedEntry = Pick<MailboxEntry, "hops"> & { message?: Pick<Message, "kind"> };

/** A daemon notice: bookkeeping, not work. Not counted as a hop or a turn. */
const isNotice = (e: CountedEntry): boolean => e.message?.kind === "system";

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
  candidates: readonly CountedEntry[],
  nowMs: number,
  limits: AutoLimits,
): AutoDecision {
  if (candidates.length === 0) return { continue: false, reason: "nothing" };
  const recent = state.runs.filter((t) => nowMs - Date.parse(t) < limits.windowMs);
  // Only Conveno's own notices: not a hop and not an automatic turn.
  if (candidates.every(isNotice)) return { continue: true, runs: recent };
  candidates = candidates.filter((c) => !isNotice(c));
  const chain = chainLimitOf(limits);
  if (candidates.some((c) => (c.hops ?? 0) >= chain)) {
    return { continue: false, reason: "limit", which: "chain" };
  }
  if (recent.length >= limits.limit) return { continue: false, reason: "limit", which: "hourly" };
  return { continue: true, runs: [...recent, new Date(nowMs).toISOString()] };
}

/**
 * Daemon notices that may wake a session: a helper started waiting on the person, a helper the
 * session asked about finished, a session was paused by a limit. Not the lead role coming or going
 * (`orchestrator.granted` / `orchestrator.revoked`): a new window is woken before its first prompt,
 * so that notice would start a turn nobody typed. It shows with the next turn.
 */
export const WAKING_NOTICES: ReadonlySet<string> = new Set([
  "helper.note",
  "needs.you",
  "session.done",
  "session.paused",
]);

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

/**
 * Hops of the automatic turn that starts with these entries: one more than the most behind any
 * message. A notice adds no hop but keeps the hops it carries (a `session.paused` or `session.done`
 * notice carries its chain's), so a turn a notice started still counts toward the chain.
 */
export const turnHops = (entries: readonly CountedEntry[]): number =>
  entries.reduce((max, e) => Math.max(max, (e.hops ?? 0) + (isNotice(e) ? 0 : 1)), 0);

/**
 * The plain notice sent to the lead and the sender when a limit stops `name`. `which` is the limit
 * that was hit.
 */
export function pausedNotice(name: string, which: "hourly" | "chain", limits: AutoLimits): string {
  if (which === "chain") {
    const times = chainLimitOf(limits);
    return `${name} paused: it and the others answered each other ${times} times with nobody typing. Messages to it wait, the lead's too. Only the user can start it again: they type in its window or write to it in Conveno.`;
  }
  return `${name} paused: it woke itself ${limits.limit} times this hour. Messages to it wait, the lead's too. It goes on when the hour allows it, or at once when the user types in its window or writes to it in Conveno.`;
}

/**
 * Is this message a task from the lead? The daemon stamps `fromLead` at send time, so a task stays
 * a task after the lead changed, and the old lead's later messages are not tasks. A message without
 * the stamp (older, or from another computer) is a task when it is from the current lead.
 */
export const isOrchestratorTask = (m: Message, orchestrator: SessionId | null): boolean =>
  m.kind !== "system" && (m.fromLead ?? (orchestrator !== null && m.from === orchestrator));
