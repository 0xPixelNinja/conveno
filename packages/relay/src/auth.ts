import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from "jose";

/**
 * Access-token verification. The token is a JWT issued by the account service and checked
 * against its JSON Web Key Set (RFC 7517, RFC 7519). The contract is in README.md.
 */
export interface AuthEnv {
  ACCOUNT_JWKS_URL?: string;
  ACCOUNT_ISSUER?: string;
  ACCOUNT_AUDIENCE?: string;
}

export const DEFAULT_JWKS_URL = "https://api.conveno.dev/api/auth/jwks";
export const DEFAULT_ISSUER = "https://api.conveno.dev";
/** The account service's `aud` for access tokens (PROTOCOL.md section 8). */
export const DEFAULT_AUDIENCE = "conveno";

/**
 * The one algorithm the account service signs with (PROTOCOL.md section 8). Pinning it rules out
 * `none`, HMAC and algorithm confusion (RFC 8725 sections 2.1 and 3.1).
 */
export const ACCEPTED_ALGS = ["EdDSA"];
/**
 * Access tokens carry no `typ` (Better Auth's JWT plugin sets only `alg` and `kid`), or `JWT`
 * (RFC 7519 section 5.1). Any other type is another kind of token signed with the same key, such
 * as Better Auth's session cookie cache (`better-auth.session-cache+jwt`), and is refused
 * (explicit typing, RFC 8725 section 3.11).
 */
const ACCEPTED_TYP = new Set([undefined, "jwt"]);
const CLOCK_TOLERANCE_S = 30;

export type AuthResult =
  | {
      ok: true;
      accountId: string;
      /** The `did` claim: the device the account session behind this token is bound to. */
      deviceId: string;
      plan: "pro";
      /** Unix ms. */
      expiresAt: number;
      /** The `iat` claim in Unix ms: a token from before the owner reset the devices is refused. */
      issuedAt: number;
      /** The `rep` claim: the account's relay epoch (count of device resets) when it was issued. */
      epoch: number;
    }
  | {
      ok: false;
      status: 401 | 403;
      code: "unauthorized" | "token_expired" | "plan_required";
      message: string;
    };

// One key set per URL per isolate. jose caches the keys and refetches on an unknown `kid`, with a
// cooldown, so key rotation on the account service works without a relay deploy.
const keySets = new Map<string, JWTVerifyGetKey>();
function keySet(url: string): JWTVerifyGetKey {
  let ks = keySets.get(url);
  if (!ks) {
    ks = createRemoteJWKSet(new URL(url));
    keySets.set(url, ks);
  }
  return ks;
}

const unauthorized = (message: string): AuthResult => ({
  ok: false,
  status: 401,
  code: "unauthorized",
  message,
});

/** Take the token from `Authorization: Bearer <token>` (RFC 6750 section 2.1). */
export function bearerToken(req: Request): string | undefined {
  const h = req.headers.get("Authorization");
  const m = h ? /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(h) : null;
  return m?.[1];
}

export async function verifyAccessToken(token: string, env: AuthEnv): Promise<AuthResult> {
  const issuer = env.ACCOUNT_ISSUER || DEFAULT_ISSUER;
  try {
    const { payload, protectedHeader } = await jwtVerify(
      token,
      keySet(env.ACCOUNT_JWKS_URL || DEFAULT_JWKS_URL),
      {
        algorithms: ACCEPTED_ALGS,
        issuer,
        audience: env.ACCOUNT_AUDIENCE || DEFAULT_AUDIENCE,
        requiredClaims: ["sub", "exp", "iat", "plan", "did", "rep"],
        clockTolerance: CLOCK_TOLERANCE_S,
      },
    );
    // A key set with one key would match a token without `kid`; the account service always sets it.
    if (typeof protectedHeader.kid !== "string" || protectedHeader.kid === "") {
      return unauthorized("The access token names no signing key.");
    }
    if (!ACCEPTED_TYP.has(protectedHeader.typ?.toLowerCase())) {
      return unauthorized("The token is not an access token.");
    }
    if (typeof payload.sub !== "string" || payload.sub === "" || payload.sub.length > 128) {
      return unauthorized("The access token has no usable subject.");
    }
    // Each account session is bound to one device id (PROTOCOL.md section 8), so a token from a
    // revoked device's session cannot be used to connect under another id.
    if (typeof payload.did !== "string" || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(payload.did)) {
      return unauthorized("The access token is not bound to a device.");
    }
    if (typeof payload.rep !== "number" || !Number.isSafeInteger(payload.rep) || payload.rep < 0) {
      return unauthorized("The access token has no relay epoch.");
    }
    if (payload.plan !== "pro") {
      return {
        ok: false,
        status: 403,
        code: "plan_required",
        message: "The relay is part of Conveno Pro. Upgrade the account to connect devices.",
      };
    }
    return {
      ok: true,
      accountId: payload.sub,
      deviceId: payload.did,
      plan: "pro",
      expiresAt: (payload.exp ?? 0) * 1000,
      issuedAt: (payload.iat ?? 0) * 1000,
      epoch: payload.rep,
    };
  } catch (e) {
    if (e instanceof errors.JWTExpired) {
      return {
        ok: false,
        status: 401,
        code: "token_expired",
        message: "The access token has expired. Refresh it and reconnect.",
      };
    }
    return unauthorized("The access token is not valid.");
  }
}
