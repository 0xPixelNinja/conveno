import { isLeadAlias, RpcErrorCode, SessionId } from "@conveno/protocol";
import {
  ConvenoError,
  endedRecipientMessage,
  NO_ORCHESTRATOR_MESSAGE,
  unknownRecipientMessage,
} from "./errors.js";
import { isOnline } from "./liveness.js";
import type { NamedSession } from "./naming.js";
import { effectiveHolder } from "./orchestrator.js";

/** Is the session here right now (not away, not offline)? */
export const isPresent = (s: Pick<NamedSession, "status" | "awaySince">): boolean =>
  isOnline(s) && s.awaySince === undefined;

/** How a recipient is doing: messages to an away or offline one are kept for it. */
export function presenceOf(
  s: Pick<NamedSession, "status" | "awaySince">,
): "here" | "away" | "offline" {
  if (!isOnline(s)) return "offline";
  return s.awaySince === undefined ? "here" : "away";
}

/**
 * Resolve a recipient (`lead`, `orchestrator`, session id or session name) to a session. Away and
 * offline sessions are recipients too: their mail is kept until they are back. Only a session that
 * ended for good, or none, is an error. A name used by several sessions means the present one,
 * else the newest. `sessions` is oldest first.
 */
export function resolveRecipient(
  to: string,
  sessions: readonly NamedSession[],
  holder: SessionId | null,
): NamedSession {
  if (isLeadAlias(to)) {
    const h = effectiveHolder(holder, sessions);
    if (!h) throw new ConvenoError(RpcErrorCode.NotFound, NO_ORCHESTRATOR_MESSAGE);
    return h;
  }
  const byId = SessionId.safeParse(to).success ? sessions.find((s) => s.id === to) : undefined;
  if (byId) {
    if (byId.retired === true) {
      throw new ConvenoError(RpcErrorCode.NotFound, endedRecipientMessage(byId.name));
    }
    return byId;
  }
  const named = sessions.filter((s) => s.name === to);
  const live = named.filter((s) => s.retired !== true);
  const found = live.find(isPresent) ?? live.find(isOnline) ?? live[live.length - 1];
  if (found) return found;
  if (named.length > 0) throw new ConvenoError(RpcErrorCode.NotFound, endedRecipientMessage(to));
  throw new ConvenoError(RpcErrorCode.NotFound, unknownRecipientMessage(to));
}
