/**
 * The activity list: what happened between sessions, in plain words. It reads the daemon's events
 * and the sessions as they were just before each event. No Ink or React in here.
 */
import {
  type EventPayload,
  type RecentMessage,
  type Session,
  sanitizeLine,
} from "@conveno/protocol";
import type { ActivityEntry, ActivityMessage, MessageEvent } from "./contract.js";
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

export interface ActivityResult {
  entries: ActivityEntry[];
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
  const entry = (at: number, text: string, msg?: ActivityMessage): ActivityEntry => ({
    id: ++seq,
    at,
    text,
    ...(msg ? { msg } : {}),
  });

  /** The line and the structured ends of a message. */
  const said = (
    at: number,
    ends: { from?: string | undefined; to?: string | undefined },
    fromLabel: string,
    toLabel: string,
    text: string,
  ): ActivityEntry => {
    const l = firstLine(text);
    return entry(at, `${fromLabel} → ${toLabel}${l ? ` "${l}"` : ""}`, {
      ...(ends.from ? { from: ends.from } : {}),
      ...(ends.to ? { to: ends.to } : {}),
      fromLabel,
      toLabel,
      said: l,
    });
  };

  return {
    history(messages, sessions) {
      return messages.map((m) => {
        const sender = sessions.find((s) => s.id === m.from);
        const target = sessions.find((s) => s.id === m.to);
        const from = sender
          ? sessionLabel(sender, sessions)
          : m.fromCli
            ? toolName(m.fromCli)
            : (m.fromName ?? "Someone");
        const to = target ? sessionLabel(target, sessions) : m.toCli ? toolName(m.toCli) : m.toName;
        const at = Date.parse(m.createdAt);
        return said(
          Number.isNaN(at) ? 0 : at,
          { from: sender?.id, to: target?.id },
          from,
          to,
          m.text,
        );
      });
    },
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
          const text = m.kind === "text" ? m.body.text : m.body.goal;
          if (target) received.set(target.id, now);
          const message: MessageEvent = {
            id: m.id,
            from: sender?.id ?? (m.fromName === "you" ? "you" : m.from),
            ...(target ? { to: target.id } : {}),
            at: now,
          };
          return {
            entries: [said(now, { from: sender?.id, to: target?.id }, fromLabel, toLabel, text)],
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
