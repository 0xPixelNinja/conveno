import webauthnBundle from "../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js";
import {
  type Auth,
  createAuth,
  type DeletionDone,
  DeletionIncomplete,
  type Deps,
  deletionProgress,
  wipeRelayAgain,
} from "./auth.ts";
import {
  createCheckout,
  createPortal,
  handleStripeEvent,
  type Interval,
  PRICE_LOOKUP_KEYS,
  verifyWebhook,
  WebhookError,
} from "./billing.ts";
import { APP_JS } from "./client-js.ts";
import {
  bindDevice,
  deletePasskeyAndSignIns,
  deviceCodeEpoch,
  forgetDevices,
  keepLoginSession,
  recordRelayReset,
  relayEpoch,
  sessionSignIn,
  userExists,
} from "./devices.ts";
import { drainOutbox, makeTransport, TRANSACTIONAL_KINDS } from "./email.ts";
import type { Env } from "./env.ts";
import {
  type AccountView,
  accountPage,
  devicePage,
  type Notice,
  PAGE_HEADERS,
  signInPage,
} from "./pages.ts";
import { getSubscription, planOf, trialDaysLeft } from "./plan.ts";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const html = (body: string, status = 200): Response =>
  new Response(body, { status, headers: PAGE_HEADERS });

/** A redirect that keeps the cookies Better Auth set on `from`. */
function redirect(location: string, from?: Response): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of from?.headers.getSetCookie() ?? []) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/** Only same-site paths the Worker serves, so a form field cannot send a user elsewhere. */
export function safeNext(value: unknown): string {
  if (typeof value !== "string") return "/account";
  if (!/^\/(account|device)(\/|\?|$)/.test(value) || value.includes("\\")) return "/account";
  return value;
}

/** "Reset devices" needs a session this new. */
export const RESET_FRESH_MS = 5 * 60_000;

/**
 * The Better Auth endpoints this Worker serves, under /api/auth: the ones our pages and the CLI
 * call. Every other endpoint Better Auth defines (passkey listing, renaming and deletion, session
 * listing and revocation, account linking, user updates, ...) answers 404, so a session token
 * alone, such as a stolen CLI login, cannot reach them. Passkeys are managed by our own routes.
 */
export const AUTH_ROUTES: ReadonlySet<string> = new Set([
  "/callback/github",
  "/passkey/generate-authenticate-options",
  "/passkey/verify-authentication",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/device/code",
  "/device/token",
  "/token",
  "/jwks",
  "/sign-out",
]);

/** Adding a passkey: allowed only after a fresh GitHub sign-in, like the other sensitive actions. */
const PASSKEY_REGISTRATION = new Set([
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
]);

const SIGN_IN_AGAIN = { action: "/account/signin/github", label: "Sign in with GitHub again" };

const dateOf = (seconds: number | null): string | null =>
  seconds === null ? null : new Date(seconds * 1000).toISOString().slice(0, 10);

