import {
  ACCESS_TOKEN_AUDIENCE,
  AccessTokenClaims,
  type AccountFixtureCase,
  AccountFixtureFile,
  accountApiSchemas,
} from "@conveno/protocol/account-api";
import accountMe from "@conveno/protocol/fixtures/account-api/account-me.json" with {
  type: "json",
};
import authToken from "@conveno/protocol/fixtures/account-api/auth-token.json" with {
  type: "json",
};
import deviceBind from "@conveno/protocol/fixtures/account-api/device-bind.json" with {
  type: "json",
};
import deviceCode from "@conveno/protocol/fixtures/account-api/device-code.json" with {
  type: "json",
};
import deviceToken from "@conveno/protocol/fixtures/account-api/device-token.json" with {
  type: "json",
};
import { createLocalJWKSet, jwtVerify } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { revokeDevices } from "../../src/devices.ts";
import { BASE, formPost, makeTestApp, NOW, request, signedInUser, testEnv } from "./helpers.ts";

/**
 * The account API contract. packages/protocol/fixtures/account-api holds, for each endpoint the
 * open client uses, the request and the answer (success and error cases). The client's tests
 * replay them through its code; this file sends each request to the real Worker and checks that
 * the answer has the fixture's status, satisfies the same schema, adds no field the schema does
 * not list, and, for the deterministic ones, is the fixture's body verbatim.
 *
 * A fixture names the server state it needs in `setup`. Add the state to `SETUPS` when you add a
 * case; a case without one fails here.
 */

const FILES = [authToken, deviceBind, accountMe, deviceCode, deviceToken].map((f) =>
  AccountFixtureFile.parse(f),
);

const ID = "01KB0000000000000000000001";
const day = 86_400;
const nowSec = Math.floor(NOW / 1000);

type App = ReturnType<typeof makeTestApp>["app"];
type Deps = ReturnType<typeof makeTestApp>["deps"];
interface World {
  app: App;
  deps: Deps;
  /** Fills `{{refreshToken}}` and `{{deviceCode}}` in the fixture's request. */
  vars: { refreshToken: string; deviceCode: string };
}

