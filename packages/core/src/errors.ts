import type { ErrorReason, RpcErrorCode } from "@conveno/protocol";

/** A rule violation that maps directly onto a JSON-RPC error the daemon can return. */
export class ConvenoError extends Error {
  readonly code: RpcErrorCode;
  /** A stable reason an app can show in its own words. The message is for the CLI. */
  readonly reason?: ErrorReason;

  constructor(code: RpcErrorCode, message: string, reason?: ErrorReason) {
    super(message);
    this.name = "ConvenoError";
    this.code = code;
    if (reason) this.reason = reason;
  }
}

export const unknownRecipientMessage = (to: string): string =>
  `No session named "${to}". Run list_sessions to see who is available.`;

export const offlineRecipientMessage = (name: string): string =>
  `Session "${name}" is offline. Run list_sessions to see who is available.`;

export const endedRecipientMessage = (name: string): string =>
  `Session "${name}" has ended. Run list_sessions to see who is available.`;

export const NO_ORCHESTRATOR_MESSAGE =
  "No session holds the orchestrator role. Run orchestrate in the session you want to use.";

export const tooManyUnreadMessage = (name: string, max: number): string =>
  `Session "${name}" has too many unread messages (${max}). Wait for it to read some, or send to another session.`;