const NOTICES: Record<string, Notice> = {
  "passkey=added": { kind: "ok", text: "Passkey added." },
  "error=signin": { kind: "err", text: "Sign-in did not finish. Try again." },
  "error=reauth": {
    kind: "warn",
    text: "Sign in with GitHub again first, then delete. Deleting the account needs a GitHub sign-in from the last 5 minutes; a passkey sign-in does not count.",
    retry: SIGN_IN_AGAIN,
  },
  "error=billing": { kind: "err", text: "Billing is not available right now. Try again soon." },
  "error=delete": {
    kind: "err",
    text: "The account was not deleted. Nothing was removed. Try again.",
  },
  "error=delete-stripe": {
    kind: "err",
    text: "The account was not deleted. Done: the subscription was cancelled and the Stripe customer deleted. Not done: the relay data and the account. Try again to finish.",
  },
  "error=delete-relay": {
    kind: "err",
    text: "The account was not deleted. Done: the subscription was cancelled and the relay data deleted. Not done: the account and its rows here. Try again to finish.",
  },
  "error=delete-rows": {
    kind: "err",
    text: "The account was not deleted. Done: the subscription was cancelled, the relay data and the billing and device rows deleted. Not done: the sign-in itself. Try again to finish.",
  },
  "error=confirm": { kind: "warn", text: 'Type "delete" to confirm.' },
  "deleted=1": { kind: "ok", text: "Your account was deleted." },
  "reset=1": {
    kind: "warn",
    text: "Devices reset. Now check the passkeys below and delete any you did not add yourself: a passkey someone else added lets them sign in again. Then sign each device in with conveno login, run conveno devices reset on it, and pair it.",
  },
  "passkey=deleted": {
    kind: "ok",
    text: "Passkey deleted. Every other sign-in ended too, in case it was used: sign your devices in again with conveno login. Their device list stays.",
  },
  "error=passkey": {
    kind: "err",
    text: "The passkey was not deleted and nothing changed. Try again.",
  },
  "error=passkey-relay": {
    kind: "err",
    text: "The passkey was deleted and every other sign-in ended, but the relay was not told yet: a device connected with an older sign-in stays connected until you try again, and at most 15 minutes.",
    retry: { action: "/account/relay-epoch", label: "Tell the relay again" },
  },
  "error=passkey-reauth": {
    kind: "warn",
    text: "Sign in with GitHub again first. Adding or deleting a passkey needs a GitHub sign-in from the last 5 minutes; a passkey sign-in does not count.",
    retry: SIGN_IN_AGAIN,
  },
  "error=reset-confirm": { kind: "warn", text: 'Type "reset" to confirm.' },
  "error=reset-reauth": {
    kind: "warn",
    text: "Sign in with GitHub again first, then reset. Resetting devices needs a GitHub sign-in from the last 5 minutes; a passkey sign-in does not count.",
    retry: SIGN_IN_AGAIN,
  },
  "error=reset": { kind: "err", text: "Nothing was reset. Try again soon." },
  "error=reset-record": {
    kind: "err",
    text: "Every other sign-in ended and the relay was reset, but the reset was not fully recorded here. Reset again to finish.",
  },
  "error=reset-relay": {
    kind: "err",
    text: "Every other sign-in ended, and the passkeys you ticked were deleted, but the relay could not be reset: it still has the device list. Reset again to finish.",
  },
};

