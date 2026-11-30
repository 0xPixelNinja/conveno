import { betterAuth } from "better-auth";
import type Stripe from "stripe";
import { authOptions } from "./auth-options.ts";
import { deleteBilling } from "./billing.ts";
import type { Env } from "./env.ts";
import { planForUser } from "./plan.ts";

export interface Deps {
  stripe(env: Env): Stripe;
  /** Milliseconds since the epoch. Tests pin it. */
  now(): number;
}

/** The Better Auth instance for one set of bindings. */
export function createAuth(env: Env, deps: Deps) {
  return betterAuth(
    authOptions({
      database: env.DB,
      baseURL: env.BASE_URL,
      secret: env.BETTER_AUTH_SECRET,
      githubClientId: env.GITHUB_CLIENT_ID,
      githubClientSecret: env.GITHUB_CLIENT_SECRET,
      rpID: env.WEBAUTHN_RP_ID,
      // The access token carries the plan as of the moment it is issued.
      jwtClaims: async (userId) => ({
        plan: await planForUser(env.DB, userId, Math.floor(deps.now() / 1000)),
      }),
      beforeDeleteUser: (userId) => deleteBilling(env.DB, deps.stripe(env), userId),
    }),
  );
}

export type Auth = ReturnType<typeof createAuth>;
