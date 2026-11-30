import { createLocalJWKSet, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { createAuth } from "../../src/auth.ts";
import { TOKEN_AUDIENCE } from "../../src/auth-options.ts";
import { BASE, makeTestApp, request, signedInUser, testEnv } from "./helpers.ts";

type App = ReturnType<typeof makeTestApp>["app"];

const ID_A = "01KB0000000000000000000001";
const ID_B = "01KB0000000000000000000002";
const ID_C = "01KB0000000000000000000003";

const post = (app: App, path: string, bearer: string, body: unknown) =>
  app.fetch(
    request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    testEnv,
  );

async function claims(app: App, bearer: string) {
  const r = await app.fetch(
    request("/api/auth/token", { headers: { authorization: `Bearer ${bearer}` } }),
    testEnv,
  );
  if (r.status !== 200) return { status: r.status };
  const { token } = (await r.json()) as { token: string };
  const jwks = await (await app.fetch(request("/api/auth/jwks"), testEnv)).json();
  const { payload } = await jwtVerify(token, createLocalJWKSet(jwks as never), {
    issuer: BASE,
    audience: TOKEN_AUDIENCE,
  });
  return { status: 200, payload };
}

/** A second CLI session for the same user, as from `conveno login` on another machine. */
async function secondSession(deps: ReturnType<typeof makeTestApp>["deps"], userId: string) {
  const ctx = await createAuth(testEnv, deps).$context;
  return (await ctx.internalAdapter.createSession(userId)).token;
}

describe("relay device binding", () => {
  it("binds a session to one device id, which the access token then carries as did", async () => {
    const { app, deps } = makeTestApp();
    const { token } = await signedInUser(deps);
    expect((await claims(app, token)).payload?.did).toBeUndefined();
    expect((await post(app, "/api/device/bind", token, { deviceId: ID_A })).status).toBe(200);
    expect((await claims(app, token)).payload?.did).toBe(ID_A);
    // The same id again is fine; another id is refused: a session is one device for good.
    expect((await post(app, "/api/device/bind", token, { deviceId: ID_A })).status).toBe(200);
    expect((await post(app, "/api/device/bind", token, { deviceId: ID_B })).status).toBe(409);
    expect((await post(app, "/api/device/bind", token, { deviceId: "nope" })).status).toBe(400);
  });

  it("revoking a device deletes its sessions and refuses its id from then on", async () => {
    const { app, deps } = makeTestApp();
    const { user, token: honest } = await signedInUser(deps);
    const stolen = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", honest, { deviceId: ID_A })).status).toBe(200);
    expect((await post(app, "/api/device/bind", stolen, { deviceId: ID_B })).status).toBe(200);
    const r = await post(app, "/api/device/revoke", honest, { deviceId: ID_B });
    expect(r.status).toBe(200);
    // The stolen device's refresh token no longer buys access tokens.
    expect((await claims(app, stolen)).status).toBe(401);
    // A fresh login cannot bind the revoked id again.
    const relogin = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", relogin, { deviceId: ID_B })).status).toBe(403);
    // The honest device is untouched.
    expect((await claims(app, honest)).payload?.did).toBe(ID_A);
  });

  it("refuses a revoke from an unbound or revoked session, or of oneself", async () => {
    const { app, deps } = makeTestApp();
    const { user, token: unbound } = await signedInUser(deps);
    expect((await post(app, "/api/device/revoke", unbound, { deviceId: ID_A })).status).toBe(403);
    const a = await secondSession(deps, user.id);
    const b = await secondSession(deps, user.id);
    await post(app, "/api/device/bind", a, { deviceId: ID_A });
    await post(app, "/api/device/bind", b, { deviceId: ID_C });
    expect((await post(app, "/api/device/revoke", a, { deviceId: ID_A })).status).toBe(400);
    expect((await post(app, "/api/device/revoke", a, { deviceId: ID_C })).status).toBe(200);
  });

  it("needs a Bearer token, not a cookie", async () => {
    const { app, deps } = makeTestApp();
    const { token } = await signedInUser(deps);
    const r = await app.fetch(
      request("/api/device/bind", {
        method: "POST",
        headers: { cookie: `conveno.session_token=${token}`, "content-type": "application/json" },
        body: JSON.stringify({ deviceId: ID_A }),
      }),
      testEnv,
    );
    expect(r.status).toBe(401);
  });
});
