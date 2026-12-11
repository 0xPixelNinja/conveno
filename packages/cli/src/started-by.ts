import type { Session } from "@conveno/protocol";

type Starter = Pick<Session, "helper" | "startedBy" | "startedByName">;

/**
 * How a session says who started it. A helper always says it ("started by you" when the person
 * did). A session in a window says it only when another session started it. `short` leaves out
 * "started", for a narrow table.
 */
export function startedByLabel(s: Starter, short = false): string | undefined {
  const who = s.startedByName ?? (s.startedBy ? "another session" : undefined);
  const by = short ? "by" : "started by";
  if (s.helper) return `helper · ${by} ${who ?? "you"}`;
  if (who) return `${by} ${who}`;
  return undefined;
}
