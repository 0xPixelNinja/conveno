import { z } from "zod";

export const JSONRPC_VERSION = "2.0";

/** JSON-RPC 2.0 error codes: standard range plus Conveno codes in the implementation-defined range. */
export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  Unauthorized: -32001,
  NotFound: -32002,
  PermissionRequired: -32003,
  LimitExceeded: -32004,
  VersionMismatch: -32005,
  Conflict: -32006,
} as const;
export type RpcErrorCode = (typeof RpcErrorCode)[keyof typeof RpcErrorCode];

/**
 * Stable reasons a daemon error can carry in `error.data.reason`, next to its RPC code. The message
 * stays command-style for the CLI; an app maps the reason to its own wording.
 */
export const ERROR_REASONS = [
  "already_paired",
  "list_conflict",
  "device_not_in_list",
  "list_reset",
  "no_such_device",
  /** Several computers in the list have the name given: the message lists their ids. */
  "ambiguous_name",
  "relay_offline",
  /** The other computer is not connected to the relay right now. */
  "computer_offline",
  /** This device was removed from the device list; it can start over as a new device. */
  "device_removed",
  /** Not signed in, or the login cannot be used on this device any more. */
  "signed_out",
  /** The device is in a device list, so its name cannot change. */
  "name_locked",
  /** The account's plan links no more computers than it has now. */
  "device_limit",
  /** The relay refused the message: the free plan's envelopes for the UTC day are used up. */
  "daily_limit",
  /** The session missed its heartbeats and its host process is gone; it can be resumed. */
  "session_offline",
  /** The daemon has no session with that id (removed, pruned, or merged into another). */
  "session_gone",
  /** The session ended for good (a Codex SessionEnd, an ACP host that exited). */
  "session_ended",
  /**
   * The daemon does not know that question box (it restarted, or the window's connection to it
   * did), though the question is still open: show it again.
   */
  "box_lost",
] as const;
export type ErrorReason = (typeof ERROR_REASONS)[number];
export const isErrorReason = (v: unknown): v is ErrorReason =>
  typeof v === "string" && (ERROR_REASONS as readonly string[]).includes(v);

export const RpcId = z.union([z.string().min(1), z.number().int()]);
export type RpcId = z.infer<typeof RpcId>;

export const RpcErrorObject = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type RpcErrorObject = z.infer<typeof RpcErrorObject>;

export const RpcRequestEnvelope = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  id: RpcId,
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type RpcRequestEnvelope = z.infer<typeof RpcRequestEnvelope>;

export const RpcNotificationEnvelope = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const RpcSuccessResponse = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  id: RpcId,
  result: z.unknown(),
});
export const RpcErrorResponse = z.object({
  jsonrpc: z.literal(JSONRPC_VERSION),
  id: RpcId.nullable(),
  error: RpcErrorObject,
});
export const RpcResponse = z.union([RpcSuccessResponse, RpcErrorResponse]);
export type RpcResponse = z.infer<typeof RpcResponse>;

export function makeRequest(id: RpcId, method: string, params?: Record<string, unknown>) {
  return params === undefined
    ? { jsonrpc: JSONRPC_VERSION, id, method }
    : { jsonrpc: JSONRPC_VERSION, id, method, params };
}

export function makeResult(id: RpcId, result: unknown) {
  return { jsonrpc: JSONRPC_VERSION, id, result };
}

export function makeError(id: RpcId | null, code: number, message: string, data?: unknown) {
  const error: RpcErrorObject = data === undefined ? { code, message } : { code, message, data };
  return { jsonrpc: JSONRPC_VERSION, id, error };
}
