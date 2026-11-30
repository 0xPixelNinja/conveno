import { env } from "cloudflare:workers";
import { makeSignature } from "better-auth/crypto";
import Stripe from "stripe";
import { vi } from "vitest";
import { createApp } from "../../src/app.ts";
import { createAuth, type Deps } from "../../src/auth.ts";
import type { Env } from "../../src/env.ts";

export const testEnv = env as unknown as Env;
export const BASE = "https://api.conveno.dev";
// The clock Better Auth reads is the real one, so the tests pin the plan clock to it.
export const NOW = Date.now();

/** Stripe's own client with the network methods replaced, so no call leaves the test. */
export function fakeStripe() {
  const stripe = new Stripe("test-stripe-key", { httpClient: Stripe.createFetchHttpClient() });
  const calls = {
    customersCreate: vi.fn(async (params: Stripe.CustomerCreateParams) => ({
      id: `cus_${(params.metadata as Record<string, string>).conveno_user_id}`,
    })),
    customersDel: vi.fn(async (id: string) => ({ id, deleted: true })),
    pricesList: vi.fn(async (params: Stripe.PriceListParams) => ({
      data: [{ id: `price_${params.lookup_keys?.[0]}` }],
    })),
    sessionsCreate: vi.fn(async (_params: Stripe.Checkout.SessionCreateParams) => ({
      id: "cs_test_1",
      url: "https://checkout.stripe.com/c/pay/cs_test_1",
    })),
    portalCreate: vi.fn(async (_params: Stripe.BillingPortal.SessionCreateParams) => ({
      url: "https://billing.stripe.com/p/session/test_1",
    })),
  };
  const s = stripe as unknown as Record<string, Record<string, unknown>>;
  (s.customers as Record<string, unknown>).create = calls.customersCreate;
  (s.customers as Record<string, unknown>).del = calls.customersDel;
  (s.prices as Record<string, unknown>).list = calls.pricesList;
  (
    (s.checkout as Record<string, Record<string, unknown>>).sessions as Record<string, unknown>
  ).create = calls.sessionsCreate;
  (
    (s.billingPortal as Record<string, Record<string, unknown>>).sessions as Record<string, unknown>
  ).create = calls.portalCreate;
  return { stripe, calls };
}

export function makeDeps(stripe: Stripe, now = NOW): Deps {
  return { stripe: () => stripe, now: () => now };
}

export function makeTestApp(over: { now?: number } = {}) {
  const { stripe, calls } = fakeStripe();
  const deps = makeDeps(stripe, over.now ?? NOW);
  return { app: createApp(deps), deps, stripe, calls };
}

let counter = 0;

/** A user and a session made straight in D1, as if GitHub sign-in had finished. */
export async function signedInUser(deps: Deps, name = "Test User") {
  const ctx = await createAuth(testEnv, deps).$context;
  counter += 1;
  const user = await ctx.internalAdapter.createUser(
    {
      name,
      email: `user${counter}-${crypto.randomUUID()}@example.test`,
      emailVerified: true,
    },
    { method: "oauth", oauth: { providerId: "github" } },
  );
  const session = await ctx.internalAdapter.createSession(user.id);
  return { user, token: session.token, headers: { authorization: `Bearer ${session.token}` } };
}

/** The browser cookie for a session token, as Better Auth sets it. */
export async function browserCookie(deps: Deps, token: string) {
  const ctx = await createAuth(testEnv, deps).$context;
  return `${ctx.authCookies.sessionToken.name}=${token}.${await makeSignature(token, ctx.secret)}`;
}

/**
 * Mark the session as signed in with `method`, as the sign-in hook does, and return its browser
 * cookie. Only a GitHub sign-in counts for the sensitive actions.
 */
export async function signedInWith(
  deps: Deps,
  token: string,
  method: "github" | "passkey" = "github",
  passkeyId: string | null = null,
) {
  await testEnv.DB.prepare(
    `INSERT INTO session_signin (session_id, method, passkey_id)
     SELECT id, ?, ? FROM session WHERE token = ?`,
  )
    .bind(method, passkeyId, token)
    .run();
  return browserCookie(deps, token);
}

export const request = (
  path: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
) => new Request(`${BASE}${path}`, init);

export function formPost(
  path: string,
  fields: Record<string, string | string[]>,
  headers: Record<string, string> = {},
) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    for (const one of Array.isArray(v) ? v : [v]) body.append(k, one);
  }
  return request(path, {
    method: "POST",
    headers: { origin: BASE, ...headers },
    body,
  });
}