const post = (app: App, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.fetch(
    request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    testEnv,
  );

async function newCode(app: App): Promise<{ device_code: string; user_code: string }> {
  const r = await post(app, "/api/auth/device/code", { client_id: "conveno-cli" });
  return (await r.json()) as { device_code: string; user_code: string };
}
const pollOnce = (app: App, deviceCode: string) =>
  post(app, "/api/auth/device/token", {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
    client_id: "conveno-cli",
  });

async function subscribe(userId: string, sub: Record<string, unknown>) {
  const cols = Object.keys(sub);
  await testEnv.DB.prepare(
    `INSERT INTO subscription (user_id, ${cols.join(", ")}, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, 0)`,
  )
    .bind(userId, ...Object.values(sub))
    .run();
}

/** An approved device code, as the user presses Allow in the browser. */
async function answered(w: World, user: { headers: Record<string, string> }, path: string) {
  const code = await newCode(w.app);
  w.vars.deviceCode = code.device_code;
  await w.app.fetch(
    request(`/device?user_code=${code.user_code}`, { headers: user.headers }),
    testEnv,
  );
  await w.app.fetch(formPost(path, { user_code: code.user_code }, user.headers), testEnv);
}

const SETUPS: Record<string, (w: World) => Promise<void>> = {
  none: async () => {},
  valid_session: async (w) => {
    w.vars.refreshToken = (await signedInUser(w.deps)).token;
  },
  free_session: async (w) => {
    w.vars.refreshToken = (await signedInUser(w.deps)).token;
  },
  pro_bound_session: async (w) => {
    const { user, token } = await signedInUser(w.deps);
    w.vars.refreshToken = token;
    await subscribe(user.id, { status: "active", current_period_end: nowSec + 30 * day });
    await testEnv.DB.prepare("INSERT INTO relay_reset (user_id, epoch, reset_at) VALUES (?, 2, 0)")
      .bind(user.id)
      .run();
    expect((await post(w.app, "/api/device/bind", { deviceId: ID }, bearer(token))).status).toBe(
      200,
    );
  },
  unknown_session: async (w) => {
    w.vars.refreshToken = "not-a-session-token";
  },
  expired_session: async (w) => {
    const { token } = await signedInUser(w.deps);
    w.vars.refreshToken = token;
    await testEnv.DB.prepare(`UPDATE session SET "expiresAt" = 1 WHERE token = ?`)
      .bind(token)
      .run();
  },
  revoked_device_session: async (w) => {
    const { user, token } = await signedInUser(w.deps);
    w.vars.refreshToken = token;
    expect((await post(w.app, "/api/device/bind", { deviceId: ID }, bearer(token))).status).toBe(
      200,
    );
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID, listedAt: 1_000 }], nowSec);
  },
  session_bound_to_device: async (w) => {
    const { token } = await signedInUser(w.deps);
    w.vars.refreshToken = token;
    expect((await post(w.app, "/api/device/bind", { deviceId: ID }, bearer(token))).status).toBe(
      200,
    );
  },
  session_bound_to_other_device: async (w) => {
    const { token } = await signedInUser(w.deps);
    w.vars.refreshToken = token;
    const other = "01KB0000000000000000000009";
    expect((await post(w.app, "/api/device/bind", { deviceId: other }, bearer(token))).status).toBe(
      200,
    );
  },
  revoked_device_id: async (w) => {
    const { user, token } = await signedInUser(w.deps);
    w.vars.refreshToken = token;
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID, listedAt: 1_000 }], nowSec);
  },
  trialing_session: async (w) => {
    const { user, token } = await signedInUser(w.deps, "Fixture User");
    w.vars.refreshToken = token;
    await subscribe(user.id, { status: "trialing", trial_end: nowSec + 3 * day });
  },
  active_canceling_session: async (w) => {
    const { user, token } = await signedInUser(w.deps, "Fixture User");
    w.vars.refreshToken = token;
    await subscribe(user.id, {
      status: "active",
      current_period_end: nowSec + 30 * day,
      cancel_at_period_end: 1,
    });
  },
  past_due_session: async (w) => {
    const { user, token } = await signedInUser(w.deps, "Fixture User");
    w.vars.refreshToken = token;
    await subscribe(user.id, {
      status: "past_due",
      current_period_end: nowSec + 30 * day,
      payment_failed_at: nowSec - day,
    });
  },
  device_pending: async (w) => {
    w.vars.deviceCode = (await newCode(w.app)).device_code;
  },
  device_polled_too_fast: async (w) => {
    w.vars.deviceCode = (await newCode(w.app)).device_code;
    expect(
      ((await (await pollOnce(w.app, w.vars.deviceCode)).json()) as { error: string }).error,
    ).toBe("authorization_pending");
  },
  device_approved: async (w) => {
    await answered(w, await signedInUser(w.deps), "/device/approve");
    // Better Auth enforces the polling interval; skip the wait the CLI would do.
    await testEnv.DB.prepare('UPDATE "deviceCode" SET "lastPolledAt" = NULL').run();
  },
  device_denied: async (w) => {
    await answered(w, await signedInUser(w.deps), "/device/deny");
    await testEnv.DB.prepare('UPDATE "deviceCode" SET "lastPolledAt" = NULL').run();
  },
  device_expired: async (w) => {
    w.vars.deviceCode = (await newCode(w.app)).device_code;
    await testEnv.DB.prepare('UPDATE "deviceCode" SET "expiresAt" = 0').run();
  },
};

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const fill = (s: string, vars: World["vars"]) =>
  s.replaceAll("{{refreshToken}}", vars.refreshToken).replaceAll("{{deviceCode}}", vars.deviceCode);

/** Top-level keys of an object schema, or null for one that is not an object. */
const knownKeys = (schema: unknown): string[] | null => {
  const shape = (schema as { shape?: Record<string, unknown> }).shape;
  return shape ? Object.keys(shape) : null;
};

