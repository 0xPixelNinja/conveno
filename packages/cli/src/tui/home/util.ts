/** Small helpers the home screens share. No Ink or React in here. */
import { AccountError, type AccountErrorCode, ConvenoError } from "@conveno/core";
import type { ErrorReason, RelayState, Session } from "@conveno/protocol";
import type { AppState, CliCheck, HealthItem } from "../contract.js";
import { sessionLabel, toolName } from "../names.js";
import { needsText, wakeStopText } from "../needs.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * `12:04` for today, `yesterday 12:04` for the day before, `Dec 2 12:04` for older ones, in the
 * local time zone.
 */
export function clock(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  if (diff === 0) return hm;
  if (diff === 1) return `yesterday ${hm}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
}

/** What the app says for each stable reason a daemon error carries. */
export const REASON_TEXT: Record<ErrorReason, string> = {
  already_paired: "This computer is already linked. Open Other computers to add another one.",
  list_conflict: "Your computers' lists don't match. Open Other computers to sort it out.",
  device_not_in_list:
    "This computer isn't on your list any more. Open Other computers to link it again.",
  list_reset: "Your list of computers was cleared. Open Other computers to link them again.",
  no_such_device: "That computer isn't on your list. Open Other computers to see them.",
  relay_offline: "Your other computers can't be reached right now. Try again in a moment.",
  computer_offline: "That computer is offline, so the message wasn't sent.",
  device_removed:
    "This computer was removed from your linked computers. Open Other computers to start over.",
  signed_out: "Sign in again on this computer. Open Other computers to sign in.",
  device_limit: "Free links 2 computers. Pro links as many as you like.",
  name_locked:
    "Its name can't change while it's linked. To rename it, remove it on another computer, start over here, rename it, then link again.",
  session_offline: "That session's window is closed. Its messages are kept until it opens again.",
  session_gone: "That session isn't here any more.",
  session_ended: "That session has ended.",
  box_lost: "Conveno restarted, so that answer wasn't used. The question is still open.",
};

/** What the app says for each account error that tells the person to sign in. */
export const ACCOUNT_TEXT: Partial<Record<AccountErrorCode, string>> = {
  not_logged_in: "You're not signed in. Sign in from Other computers.",
  session_expired: "You were signed out. Sign in again from Other computers.",
};

/** Why the link to other computers is off, by relay state, in the app's words. */
export const RELAY_TEXT: Partial<Record<RelayState, string>> = {
  logged_out: "You're not signed in. Sign in from Other computers.",
  unpaired: "This computer isn't linked yet. Open Other computers to link it.",
  device_limit: "Free links 2 computers. Pro links as many as you like.",
  upgrade_required: "Conveno needs an update to keep using your other computers.",
};

/** The relay's state in plain words, or its own detail when the app has nothing to add. */
export function relayReason(state: RelayState, detail?: string): string | undefined {
  return RELAY_TEXT[state] ?? detail;
}

/** The reason an action failed. Known reasons and codes get the app's wording, others their own. */
export function reasonOf(e: unknown, fallback = "That did not work."): string {
  if (e instanceof ConvenoError && e.reason) return REASON_TEXT[e.reason];
  if (e instanceof AccountError && ACCOUNT_TEXT[e.code]) return ACCOUNT_TEXT[e.code] as string;
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const line = text.split("\n")[0]?.trim();
  return line ? line : fallback;
}

/** How long the lead is away or closed before the banner shows. */
export const LEAD_AWAY_MS = 120_000;

/** The session's window is closed (only the lead stays on the map then). */
export const isClosed = (s: Pick<Session, "status">): boolean => s.status === "offline";

/** The session missed its heartbeats and has not come back; its window may still be open. */
export const isAway = (s: Pick<Session, "status" | "awaySince">): boolean =>
  !isClosed(s) && s.awaySince !== undefined;

/** The session is away or closed: dimmed on the map. */
export const isGone = (s: Pick<Session, "status" | "awaySince">): boolean =>
  isClosed(s) || isAway(s);

/** "lead, away" or "lead, closed" for the lead that is not here; plain "lead" otherwise. */
export function leadBadge(s: Pick<Session, "status" | "awaySince">): string {
  return isClosed(s) ? "lead, closed" : isAway(s) ? "lead, away" : "lead";
}

/**
 * What the banner says when a limit stopped a session: who, why, and how to go on. Plain words;
 * the reason is the limit (`hourly`) or a long back and forth (`chain`).
 */
export function limitBannerText(
  s: Pick<Session, "wakeStopped" | "deliveryTier" | "name" | "cli" | "id" | "variant">,
  all: readonly Session[],
): string {
  const who = sessionLabel(s, all);
  const why =
    s.wakeStopped?.reason === "hourly"
      ? "it used up its automatic turns this hour"
      : "it and the others answered each other many times with nobody typing";
  const go =
    s.deliveryTier === "acp" ? "Send it a message to go on" : "Type in its window to go on";
  return `${who} stopped waking itself: ${why}. ${go}, or raise the limit in Settings.`;
}

/** Since when the lead is not here, in epoch milliseconds. */
export function awayFor(
  s: Pick<Session, "status" | "awaySince" | "lastSeenAt">,
): number | undefined {
  if (!isGone(s)) return undefined;
  const t = Date.parse(s.awaySince ?? s.lastSeenAt);
  return Number.isNaN(t) ? undefined : t;
}

/**
 * "codex-api leads now. 3 helpers, 2 open tasks, 1 question and 2 unread reports moved to it."
 * Parts that are zero are left out.
 */
export function swapText(swap: {
  name: string;
  helpers: number;
  messages: number;
  tasks?: number;
  needs?: number;
}): string {
  const one = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;
  const parts = [
    ...(swap.helpers > 0 ? [one(swap.helpers, "helper", "helpers")] : []),
    ...((swap.tasks ?? 0) > 0 ? [one(swap.tasks ?? 0, "open task", "open tasks")] : []),
    ...((swap.needs ?? 0) > 0 ? [one(swap.needs ?? 0, "question", "questions")] : []),
    ...(swap.messages > 0
      ? [`${swap.messages} unread ${swap.messages === 1 ? "report" : "reports"}`]
      : []),
  ];
  const lead = `${swap.name} leads now.`;
  if (parts.length === 0) return lead;
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `${lead} ${list} moved to it.`;
}

/**
 * The state of a session in one or two words: working, idle, waking up, when you type, waiting for
 * you. A message waits for "waking up" only when something can wake the session; one that cannot
 * (`wakeable` false, such as a window nothing listens in yet) gets it the next time you type in it.
 */
export function stateWord(
  s: Pick<Session, "status" | "unreadCount" | "unreadQuiet" | "wakeable" | "needsYou"> &
    Partial<Pick<Session, "awaitsFirstMessage">>,
): string {
  if (s.status === "busy") return "working";
  if (s.status === "waiting_on_question" || (s.needsYou?.length ?? 0) > 0) return "waiting for you";
  // Messages sent "record only" wake no one: they are only unread.
  if ((s.unreadCount ?? 0) - (s.unreadQuiet ?? 0) <= 0) return "idle";
  if (s.awaitsFirstMessage) return "waits for its first message";
  return s.wakeable === false ? "when you type" : "waking up";
}

/** The session is waiting for you: a question, or a tool call it needs permission for. */
export function needsYou(s: Pick<Session, "status" | "statusText" | "needsYou">): boolean {
  return (
    (s.needsYou?.length ?? 0) > 0 ||
    s.status === "waiting_on_question" ||
    /^waiting for (permission|you)/i.test(s.statusText ?? "")
  );
}

/** A tool call of this session was denied. */
export function wasDenied(s: Pick<Session, "statusText">): boolean {
  return /^denied\b/i.test(s.statusText ?? "");
}

/**
 * What the STATE column says: the session's own status text when it has one ("waiting for
 * permission: pnpm test", "denied: rm -rf dist", "working · reviewing api/auth"), else the state
 * word, with the unread count while a message waits.
 */
export function stateText(
  s: Pick<
    Session,
    | "status"
    | "statusText"
    | "unreadCount"
    | "unreadQuiet"
    | "wakeable"
    | "needsYou"
    | "wakeStopped"
  > &
    Partial<Pick<Session, "deliveryTier" | "awaySince" | "awaitsFirstMessage">>,
  now: number = Date.now(),
): string {
  if (s.needsYou && s.needsYou.length > 0) return needsText(s.needsYou);
  if (isClosed(s)) return "closed";
  const since = s.awaySince ? Date.parse(s.awaySince) : Number.NaN;
  if (!Number.isNaN(since)) return `away since ${clock(since, now)}`;
  if (s.wakeStopped && s.status !== "busy")
    return wakeStopText(s.wakeStopped.reason, s.deliveryTier);
  const word = stateWord(s);
  const text = s.statusText?.trim() ?? "";
  if (needsYou(s) || wasDenied(s)) return text || word;
  const unread = s.unreadCount ?? 0;
  const tail = unread > 0 && s.status !== "busy" ? ` · ${unread} unread` : "";
  if (!text || text === word) return `${word}${tail}`;
  return `${word} · ${text}${tail}`;
}

export interface Problem {
  fixId: string;
  label: string;
}

/** The connected tools that need a quick fix, from the setup checks. */
export function problemsOf(setup: AppState["setup"]): Problem[] {
  if (!setup) return [];
  const out: Problem[] = [];
  for (const h of setup.health as HealthItem[]) {
    if (!h.fixId) continue;
    const cli = h.fixId.split(":")[1] ?? "";
    const check = (setup.clis as CliCheck[]).find((c) => c.cli === cli);
    if (check?.chosen === false) continue;
    out.push({ fixId: h.fixId, label: check?.label ?? toolName(cli) });
  }
  return out;
}

/** "Codex needs a quick fix. Press f." */
export function problemLine(problems: readonly Problem[]): string {
  const [a, b] = problems;
  if (!a) return "";
  if (!b) return `${a.label} needs a quick fix. Press f.`;
  if (problems.length === 2) return `${a.label} and ${b.label} need a quick fix. Press f.`;
  return `${problems.length} tools need a quick fix. Press f.`;
}
