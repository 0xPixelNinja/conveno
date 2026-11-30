/**
 * The Conveno relay: a Cloudflare Worker in front of one Durable Object per account.
 *
 * `GET /v1/connect` with `Authorization: Bearer <access token>` and a WebSocket upgrade. The
 * Worker verifies the token (see auth.ts and README.md) and hands the connection to the account's
 * Durable Object, which speaks the relay frames of PROTOCOL.md section 7.
 */
import { type AuthEnv, bearerToken, verifyAccessToken } from "./auth.js";
import { ACCOUNT_HEADER, DEVICE_HEADER, EXPIRY_HEADER } from "./room.js";

export { AccountRoom } from "./room.js";

export interface Env extends AuthEnv {
  ACCOUNT_ROOM: DurableObjectNamespace;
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
    // The Durable Object gets the verified account id, device id and token expiry, and nothing
    // else from the client request.
    const headers = new Headers({
      Upgrade: "websocket",
      [ACCOUNT_HEADER]: auth.accountId,
      [DEVICE_HEADER]: auth.deviceId,
      [EXPIRY_HEADER]: String(auth.expiresAt),
    });
    const stub = env.ACCOUNT_ROOM.get(env.ACCOUNT_ROOM.idFromName(auth.accountId));
    return stub.fetch(new Request("https://room/connect", { headers }));
  },
} satisfies ExportedHandler<Env>;