/** Same keys, and the same type (or null) at each, recursively. Values are not compared. */
function sameShape(actual: unknown, want: unknown, at = "body"): void {
  if (want === null || typeof want !== "object") {
    expect(actual === null ? "null" : typeof actual, at).toBe(want === null ? "null" : typeof want);
    return;
  }
  expect(actual !== null && typeof actual === "object", at).toBe(true);
  expect(Object.keys(actual as object).sort(), at).toEqual(Object.keys(want).sort());
  for (const [k, v] of Object.entries(want))
    sameShape((actual as Record<string, unknown>)[k], v, `${at}.${k}`);
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(atob((jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")));

/** A 200 from /api/auth/token: a real signature and the documented claims, as the fixture has. */
async function checkAccessToken(app: App, got: string, want: string) {
  const jwks = await (await app.fetch(request("/api/auth/jwks"), testEnv)).json();
  const { payload } = await jwtVerify(got, createLocalJWKSet(jwks as never), {
    issuer: BASE,
    audience: ACCESS_TOKEN_AUDIENCE,
  });
  expect(AccessTokenClaims.safeParse(payload).success).toBe(true);
  const w = claimsOf(want);
  expect(Object.keys(payload).sort()).toEqual(Object.keys(w).sort());
  for (const k of ["plan", "did", "rep", "aud"]) expect(payload[k], k).toEqual(w[k]);
  expect((payload.exp as number) - (payload.iat as number)).toBe(
    (w.exp as number) - (w.iat as number),
  );
}

beforeAll(async () => {
  // The first call in a fresh workerd starts the Better Auth plugins and creates the signing key.
  const { app, deps } = makeTestApp();
  const { token } = await signedInUser(deps);
  await app.fetch(request("/api/auth/token", { headers: bearer(token) }), testEnv);
  await newCode(app);
}, 60_000);

describe("account API contract: the Worker answers every fixture", () => {
  it("has a setup for every fixture case", () => {
    for (const f of FILES)
      for (const c of f.cases) expect(SETUPS, `${f.endpoint}/${c.name}`).toHaveProperty(c.setup);
  });

  for (const file of FILES) {
    describe(file.endpoint, () => {
      for (const c of file.cases) it(c.name, () => replay(c), 30_000);
    });
  }
});

async function replay(c: AccountFixtureCase) {
  const { app, deps } = makeTestApp({ now: NOW });
  const w: World = { app, deps, vars: { refreshToken: "", deviceCode: "" } };
  const setup = SETUPS[c.setup];
  if (!setup) throw new Error(`no setup ${c.setup}`);
  await setup(w);

  const headers = Object.fromEntries(
    Object.entries(c.request.headers ?? {}).map(([k, v]) => [k, fill(v, w.vars)]),
  );
  const body =
    c.request.body === undefined ? undefined : fill(JSON.stringify(c.request.body), w.vars);
  const res = await app.fetch(
    request(c.request.path, { method: c.request.method, headers, ...(body ? { body } : {}) }),
    testEnv,
  );
  const got: unknown = await res.json();

  expect(res.status).toBe(c.response.status);
  const schema = accountApiSchemas[c.response.schema];
  expect(schema.safeParse(got).success, JSON.stringify(got)).toBe(true);
  const keys = knownKeys(schema);
  if (keys)
    for (const k of Object.keys(got as object)) expect(keys, `unlisted field ${k}`).toContain(k);

  if (c.response.exact) {
    expect(got).toEqual(c.response.body);
  } else if (c.response.schema === "AuthTokenResponse") {
    await checkAccessToken(
      app,
      (got as { token: string }).token,
      (c.response.body as { token: string }).token,
    );
  } else if (c.response.schema === "AccountMeResponse") {
    sameShape(got, c.response.body);
    for (const k of ["plan", "status", "cancelAtPeriodEnd", "paymentFailed"]) {
      expect((got as Record<string, unknown>)[k], k).toEqual(
        (c.response.body as Record<string, unknown>)[k],
      );
    }
  } else {
    sameShape(got, c.response.body);
  }
}
