/**
 * The activity list: what happened between sessions, in plain words. It reads the daemon's events
 * and the sessions as they were just before each event. No Ink or React in here.
 */
import {
  deliveryWords,
  type EventPayload,
  OWNER_SESSION_ID,
  type RecentMessage,
  type Session,
  sanitizeLine,
} from "@conveno/protocol";
import type { ActivityEntry, MessageEvent } from "./contract.js";
import { sessionLabel, toolName } from "./names.js";

export const ACTIVITY_MAX = 50;
/** A session that starts working this soon after a message reached it "woke up". */
export const WAKE_MS = 10_000;
const LINE_MAX = 200;

/** The first line of a text, as one plain line (no control characters), trimmed and cut. */
export function firstLine(text: string): string {
  const line = sanitizeLine(text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "");
  return [...line].length > LINE_MAX ? `${[...line].slice(0, LINE_MAX - 1).join("")}…` : line;
}

/** A helper's finished note puts its answer after the "finished:" line: show the answer's start. */
function startOfAnswer(text: string): string {
  const [head = "", ...rest] = text.split(/\r?\n/);
  const first = rest.find((l) => l.trim() !== "");
  return /^\S+ finished:(.* What it wrote:)?$/.test(head) && first !== undefined
    ? `${head} ${first}`
    : text;
}

interface ActivityResult {
  entries: ActivityEntry[];
  /**
   * Ids of earlier entries that turned out wrong and go: a "woke up" for a message that was held,
   * or the "held" line of a message that then got through.
   */
  retract?: number[];
  message?: MessageEvent;
}

export interface ActivityTracker {
  /** Call before the event is applied to the session list. `before` is that list. */
  handle(e: EventPayload, before: readonly Session[], now: number): ActivityResult;
  /** Lines for messages sent before the app opened (`message.recent`), in the order given. */
  history(messages: readonly RecentMessage[], sessions: readonly Session[]): ActivityEntry[];
}

