/** Small helpers the home screens share. No Ink or React in here. */
import type { Session } from "@conveno/protocol";
import type { AppState, CliCheck, HealthItem } from "../contract.js";
import { toolName } from "../names.js";

/** `12:04`, in the local time zone. */
export function clock(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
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

/** What a card says on its last line: the state, and the computer for a remote session. */
export function stateLine(s: Session): string {
  const word = stateWord(s);
  if (!s.remote) return word;
  return `on ${s.deviceName ?? "another computer"} · ${word}`;
}

/** The lead first, then the rest: this computer's before other computers', oldest first. */
export function orderSessions(sessions: readonly Session[]): { lead?: Session; others: Session[] } {
  const lead = sessions.find((s) => s.isOrchestrator);
  const others = sessions
    .filter((s) => s !== lead)
    .sort(
      (a, b) =>
        Number(Boolean(a.remote)) - Number(Boolean(b.remote)) ||
        a.startedAt.localeCompare(b.startedAt) ||
        a.name.localeCompare(b.name),
    );
  return lead ? { lead, others } : { others };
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
