import { RpcErrorCode, type SessionId } from "@conveno/protocol";
import { ConvenoError } from "./errors.js";
import type { NamedSession } from "./naming.js";

/** A `system` message the daemon should deliver as a result of an orchestrator change. */
export interface SystemNotice {
  to: SessionId;
  event: "orchestrator.granted" | "orchestrator.revoked";
  detail: string;
}

export interface ClaimResult {
  orchestrator: SessionId;
  /** The previous holder (present, away or offline), or null. */
  previous: SessionId | null;
  notices: SystemNotice[];
}

/**
 * The current holder, whether it is present, away or offline: the lead is an assignment, not a
 * presence. Only an unknown or retired holder counts as nobody.
 */
export function effectiveHolder(
  holder: SessionId | null,
  sessions: readonly NamedSession[],
): NamedSession | null {
  if (holder === null) return null;
  const s = sessions.find((x) => x.id === holder);
  return s && s.retired !== true ? s : null;
}

/** Where the lead is: here, away, offline (window closed), or none. */
export function leadPresence(
  holder: SessionId | null,
  sessions: readonly NamedSession[],
): "here" | "away" | "offline" | "none" {
  const h = effectiveHolder(holder, sessions);
  if (!h) return "none";
  if (h.status === "offline") return "offline";
  return h.awaySince !== undefined ? "away" : "here";
}

/**
 * `orchestrate`: the claimer takes the role from the current holder. Exactly one holder
 * exists afterwards. Claiming while already holding is a no-op with no notices.
 */
export function claimOrchestrator(
  holder: SessionId | null,
  claimer: SessionId,
  sessions: readonly NamedSession[],
): ClaimResult {
  const me = sessions.find((s) => s.id === claimer);
  // The person may make an away or closed session the lead: the assignment waits for it.
  if (!me || me.retired === true) {
    throw new ConvenoError(RpcErrorCode.NotFound, "This session is not registered or has ended.");
  }
  const prev = effectiveHolder(holder, sessions);
  if (prev?.id === claimer) return { orchestrator: claimer, previous: null, notices: [] };
  const notices: SystemNotice[] = [
    {
      to: claimer,
      event: "orchestrator.granted",
      detail: prev
        ? `You are now the lead session (the orchestrator). ${prev.name} was the lead before you.`
        : "You are now the lead session (the orchestrator).",
    },
  ];
  if (prev) {
    notices.push({
      to: prev.id,
      event: "orchestrator.revoked",
      detail: `${me.name} took the lead role (orchestrator) from you.`,
    });
  }
  return { orchestrator: claimer, previous: prev?.id ?? null, notices };
}

/** `conveno lead --clear`: nobody is the lead afterwards. The holder is told. */
export function clearOrchestrator(
  holder: SessionId | null,
  sessions: readonly NamedSession[],
): { previous: SessionId | null; notices: SystemNotice[] } {
  const prev = effectiveHolder(holder, sessions);
  if (!prev) return { previous: null, notices: [] };
  return {
    previous: prev.id,
    notices: [
      {
        to: prev.id,
        event: "orchestrator.revoked",
        detail:
          "You are no longer the lead session (the orchestrator). No session is the lead now.",
      },
    ],
  };
}
