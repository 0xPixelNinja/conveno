/**
 * The Conveno relay: a Cloudflare Worker in front of one Durable Object per account.
 *
 * `GET /v1/connect` with `Authorization: Bearer <access token>` and a WebSocket upgrade. The
 * Worker verifies the token (see auth.ts and README.md) and hands the connection to the account's
 * Durable Object, which speaks the relay frames of PROTOCOL.md section 6.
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
  RESET_PATH,
} from "./room.js";

export { AccountRoom } from "./room.js";

export interface Env extends AuthEnv {
  ACCOUNT_ROOM: DurableObjectNamespace;
  /** The account service's RelayHooks entrypoint (a service binding, see wrangler.jsonc). */
  ACCOUNT?: AccountHooks;
}

/**
 * The relay's internal entrypoint for the account service. A named entrypoint is reachable only
 * through a service binding to it, never from the internet:
 * https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
 */
export class AccountAdmin extends WorkerEntrypoint<Env> {
  /**
   * The owner's "reset devices": the account's room forgets its device list, revocations, queues
   * and key bindings, disconnects every device, and from then on refuses access tokens whose
   * relay epoch (`rep`) is below `epoch`, or that were issued no later than the second of the
   * reset. The account service calls this only after a fresh sign-in, once it has ended the other
   * sessions and counted the reset in the epoch.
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
    // The room's time of the reset (Unix ms): the account service ignores revocation reports for
    // lists stored before it.
    return ((await res.json()) as { resetAt: number }).resetAt;
  }

  /**
   * The owner deleted a passkey, which may have signed someone in: refuse tokens with a relay
   * epoch below `epoch` and close the connections opened with one. Never lowers the epoch.
   */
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
   * The account was deleted (on the account page or by the inactive-account rule): the room
   * closes every connection, deletes everything it holds for the account, and keeps only a
   * marker that refuses any later connection (tokens issued before the deletion last 15 minutes).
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
    // The Durable Object gets the verified account id, device id and token times, and nothing
    // else from the client request.
    const headers = new Headers({
      Upgrade: "websocket",
      [ACCOUNT_HEADER]: auth.accountId,
      [DEVICE_HEADER]: auth.deviceId,
      [EXPIRY_HEADER]: String(auth.expiresAt),
      [ISSUED_HEADER]: String(auth.issuedAt),
      [EPOCH_HEADER]: String(auth.epoch),
    });
    const stub = env.ACCOUNT_ROOM.get(env.ACCOUNT_ROOM.idFromName(auth.accountId));
    return stub.fetch(new Request("https://room/connect", { headers }));
  },
} satisfies ExportedHandler<Env>;
