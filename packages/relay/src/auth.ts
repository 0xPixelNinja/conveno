import { FREE_MAX_DEVICES, RELAY_MAX_DEVICES } from "@conveno/protocol";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors,
  type JWTVerifyGetKey,
  jwtVerify,
  type RemoteJWKSet,
} from "jose";

/** Access-token verification against the account service's JWKS. The contract is in README.md. */
export interface AuthEnv {
  ACCOUNT_JWKS_URL?: string;
  ACCOUNT_ISSUER?: string;
  ACCOUNT_AUDIENCE?: string;
}

const DEFAULT_JWKS_URL = "https://api.conveno.dev/api/auth/jwks";
const DEFAULT_ISSUER = "https://api.conveno.dev";
/** The account service's `aud` for access tokens (PROTOCOL.md section 8). */
const DEFAULT_AUDIENCE = "conveno";

/** Pinning one algorithm rules out `none`, HMAC and algorithm confusion (RFC 8725 2.1, 3.1). */
const ACCEPTED_ALGS = ["EdDSA"];
/**
 * Access tokens carry no `typ`, or `JWT`. Any other type is a different token signed with the
 * same key and is refused (explicit typing, RFC 8725 section 3.11).
 */
const ACCEPTED_TYP = new Set([undefined, "jwt"]);
const CLOCK_TOLERANCE_S = 30;

export type AuthResult =
  | {
      ok: true;
      accountId: string;
      /** The `did` claim: the device the account session behind this token is bound to. */
      deviceId: string;
      plan: "free" | "pro";
      /** The `mdv` claim, or what the plan gives without it: how many devices the account may link. */
      maxDevices: number;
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
      code: "unauthorized" | "token_expired";
      message: string;
    };

/**
 * How long fetched keys are used without asking again. The account service rate-limits its JWKS
 * endpoint and many isolates ask it, so keys are kept for half a day. A token with a `kid` that
 * is not in the set still triggers a fetch (so rotation works), at most once per cooldown.
 */
const JWKS_CACHE_MS = 12 * 60 * 60 * 1000;
const JWKS_COOLDOWN_MS = 60_000;
/** After a failed fetch (429, 5xx, network), keep using the keys held for this long before asking again. */
const JWKS_RETRY_MS = 30_000;

// One key set per URL per isolate.
const keySets = new Map<string, JWTVerifyGetKey>();
function keySet(url: string): JWTVerifyGetKey {
  let ks = keySets.get(url);
  if (!ks) {
    ks = lastKnownGood(
      createRemoteJWKSet(new URL(url), {
        cacheMaxAge: JWKS_CACHE_MS,
        cooldownDuration: JWKS_COOLDOWN_MS,
      }),
    );
    keySets.set(url, ks);
  }
  return ks;
}

/**
 * A failed refresh of the keys (rate limit, server error, network) must not fail every token
 * check while keys that worked a moment ago are at hand: use those, and wait a little before
 * asking again. A token whose `kid` is not among them is still refused.
 */
function lastKnownGood(remote: RemoteJWKSet): JWTVerifyGetKey {
  let retryAt = 0;
  return async (header, token) => {
    const held = remote.jwks();
    if (held && Date.now() < retryAt) return createLocalJWKSet(held)(header, token);
    try {
      return await remote(header, token);
    } catch (e) {
      const keys = remote.jwks();
      if (e instanceof errors.JWKSNoMatchingKey || !keys) throw e;
      retryAt = Date.now() + JWKS_RETRY_MS;
      return createLocalJWKSet(keys)(header, token);
    }
  };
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
    // A key set with one key would otherwise match a token without `kid`.
    if (typeof protectedHeader.kid !== "string" || protectedHeader.kid === "") {
      return unauthorized("The access token names no signing key.");
    }
    if (!ACCEPTED_TYP.has(protectedHeader.typ?.toLowerCase())) {
      return unauthorized("The token is not an access token.");
    }
    if (typeof payload.sub !== "string" || payload.sub === "" || payload.sub.length > 128) {
      return unauthorized("The access token has no usable subject.");
    }
    // A login is bound to one device id, so a revoked device's token cannot connect as another.
    if (typeof payload.did !== "string" || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(payload.did)) {
      return unauthorized("The access token is not bound to a device.");
    }
    if (typeof payload.rep !== "number" || !Number.isSafeInteger(payload.rep) || payload.rep < 0) {
      return unauthorized("The access token has no relay epoch.");
    }
    if (payload.plan !== "free" && payload.plan !== "pro") {
      return unauthorized("The access token has no usable plan.");
    }
    // The account service says how many devices the plan links. A token without it (an older
    // service, or a self-hosted one) gets the plan's default.
    let maxDevices = payload.plan === "pro" ? RELAY_MAX_DEVICES : FREE_MAX_DEVICES;
    if (payload.mdv !== undefined) {
      if (!Number.isSafeInteger(payload.mdv) || (payload.mdv as number) < 1) {
        return unauthorized("The access token has no usable device limit.");
      }
      maxDevices = Math.min(payload.mdv as number, RELAY_MAX_DEVICES);
    }
    return {
      ok: true,
      accountId: payload.sub,
      deviceId: payload.did,
      plan: payload.plan,
      maxDevices,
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