export function createActivityTracker(): ActivityTracker {
  let seq = 0;
  const received = new Map<string, number>();
  /** Messages that were held, with their line, so the later "delivered" replaces it. */
  const held = new Map<string, number | undefined>();
  /** Messages a session got that no "woke up" line has claimed yet, by session. */
  const unclaimed = new Map<string, string[]>();
  /** The "woke up" line each message started, so a held or refused one can take it back. */
  const wokeLine = new Map<string, number>();
  const entry = (at: number, text: string): ActivityEntry => ({ id: ++seq, at, text });

  const line = (from: string, to: string, said: string): string => {
    const l = firstLine(startOfAnswer(said));
    return `${from} → ${to}${l ? ` "${l}"` : ""}`;
  };

  return {
    history(messages, sessions) {
      return messages.flatMap((m) => {
        const sender = sessions.find((s) => s.id === m.from);
        const target = sessions.find((s) => s.id === m.to);
        const from = sender
          ? sessionLabel(sender, sessions)
          : m.fromCli
            ? toolName(m.fromCli)
            : (m.fromName ?? "Someone");
        const to = target ? sessionLabel(target, sessions) : m.toCli ? toolName(m.toCli) : m.toName;
        const at = Number.isNaN(Date.parse(m.createdAt)) ? 0 : Date.parse(m.createdAt);
        const said = entry(at, line(from, to, m.text));
        if (!m.refused) return [said];
        return [said, entry(at, `${from} → ${to}: ${deliveryWords("refused", m.detail)}`)];
      });
    },
    handle(e, before, now) {
      switch (e.event) {
        case "message.received": {
          const m = e.data.message;
          if (m.kind === "system") return { entries: [] };
          const sender = before.find((s) => s.id === m.from);
          let target: Session | undefined;
          let toLabel: string;
          if (m.to === "you") toLabel = "you";
          else {
            target = before.find((s) => s.id === m.to || s.name === m.to);
            toLabel = target ? sessionLabel(target, before) : m.to;
          }
          const fromLabel = sender
            ? sessionLabel(sender, before)
            : m.fromName === "you"
              ? "you"
              : m.fromCli
                ? toolName(m.fromCli)
                : (m.fromName ?? "Someone");
          const said = m.kind === "text" ? m.body.text : m.body.goal;
          if (target) {
            received.set(target.id, now);
            unclaimed.set(target.id, [...(unclaimed.get(target.id) ?? []), m.id].slice(-20));
          }
          const message: MessageEvent = {
            id: m.id,
            from: sender?.id ?? (m.fromName === "you" ? "you" : m.from),
            ...(target ? { to: target.id } : {}),
            at: now,
          };
          return {
            entries: [entry(now, line(fromLabel, toLabel, said))],
            message,
          };
        }
        case "message.state": {
          const { id, from, to, state, detail } = e.data;
          // Held, refused and not sure are always worth a line. A plain "delivered" is only news
          // when the message was waiting.
          const retract: number[] = [];
          if (state === "held" || state === "refused") {
            const line = wokeLine.get(id);
            if (line !== undefined) {
              retract.push(line);
              wokeLine.delete(id);
            }
          }
          const wasHeld = state === "delivered" && held.has(id);
          if (wasHeld) {
            const line = held.get(id);
            held.delete(id);
            if (line !== undefined) retract.push(line);
          }
          const worthy = state === "held" || state === "refused" || state === "unknown" || wasHeld;
          if (!worthy) return { entries: [], ...(retract.length > 0 ? { retract } : {}) };
          const sender = from === OWNER_SESSION_ID ? undefined : before.find((x) => x.id === from);
          const target = before.find((x) => x.id === to);
          if (!target || (!sender && from !== OWNER_SESSION_ID)) {
            return { entries: [], ...(retract.length > 0 ? { retract } : {}) };
          }
          const fromLabel = sender ? sessionLabel(sender, before) : "you";
          const who = `${fromLabel} → ${sessionLabel(target, before)}`;
          const said = entry(now, `${who}: ${deliveryWords(state, detail)}`);
          if (state === "held") {
            const earlier = held.get(id);
            if (earlier !== undefined) retract.push(earlier);
            held.set(id, said.id);
            // Old messages whose line is long gone need not be kept.
            for (const k of [...held.keys()].slice(0, Math.max(0, held.size - 100))) held.delete(k);
          }
          return {
            entries: [said],
            ...(retract.length > 0 ? { retract } : {}),
          };
        }
        case "session.updated": {
          const s = e.data.session;
          const prev = before.find((x) => x.id === s.id);
          const gone =
            e.data.change === "unregistered" ||
            e.data.change === "offline" ||
            s.status === "offline";
          if (gone) {
            received.delete(s.id);
            unclaimed.delete(s.id);
            return { entries: prev ? [entry(now, `${sessionLabel(prev, before)} left`)] : [] };
          }
          if (e.data.change === "registered") {
            if (prev) return { entries: [] };
            return { entries: [entry(now, `${sessionLabel(s, [...before, s])} joined`)] };
          }
          if (prev?.status === "idle" && s.status === "busy") {
            const at = received.get(s.id);
            received.delete(s.id);
            if (at !== undefined && now - at <= WAKE_MS) {
              const line = entry(now, `${sessionLabel(s, before)} woke up`);
              for (const id of unclaimed.get(s.id) ?? []) wokeLine.set(id, line.id);
              unclaimed.delete(s.id);
              // Old messages whose line is long gone need not be kept.
              for (const k of [...wokeLine.keys()].slice(0, Math.max(0, wokeLine.size - 100))) {
                wokeLine.delete(k);
              }
              return { entries: [line] };
            }
          }
          return { entries: [] };
        }
        default:
          return { entries: [] };
      }
    },
  };
}

/** Append to the list and keep the last 50. */
export function appendActivity(list: ActivityEntry[], add: ActivityEntry[]): ActivityEntry[] {
  if (add.length === 0) return list;
  const next = [...list, ...add];
  return next.length > ACTIVITY_MAX ? next.slice(next.length - ACTIVITY_MAX) : next;
}
