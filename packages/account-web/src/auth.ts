import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth } from "better-auth";
import type Stripe from "stripe";
import { authOptions } from "./auth-options.ts";
import { cancelBilling, deleteBillingRows } from "./billing.ts";
import { recordGithubSignIn, recordPasskeySignIn, relayEpoch, sessionDevice } from "./devices.ts";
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
      // Not recorded means not fresh: the session still signs in, but cannot reset devices,
      // manage passkeys or delete the account until a GitHub sign-in is recorded.
      onGithubSignIn: async (sessionId) => {
        try {
          await recordGithubSignIn(env.DB, sessionId);
        } catch (e) {
          console.error("github sign-in not recorded", e instanceof Error ? e.name : "error");
        }
      },
      // Fails closed: an error ends the session (auth-options.ts).
      onPasskeySignIn: (sessionId, credentialId) =>
        recordPasskeySignIn(env.DB, sessionId, credentialId),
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

/** Which steps of a deletion finished before one failed. */
export type DeletionDone = "nothing" | "stripe" | "relay" | "rows";

/** A deletion stopped part way. `done` says how far it got; running it again finishes it. */
export class DeletionIncomplete extends Error {
  constructor(
    readonly done: DeletionDone,
    cause: unknown,
  ) {
    super(`account deletion stopped after: ${done}`, { cause });
  }
}

/**
 * How far the deletion running in this request got. The account page runs Better Auth's delete
 * inside it, so a failure after these steps (the user row itself) is reported exactly too.
 */
export const deletionProgress = new AsyncLocalStorage<{ done: DeletionDone }>();

/**
 * What every account deletion removes before the user row, in this order, each step safe to repeat:
 * 1. cancel billing at Stripe (delete the customer, which ends the subscription), so an account
 *    that survives a later failure is not billed;
 * 2. the relay deletes what it holds and keeps a marker that refuses later connections;
 * 3. our own rows (billing, devices, relay device bindings, revoked ids).
 * A failure stops it and says how far it got. Without the relay binding nothing is done.
 */
export async function deleteAccountData(env: Env, deps: Deps, userId: string): Promise<void> {
  const relay = env.RELAY;
  if (!relay) {
    throw new DeletionIncomplete("nothing", new Error("The RELAY service binding is missing."));
  }
  const progress = deletionProgress.getStore();
  const step = async (before: DeletionDone, after: DeletionDone, f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      throw new DeletionIncomplete(before, e);
    }
    if (progress) progress.done = after;
  };
  await step("nothing", "stripe", () => cancelBilling(env.DB, deps.stripe(env), userId));
  await step("stripe", "relay", () => relay.deleteAccount(userId));
  await step("relay", "rows", () => deleteBillingRows(env.DB, userId));
}

/**
 * Delete an account without a session: the same steps as the account page's Delete. Stripe, the
 * relay's data and our rows go first (a failure stops it), then Better Auth removes the user and,
 * by cascade, sessions, passkeys, accounts, the email queue and the activity row.
 */
export async function deleteAccount(env: Env, deps: Deps, userId: string): Promise<void> {
  await deleteAccountData(env, deps, userId);
  const ctx = await createAuth(env, deps).$context;
  await ctx.internalAdapter.deleteUser(userId);
  await wipeRelayAgain(env, userId);
}

/**
 * After the user row is gone, have the relay delete the account once more. A reset that ran
 * between the first relay step and the user's deletion may have lifted the relay's marker; no
 * reset can start after this (the sessions are gone), and one still on its way checks for the
 * user after it reaches the relay (app.ts). Safe to repeat. The user is deleted either way, so a
 * failure here is only logged.
 */
export async function wipeRelayAgain(env: Env, userId: string): Promise<void> {
  try {
    await env.RELAY?.deleteAccount(userId);
  } catch (e) {
    console.error("relay wipe after deletion failed", e instanceof Error ? e.name : "error");
  }
}

export type Auth = ReturnType<typeof createAuth>;
