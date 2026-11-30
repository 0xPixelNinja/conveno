import { betterAuth } from "better-auth";
import type Stripe from "stripe";
import { authOptions } from "./auth-options.ts";
import { deleteBilling } from "./billing.ts";
import { relayEpoch, sessionDevice } from "./devices.ts";
import { type EmailTransport, touchActivity } from "./email.ts";
import type { Env } from "./env.ts";
import { planForUser } from "./plan.ts";

export interface Deps {
  stripe(env: Env): Stripe;
  /** Milliseconds since the epoch. Tests pin it. */
  now(): number;
  /** The email transport. Default: Resend when RESEND_API_KEY and RESEND_FROM are set, else none. */
  email?(env: Env): EmailTransport;
  /** Waits between emails. Tests pass a no-op. */
  sleep?(ms: number): Promise<void>;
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
      // The access token carries the plan as of the moment it is issued, the relay device the
      // session is bound to, and the relay epoch (the count of device resets, src/devices.ts).
      jwtClaims: async (userId, sessionId) => {
        const [did, rep, plan] = await Promise.all([
          sessionDevice(env.DB, sessionId),
          relayEpoch(env.DB, userId),
          planForUser(env.DB, userId, Math.floor(deps.now() / 1000)),
        ]);
        return { plan, rep, ...(did ? { did } : {}) };
      },
      beforeDeleteUser: (userId) => deleteAccountData(env, deps, userId),
      onSessionActive: async (userId) => {
        // A failed write must never stop a sign-in. The next session records it.
        try {
          await touchActivity(env.DB, userId, Math.floor(deps.now() / 1000));
        } catch (e) {
          console.error("activity not recorded", e instanceof Error ? e.name : "error");
        }
      },
    }),
  );
}

/**
 * What every account deletion removes before the user row, in an order that can be repeated:
 * first everything the relay holds for the account, then the Stripe customer, then our own rows
 * (billing, devices, relay device bindings and revoked ids). A failure stops the deletion where
 * it is, and running it again continues. Without the relay binding nothing is deleted.
 */
export async function deleteAccountData(env: Env, deps: Deps, userId: string): Promise<void> {
  if (!env.RELAY) throw new Error("The RELAY service binding is missing.");
  await env.RELAY.deleteAccount(userId);
  await deleteBilling(env.DB, deps.stripe(env), userId);
}

/**
 * Delete an account without a session: the same steps as the account page's Delete. The relay's
 * data, Stripe and our rows go first (a failure stops it), then Better Auth removes the user and,
 * by cascade, sessions, passkeys, accounts, the email queue and the activity row.
 */
export async function deleteAccount(env: Env, deps: Deps, userId: string): Promise<void> {
  await deleteAccountData(env, deps, userId);
  const ctx = await createAuth(env, deps).$context;
  await ctx.internalAdapter.deleteUser(userId);
}

export type Auth = ReturnType<typeof createAuth>;
