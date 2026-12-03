/** Small helpers the home screens share. No Ink or React in here. */
import { type Session, sanitizeLine } from "@conveno/protocol";
import type { ActivityEntry, AppState, CliCheck, HealthItem } from "../contract.js";
import { shortName, toolName } from "../names.js";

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

/** The reason an action failed, in the words it came with. */
export function reasonOf(e: unknown, fallback = "That did not work."): string {
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const line = text.split("\n")[0]?.trim();
  return line ? line : fallback;
}

/**
 * The state of a session in one or two words: working, idle, waking up, on next prompt, waiting for
 * you. A message waits for "waking up" only when something can wake the session; one that cannot
 * (`wakeable` false, such as a window nothing listens in yet) gets it at its next prompt.
 */
export function stateWord(s: Pick<Session, "status" | "unreadCount" | "wakeable">): string {
  if (s.status === "busy") return "working";
  if (s.status === "waiting_on_question") return "waiting for you";
  if ((s.unreadCount ?? 0) === 0) return "idle";
  return s.wakeable === false ? "on next prompt" : "waking up";
}

/** The session is waiting for you: a question, or a tool call it needs permission for. */
export function needsYou(s: Pick<Session, "status" | "statusText">): boolean {
  return (
    s.status === "waiting_on_question" || /^waiting for (permission|you)/i.test(s.statusText ?? "")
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
  s: Pick<Session, "status" | "statusText" | "unreadCount" | "wakeable">,
): string {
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

/**
 * The quiet second line of a session's row: its latest message, `→ api-fix "run the tests"  12:05`
 * for one it sent or `← boss "…"  12:04` for one it got, else its status text. Undefined when
 * there is nothing to say. One plain line; the caller cuts it to the row.
 */
export function lastLine(
  s: Pick<Session, "id" | "statusText">,
  activity: readonly ActivityEntry[],
  sessions: readonly Pick<Session, "id" | "name">[],
  opts: { ascii?: boolean; now?: number } = {},
): string | undefined {
  const name = (id: string | undefined, label: string): string => {
    const o = id ? sessions.find((x) => x.id === id) : undefined;
    return o ? shortName(o.name) : label;
  };
  for (let i = activity.length - 1; i >= 0; i--) {
    const e = activity[i] as ActivityEntry;
    const m = e.msg;
    if (!m || (m.from !== s.id && m.to !== s.id)) continue;
    const sent = m.from === s.id;
    const arrow = sent ? (opts.ascii ? "->" : "→") : opts.ascii ? "<-" : "←";
    const who = sent ? name(m.to, m.toLabel) : name(m.from, m.fromLabel);
    const said = m.said ? ` "${sanitizeLine(m.said)}"` : "";
    return `${arrow} ${sanitizeLine(who)}${said}  ${clock(e.at, opts.now)}`;
  }
  const text = sanitizeLine(s.statusText ?? "").trim();
  return text || undefined;
}
