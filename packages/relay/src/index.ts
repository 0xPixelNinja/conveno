/**
 * The Conveno relay: a Worker in front of one Durable Object per account. `GET /v1/connect`
 * verifies the access token and hands the WebSocket to the account's room (PROTOCOL.md section 6).
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { type AuthEnv, bearerToken, verifyAccessToken } from "./auth.js";
import {
  ACCOUNT_HEADER,
  type AccountHooks,
  DELETE_PATH,
  DEVICE_HEADER,
  EPOCH_HEADER,
  EPOCH_PATH,
  EXPIRY_HEADER,
  ISSUED_HEADER,
  MAX_DEVICES_HEADER,
  PLAN_HEADER,
  RESET_PATH,
} from "./room.js";

export { AccountRoom } from "./room.js";

export interface Env extends AuthEnv {
  ACCOUNT_ROOM: DurableObjectNamespace;
  /** Optional service binding that receives revocation reports. */
  ACCOUNT?: AccountHooks;
}

/**
 * Admin calls for the account service. A named entrypoint is reachable only through a service
 * binding, not from the internet.
 */
export class AccountAdmin extends WorkerEntrypoint<Env> {
  /**
   * Reset devices: the room forgets the device list, queues and key bindings, disconnects every
   * device, and refuses tokens with `rep` below `epoch` or issued no later than the reset's
   * second. Returns the time of the reset (Unix ms).
   */
  async resetAccount(accountId: string, epoch: number): Promise<number> {
    if (typeof accountId !== "string" || !accountId) throw new TypeError("accountId is required");
    if (!Number.isSafeInteger(epoch) || epoch < 1) throw new TypeError("epoch is required");
    const stub = this.env.ACCOUNT_ROOM.get(this.env.ACCOUNT_ROOM.idFromName(accountId));
    const res = await stub.fetch(
      new Request(`https://room${RESET_PATH}`, {
        method: "POST",
        headers: { [EPOCH_HEADER]: String(epoch) },
      }),
    );
    if (!res.ok) throw new Error(`the account room answered ${res.status}`);
    return ((await res.json()) as { resetAt: number }).resetAt;
  }

  /** Refuse tokens with `rep` below `epoch` and close connections opened with one. */
  async raiseEpoch(accountId: string, epoch: number): Promise<void> {
    if (typeof accountId !== "string" || !accountId) throw new TypeError("accountId is required");
    if (!Number.isSafeInteger(epoch) || epoch < 1) throw new TypeError("epoch is required");
    const stub = this.env.ACCOUNT_ROOM.get(this.env.ACCOUNT_ROOM.idFromName(accountId));
    const res = await stub.fetch(
      new Request(`https://room${EPOCH_PATH}`, {
        method: "POST",
        headers: { [EPOCH_HEADER]: String(epoch) },
      }),
    );
    if (!res.ok) throw new Error(`the account room answered ${res.status}`);
  }

  /**
   * Delete everything the room holds and close every connection. A marker refuses later
   * connections, since older tokens are still valid until they expire.
   */
  async deleteAccount(accountId: string): Promise<void> {
    if (typeof accountId !== "string" || !accountId) throw new TypeError("accountId is required");
    const stub = this.env.ACCOUNT_ROOM.get(this.env.ACCOUNT_ROOM.idFromName(accountId));
    const res = await stub.fetch(new Request(`https://room${DELETE_PATH}`, { method: "POST" }));
    if (!res.ok) throw new Error(`the account room answered ${res.status}`);
  }
}

function fail(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return new Response("ok");
    if (url.pathname !== "/v1/connect") return fail(404, "not_found", "Not found.");
    if (req.method !== "GET") return fail(405, "method_not_allowed", "Use GET.");
    const token = bearerToken(req);
    if (!token) {
      return fail(401, "unauthorized", "Send the account access token as a Bearer token.");
    }
    const auth = await verifyAccessToken(token, env);
    if (!auth.ok) return fail(auth.status, auth.code, auth.message);
    // Checked after the token, so a client whose upgrade failed can repeat the request without
    // the upgrade and learn why: 401/403 with a code, or 426 when the token is fine.
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return fail(426, "upgrade_required", "Connect with a WebSocket upgrade.");
    }
    // The room gets only the verified claims, nothing else from the client request.
    const headers = new Headers({
      Upgrade: "websocket",
      [ACCOUNT_HEADER]: auth.accountId,
      [DEVICE_HEADER]: auth.deviceId,
      [EXPIRY_HEADER]: String(auth.expiresAt),
      [ISSUED_HEADER]: String(auth.issuedAt),
      [EPOCH_HEADER]: String(auth.epoch),
      [MAX_DEVICES_HEADER]: String(auth.maxDevices),
      [PLAN_HEADER]: auth.plan,
    });
    const stub = env.ACCOUNT_ROOM.get(env.ACCOUNT_ROOM.idFromName(auth.accountId));
    return stub.fetch(new Request("https://room/connect", { headers }));
  },
} satisfies ExportedHandler<Env>;