export function createApp(deps: Deps) {
  const authFor = new WeakMap<Env, Auth>();
  const authOf = (env: Env): Auth => {
    let auth = authFor.get(env);
    if (!auth) {
      auth = createAuth(env, deps);
      authFor.set(env, auth);
    }
    return auth;
  };

  /** Browsers send Origin on every POST. A form post from another site is refused. */
  const sameOrigin = (request: Request, env: Env): boolean => {
    const origin = request.headers.get("origin");
    if (origin) return origin === new URL(env.BASE_URL).origin;
    return request.headers.get("sec-fetch-site") === "same-origin";
  };

  async function sessionOf(auth: Auth, request: Request) {
    return auth.api.getSession({ headers: request.headers });
  }

  async function accountView(
    env: Env,
    session: NonNullable<Awaited<ReturnType<typeof sessionOf>>>,
    url: URL,
  ): Promise<AccountView> {
    const userId = session.user.id;
    const nowSeconds = Math.floor(deps.now() / 1000);
    const current = (await sessionSignIn(env.DB, session.session.id))?.passkeyId ?? null;
    const [sub, devices, passkeys] = await Promise.all([
      getSubscription(env.DB, userId),
      env.DB.prepare(
        "SELECT id, name, platform, last_seen_at FROM device WHERE user_id = ? ORDER BY created_at",
      )
        .bind(userId)
        .all<{ id: string; name: string; platform: string | null; last_seen_at: number | null }>(),
      env.DB.prepare(
        'SELECT id, name, "deviceType", "createdAt" FROM passkey WHERE "userId" = ? ORDER BY "createdAt"',
      )
        .bind(userId)
        .all<{ id: string; name: string | null; deviceType: string; createdAt: string | null }>(),
    ]);
    const plan = planOf(sub, nowSeconds);
    let notice: Notice | undefined;
    for (const [key, value] of url.searchParams) notice ??= NOTICES[`${key}=${value}`];
    if (url.searchParams.get("checkout") === "done") {
      notice =
        plan === "pro"
          ? { kind: "ok", text: "You are on Conveno Pro." }
          : { kind: "ok", text: "Thanks. Your subscription is being set up. Reload in a moment." };
    }
    return {
      name: session.user.name,
      email: session.user.email,
      plan,
      status: sub?.status ?? null,
      interval:
        sub?.price_lookup_key === PRICE_LOOKUP_KEYS.yearly
          ? "yearly"
          : sub?.price_lookup_key === PRICE_LOOKUP_KEYS.monthly
            ? "monthly"
            : null,
      trialDaysLeft: plan === "pro" ? trialDaysLeft(sub, nowSeconds) : null,
      trialEndsOn: dateOf(sub?.trial_end ?? null),
      renewsOn: dateOf(sub?.current_period_end ?? null),
      cancelAtPeriodEnd: sub?.cancel_at_period_end === 1,
      paymentFailed: sub?.payment_failed_at != null,
      trialAvailable: !sub?.stripe_subscription_id,
      hasCustomer: Boolean(sub?.stripe_customer_id),
      passkeys: passkeys.results.map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.deviceType,
        added: p.createdAt ? p.createdAt.slice(0, 10) : null,
        current: p.id === current,
      })),
      devices: devices.results.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        lastSeen: dateOf(d.last_seen_at),
      })),
      ...(notice ? { notice } : {}),
    };
  }

  /**
   * The account's sensitive actions (reset devices, adding or deleting a passkey, deleting the
   * account) need a browser session that signed in with GitHub in the last 5 minutes. GitHub is
   * the account's root of trust: a passkey is a convenience sign-in, so a thief holding one
   * cannot use it to reset the devices or remove the owner's passkeys. A device's CLI login
   * (sent as a Bearer token) never counts.
   */
  async function freshGithub(
    env: Env,
    session: NonNullable<Awaited<ReturnType<typeof sessionOf>>>,
    request: Request,
  ): Promise<boolean> {
    if (request.headers.has("authorization")) return false;
    const age = deps.now() - new Date(session.session.createdAt).getTime();
    if (!(age >= -60_000 && age <= RESET_FRESH_MS)) return false;
    return (await sessionSignIn(env.DB, session.session.id))?.method === "github";
  }

  /**
   * `conveno login` exchanging its device code for a session (RFC 8628 section 3.4), guarded
   * against a reset landing during the exchange (keepLoginSession in src/devices.ts).
   */
  async function deviceToken(auth: Auth, env: Env, request: Request): Promise<Response> {
    let code: unknown;
    try {
      const copy = request.clone();
      code = (request.headers.get("content-type") ?? "").includes("application/json")
        ? ((await copy.json()) as { device_code?: unknown }).device_code
        : (await copy.formData()).get("device_code");
    } catch {
      code = undefined;
    }
    const before = typeof code === "string" ? await deviceCodeEpoch(env.DB, code) : null;
    const res = await auth.handler(request);
    if (res.status !== 200) return res;
    const token = ((await res.clone().json()) as { access_token?: unknown }).access_token;
    if (typeof token === "string" && (await keepLoginSession(env.DB, token, before))) return res;
    return json(
      {
        error: "access_denied",
        error_description: "The login was ended by a reset on the account page. Sign in again.",
      },
      400,
    );
  }

  async function fetchHandler(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const auth = authOf(env);

    // Better Auth, allow-listed (AUTH_ROUTES): sign-in, passkeys, device codes, /token and /jwks.
    if (path.startsWith("/api/auth/") || path === "/api/auth") {
      const route = path.slice("/api/auth".length);
      // Better Auth sends a failed OAuth callback here.
      if (route === "/error") return redirect("/account?error=signin");
      if (!AUTH_ROUTES.has(route)) return json({ error: "not found" }, 404);
      if (PASSKEY_REGISTRATION.has(route)) {
        const session = await sessionOf(auth, request);
        if (!session || !(await freshGithub(env, session, request))) {
          return json(
            {
              message:
                "Sign in with GitHub again first: adding a passkey needs a GitHub sign-in from the last 5 minutes.",
            },
            403,
          );
        }
      }
      if (route === "/device/token") return deviceToken(auth, env, request);
      return auth.handler(request);
    }

    if (path === "/healthz") return json({ ok: true });

    if (path === "/api/stripe/webhook" && request.method === "POST") {
      const stripe = deps.stripe(env);
      try {
        const event = await verifyWebhook(
          stripe,
          env.STRIPE_WEBHOOK_SECRET,
          await request.text(),
          request.headers.get("stripe-signature"),
        );
        const applied = await handleStripeEvent(env.DB, event, Math.floor(deps.now() / 1000));
        // Only the event id and type are logged. Never the payload: it holds emails.
        console.log(`stripe event ${event.id} ${event.type} ${applied ? "applied" : "duplicate"}`);
        if (applied) {
          // Send the confirmation or reminder now. If this fails the row stays queued and the cron
          // retries it, so the webhook still answers 200.
          try {
            await drainOutbox(env, deps.email?.(env) ?? makeTransport(env), {
              nowMs: deps.now(),
              maxSends: 3,
              kinds: TRANSACTIONAL_KINDS,
              ...(deps.sleep ? { sleep: deps.sleep } : {}),
            });
          } catch (e) {
            console.error("email send failed", e instanceof Error ? e.name : "error");
          }
        }
        return json({ received: true });
      } catch (e) {
        if (e instanceof WebhookError) return json({ error: e.message }, e.status);
        console.error("stripe webhook failed", e instanceof Error ? e.name : "error");
        // A 5xx makes Stripe retry the delivery.
        return json({ error: "webhook failed" }, 500);
      }
    }

    // The CLI asks for its plan with its session token as a Bearer token.
    if (path === "/api/account/me" && request.method === "GET") {
      const session = await sessionOf(auth, request);
      if (!session) return json({ error: "unauthorized" }, 401);
      const sub = await getSubscription(env.DB, session.user.id);
      const now = Math.floor(deps.now() / 1000);
      const plan = planOf(sub, now);
      return json({
        user: { id: session.user.id, name: session.user.name },
        plan,
        status: sub?.status ?? null,
        trialEnd: plan === "pro" && sub?.status === "trialing" ? (sub.trial_end ?? null) : null,
        trialDaysLeft: plan === "pro" ? trialDaysLeft(sub, now) : null,
        currentPeriodEnd: sub?.current_period_end ?? null,
        cancelAtPeriodEnd: sub?.cancel_at_period_end === 1,
        paymentFailed: sub?.payment_failed_at != null,
      });
    }

    // Relay device binding (src/devices.ts). Only with the CLI's session token as a Bearer token,
    // never a cookie, so another site cannot make a browser call it. There is no revoke route: a
    // revocation is a signed entry in the device list, which the relay reports over a binding.
    if (path === "/api/device/bind" && request.method === "POST") {
      if (!/^Bearer \S+$/.test(request.headers.get("authorization") ?? "")) {
        return json({ error: "unauthorized" }, 401);
      }
      const session = await auth.api.getSession({
        headers: new Headers({ authorization: request.headers.get("authorization") ?? "" }),
      });
      if (!session) return json({ error: "unauthorized" }, 401);
      const body = (await request.json().catch(() => null)) as { deviceId?: unknown } | null;
      const deviceId = typeof body?.deviceId === "string" ? body.deviceId : "";
      const now = Math.floor(deps.now() / 1000);
      const result = await bindDevice(env.DB, session.user.id, session.session.id, deviceId, now);
      return result.ok ? json(result) : json({ error: result.error }, result.status);
    }

    if (path === "/account/app.js") {
      return new Response(APP_JS, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
      });
    }
    if (path === "/account/webauthn.js") {
      return new Response(webauthnBundle, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
      });
    }

    if (path === "/" || path === "/account/") return redirect("/account");

    if (path === "/account" && request.method === "GET") {
      const session = await sessionOf(auth, request);
      if (!session) {
        const notice =
          url.searchParams.get("error") === "signin" ? NOTICES["error=signin"] : undefined;
        return html(signInPage({ next: "/account", ...(notice ? { notice } : {}) }));
      }
      return html(accountPage(await accountView(env, session, url)));
    }

    if (path === "/device" && request.method === "GET") {
      const code = url.searchParams.get("user_code")?.trim() || undefined;
      if (!code) return html(devicePage({ signedIn: false }));
      const session = await sessionOf(auth, request);
      if (!session) {
        const next = `/device?user_code=${encodeURIComponent(code)}`;
        return html(signInPage({ next, heading: "Sign in to connect a terminal" }));
      }
      try {
        // This also binds the code to the signed-in user, so only they can approve it.
        const result = (await auth.api.deviceVerify({
          query: { user_code: code },
          headers: request.headers,
        })) as { status?: string };
        return html(
          devicePage({ userCode: code, signedIn: true, status: result.status ?? "pending" }),
        );
      } catch {
        return html(
          devicePage({ signedIn: true, problem: "That code is not valid or has expired." }),
          400,
        );
      }
    }

    // Everything below changes state through a form post.
    if (request.method !== "POST") return html("Not found", 404);
    if (!sameOrigin(request, env)) return json({ error: "cross-origin request refused" }, 403);
    const form = await request.formData().catch(() => new FormData());
    const field = (name: string): string => {
      const v = form.get(name);
      return typeof v === "string" ? v : "";
    };

    if (path === "/account/signin/github") {
      const next = safeNext(field("next"));
      const res = await auth.api.signInSocial({
        body: { provider: "github", callbackURL: next, errorCallbackURL: "/account?error=signin" },
        headers: request.headers,
        asResponse: true,
      });
      const body = (await res.json().catch(() => null)) as { url?: string } | null;
      if (!body?.url) return redirect("/account?error=signin");
      return redirect(body.url, res);
    }

    if (path === "/account/signout") {
      const res = await auth.api.signOut({ headers: request.headers, asResponse: true });
      return redirect("/account", res);
    }

    if (path === "/device/approve" || path === "/device/deny") {
      const userCode = field("user_code");
      const approve = path.endsWith("approve");
      try {
        const call = approve ? auth.api.deviceApprove : auth.api.deviceDeny;
        await call({ body: { userCode }, headers: request.headers });
        return html(
          devicePage({ userCode, signedIn: true, status: approve ? "approved" : "denied" }),
        );
      } catch {
        return html(
          devicePage({
            signedIn: true,
            problem: "That code is not valid, has expired, or belongs to another account.",
          }),
          400,
        );
      }
    }

    const session = await sessionOf(auth, request);
    if (!session) return redirect("/account");
    const user = session.user;

    if (path === "/account/checkout") {
      const interval: Interval = field("interval") === "yearly" ? "yearly" : "monthly";
      try {
        const result = await createCheckout(
          env.DB,
          deps.stripe(env),
          env,
          { id: user.id, email: user.email },
          interval,
          Math.floor(deps.now() / 1000),
        );
        if (result.kind === "checkout") return redirect(result.url);
        if (result.kind === "portal") return redirect(result.url ?? "/account");
        return redirect("/account");
      } catch (e) {
        console.error("checkout failed", e instanceof Error ? e.name : "error");
        return redirect("/account?error=billing");
      }
    }

    if (path === "/account/portal") {
      try {
        const portal = await createPortal(env.DB, deps.stripe(env), env, user.id);
        return redirect(portal ?? "/account");
      } catch (e) {
        console.error("portal failed", e instanceof Error ? e.name : "error");
        return redirect("/account?error=billing");
      }
    }

    if (path === "/account/reset-devices") {
      if (field("confirm").trim().toLowerCase() !== "reset") {
        return redirect("/account?error=reset-confirm");
      }
      // Only after a fresh GitHub sign-in in the browser (freshGithub).
      if (!(await freshGithub(env, session, request))) {
        return redirect("/account?error=reset-reauth");
      }
      if (!env.RELAY) return redirect("/account?error=reset");
      // Logins and the epoch first, in one batch: from then on no other session or login code can
      // get a new token, and every token minted earlier has an epoch the relay will refuse. The
      // passkeys the owner ticked go in the same batch, before the epoch is counted.
      let epoch: number;
      try {
        const ticked = form.getAll("passkey").filter((v): v is string => typeof v === "string");
        epoch = await forgetDevices(env.DB, user.id, session.session.id, ticked);
      } catch (e) {
        console.error("device reset failed", e instanceof Error ? e.name : "error");
        return redirect("/account?error=reset");
      }
      // Then the relay. If it fails, the next reset repeats both steps with a higher epoch.
      let resetAt: number;
      try {
        resetAt = await env.RELAY.resetAccount(user.id, epoch);
      } catch (e) {
        console.error("relay reset failed", e instanceof Error ? e.name : "error");
        return redirect("/account?error=reset-relay");
      }
      try {
        // A reset lifts the relay's deletion marker. If the account was deleted while this reset
        // ran, put the marker back (the deletion also wipes the relay again, auth.ts).
        if (!(await userExists(env.DB, user.id))) {
          await env.RELAY.deleteAccount(user.id);
          return redirect("/account");
        }
        await recordRelayReset(env.DB, user.id, resetAt);
      } catch (e) {
        console.error("reset not recorded", e instanceof Error ? e.name : "error");
        return redirect("/account?error=reset-record");
      }
      return redirect("/account?reset=1");
    }

    if (path === "/account/passkey/delete") {
      // A passkey a thief added would sign them in again. Like the reset, deleting one needs a
      // fresh GitHub sign-in (freshGithub).
      if (!(await freshGithub(env, session, request))) {
        return redirect("/account?error=passkey-reauth");
      }
      // The passkey may have signed someone in already: deleting it is a smaller reset. In one
      // batch the passkey, every other sign-in and every login code go and the relay epoch goes
      // up; then the relay is told, so the ended sessions' tokens stop working there.
      if (!env.RELAY) return redirect("/account?error=passkey");
      let epoch: number;
      try {
        epoch = await deletePasskeyAndSignIns(env.DB, user.id, session.session.id, field("id"));
      } catch (e) {
        console.error("passkey deletion failed", e instanceof Error ? e.name : "error");
        return redirect("/account?error=passkey");
      }
      try {
        await env.RELAY.raiseEpoch(user.id, epoch);
      } catch (e) {
        console.error("relay epoch not raised", e instanceof Error ? e.name : "error");
        return redirect("/account?error=passkey-relay");
      }
      return redirect("/account?passkey=deleted");
    }

    if (path === "/account/relay-epoch") {
      // Tell the relay the stored epoch again, after it could not be told. It only refuses older
      // tokens and never lowers the epoch, so a browser session is enough.
      if (request.headers.has("authorization")) return redirect("/account");
      const epoch = await relayEpoch(env.DB, user.id);
      if (epoch > 0 && env.RELAY) {
        try {
          await env.RELAY.raiseEpoch(user.id, epoch);
        } catch (e) {
          console.error("relay epoch not raised", e instanceof Error ? e.name : "error");
          return redirect("/account?error=passkey-relay");
        }
      }
      return redirect("/account?passkey=deleted");
    }

    if (path === "/account/delete") {
      if (field("confirm").trim().toLowerCase() !== "delete") {
        return redirect("/account?error=confirm");
      }
      // Only after a fresh GitHub sign-in in the browser (freshGithub).
      if (!(await freshGithub(env, session, request))) return redirect("/account?error=reauth");
      // deleteAccountData runs before the user row goes: Stripe, then the relay, then our rows.
      // A failure leaves the account in place and says how far it got; a retry finishes.
      const progress: { done: DeletionDone } = { done: "nothing" };
      const failed = (done: DeletionDone) =>
        redirect(done === "nothing" ? "/account?error=delete" : `/account?error=delete-${done}`);
      let res: Response;
      try {
        res = await deletionProgress.run(progress, () =>
          auth.api.deleteUser({ body: {}, headers: request.headers, asResponse: true }),
        );
      } catch (e) {
        console.error("account deletion failed", e instanceof Error ? e.name : "error");
        return failed(e instanceof DeletionIncomplete ? e.done : progress.done);
      }
      if (res.ok) {
        await wipeRelayAgain(env, user.id);
        return redirect("/account?deleted=1", res);
      }
      console.error("account deletion refused", res.status);
      if (res.status === 400 && progress.done === "nothing")
        return redirect("/account?error=reauth");
      return failed(progress.done);
    }

    return html("Not found", 404);
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        return await fetchHandler(request, env);
      } catch (e) {
        // Never print the error object: Better Auth and Stripe errors can carry request data.
        console.error("unhandled error", e instanceof Error ? e.name : "error");
        return json({ error: "internal error" }, 500);
      }
    },
  };
}
