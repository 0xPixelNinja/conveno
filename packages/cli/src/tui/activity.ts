/**
 * The activity list: what happened between sessions, in plain words. It reads the daemon's events
 * and the sessions as they were just before each event. No Ink or React in here.
 */
import type { EventPayload, Session } from "@conveno/protocol";
import type { ActivityEntry, MessageEvent } from "./contract.js";
import { sessionLabel, toolName } from "./names.js";

export const ACTIVITY_MAX = 50;
/** A session that starts working this soon after a message reached it "woke up". */
export const WAKE_MS = 10_000;
const LINE_MAX = 200;

/** The first line of a text, trimmed and cut. */
export function firstLine(text: string): string {
  const line = (text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "").trim();
  return [...line].length > LINE_MAX ? `${[...line].slice(0, LINE_MAX - 1).join("")}…` : line;
}

export interface ActivityResult {
  entries: ActivityEntry[];
  message?: MessageEvent;
}

export interface ActivityTracker {
  /** Call before the event is applied to the session list. `before` is that list. */
  handle(e: EventPayload, before: readonly Session[], now: number): ActivityResult;
}

export function createActivityTracker(): ActivityTracker {
  let seq = 0;
  const received = new Map<string, number>();
  const entry = (at: number, text: string): ActivityEntry => ({ id: ++seq, at, text });

  return {
    handle(e, before, now) {
      switch (e.event) {
        case "message.received": {
          const m = e.data.message;
          if (m.kind === "system") return { entries: [] };
          const sender = before.find((s) => s.id === m.from);
          const lead = before.find((s) => s.isOrchestrator);
          let target: Session | undefined;
          let toLabel: string;
          if (m.to === "you") toLabel = "you";
          else {
            target =
              m.to === "lead" || m.to === "orchestrator"
                ? lead
                : before.find((s) => s.id === m.to || s.name === m.to);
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
          const line = firstLine(said);
          if (target) received.set(target.id, now);
          const message: MessageEvent = {
            id: m.id,
            from: sender?.id ?? (m.fromName === "you" ? "you" : m.from),
            ...(target ? { to: target.id } : {}),
            at: now,
          };
          return {
            entries: [entry(now, `${fromLabel} → ${toLabel}${line ? ` "${line}"` : ""}`)],
            message,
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
              return { entries: [entry(now, `${sessionLabel(s, before)} woke up`)] };
            }
          }
          return { entries: [] };
        }
        case "orchestrator.changed": {
          const id = e.data.orchestrator;
          if (!id || id === e.data.previous) return { entries: [] };
          const who = before.find((s) => s.id === id);
          return {
            entries: who ? [entry(now, `${sessionLabel(who, before)} is now in charge`)] : [],
          };
        }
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
