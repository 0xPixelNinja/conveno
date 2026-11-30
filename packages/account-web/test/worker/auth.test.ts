import { createLocalJWKSet, jwtVerify } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { CLI_CLIENT_ID, TOKEN_AUDIENCE } from "../../src/auth-options.ts";
import worker from "../../src/index.ts";
import { BASE, formPost, makeTestApp, NOW, request, signedInUser, testEnv } from "./helpers.ts";

async function verify(app: ReturnType<typeof makeTestApp>["app"], token: string) {
  const jwks = await (await app.fetch(request("/api/auth/jwks"), testEnv)).json();
  return jwtVerify(token, createLocalJWKSet(jwks as never), {
    issuer: BASE,
    audience: TOKEN_AUDIENCE,
  });
}

const getToken = async (app: ReturnType<typeof makeTestApp>["app"], bearer: string) => {
  const r = await app.fetch(
    request("/api/auth/token", { headers: { authorization: `Bearer ${bearer}` } }),
    testEnv,
  );
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
};

// The first sign-in, device code and token mint in a fresh workerd start the Better Auth plugins,
// create the signing key and warm D1. On a cold Windows runner that took longer than a test's 5 s,
// and it landed on whichever test ran it first. Do it once here, with its own hook timeout.
beforeAll(async () => {
  const { app, deps } = makeTestApp();
  const { token } = await signedInUser(deps);
  await getToken(app, token);
  await app.fetch(
    request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
    }),
    testEnv,
  );
}, 60_000);

describe("Better Auth is mounted", () => {
  it("serves the JWKS the relay verifies tokens with", async () => {
    const r = await worker.fetch(request("/api/auth/jwks"), testEnv);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { keys: { kty: string; kid: string; crv?: string }[] };
    expect(body.keys.length).toBeGreaterThan(0);
    expect(body.keys[0]?.kty).toBe("OKP");
    expect(body.keys[0]?.kid).toBeTruthy();
  });

  it("answers the health check", async () => {
    const r = await worker.fetch(request("/healthz"), testEnv);
    expect(await r.json()).toEqual({ ok: true });
  });

  it("starts GitHub sign-in with the callback the owner registers", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(formPost("/account/signin/github", { next: "/account" }), testEnv);
    expect(r.status).toBe(303);
    const location = new URL(r.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("test-github-client-id");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://api.conveno.dev/api/auth/callback/github",
    );
    // The state cookie is shared with the whole conveno.dev domain.
    const cookies = r.headers.getSetCookie().join("\n");
    expect(cookies).toContain("conveno.state");
  });

  it("refuses a form post from another origin", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(
      formPost("/account/signin/github", {}, { origin: "https://evil.example" }),
      testEnv,
    );
    expect(r.status).toBe(403);
  });

  it("uses cookies on .conveno.dev for the session", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(formPost("/account/signin/github", {}), testEnv);
    expect(r.headers.getSetCookie().join("\n")).toMatch(/Domain=\.conveno\.dev/i);
  });

  it("registers passkeys for the conveno.dev relying party", async () => {
    const { app, deps } = makeTestApp();
    const { headers } = await signedInUser(deps);
    const r = await app.fetch(
      request("/api/auth/passkey/generate-register-options", { headers }),
      testEnv,
    );
    expect(r.status).toBe(200);
    const options = (await r.json()) as { rp: { id: string; name: string }; challenge: string };
    expect(options.rp.id).toBe("conveno.dev");
    expect(options.rp.name).toBe("Conveno");
    expect(options.challenge).toBeTruthy();
  });
});

describe("access token", () => {
  it("carries sub, plan, rep, exp, iss and aud, and no personal data", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps, "Ada Lovelace");
    const jwt = await getToken(app, token);
    const { payload, protectedHeader } = await verify(app, jwt);
    expect(protectedHeader.alg).toBe("EdDSA");
    expect(payload.sub).toBe(user.id);
    expect(payload.plan).toBe("free");
    expect(payload.iss).toBe(BASE);
    expect(payload.aud).toBe(TOKEN_AUDIENCE);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(15 * 60);
    // `rep` is the relay epoch: how many times the owner reset the devices (none yet).
    expect(payload.rep).toBe(0);
    expect(Object.keys(payload).sort()).toEqual(["aud", "exp", "iat", "iss", "plan", "rep", "sub"]);
    expect(JSON.stringify(payload)).not.toContain("Ada");
    expect(JSON.stringify(payload)).not.toContain("@");
  });

  it("says pro for a trialing user and free again once the trial ends", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const trialEnd = Math.floor(NOW / 1000) + 5 * 86_400;
    await testEnv.DB.prepare(
      `INSERT INTO subscription (user_id, stripe_customer_id, status, trial_end, updated_at)
       VALUES (?, 'cus_a', 'trialing', ?, 0)`,
    )
      .bind(user.id, trialEnd)
      .run();
    expect((await verify(app, await getToken(app, token))).payload.plan).toBe("pro");

    // The same row, read after the trial end with no webhook yet.
    const late = makeTestApp({ now: (trialEnd + 60) * 1000 });
    const jwt = await getToken(late.app, token);
    const { payload } = await jwtVerify(
      jwt,
      createLocalJWKSet(
        (await (await late.app.fetch(request("/api/auth/jwks"), testEnv)).json()) as never,
      ),
      { issuer: BASE, audience: TOKEN_AUDIENCE },
    );
    expect(payload.plan).toBe("free");
  });

  it("rejects a token after it expires", async () => {
    const { app, deps } = makeTestApp();
    const { token } = await signedInUser(deps);
    const jwt = await getToken(app, token);
    const jwks = await (await app.fetch(request("/api/auth/jwks"), testEnv)).json();
    await expect(
      jwtVerify(jwt, createLocalJWKSet(jwks as never), {
        issuer: BASE,
        audience: TOKEN_AUDIENCE,
        currentDate: new Date(Date.now() + 60 * 60 * 1000),
      }),
    ).rejects.toThrow(/exp/);
  });

  it("refuses a token request without a session", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(request("/api/auth/token"), testEnv);
    expect(r.status).toBe(401);
  });
});

describe("conveno logout", () => {
  it("revokes the refresh token on the server", async () => {
    const { app, deps } = makeTestApp();
    const { token } = await signedInUser(deps);
    await getToken(app, token);
    const out = await app.fetch(
      request("/api/auth/sign-out", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          origin: BASE,
        },
        body: "{}",
      }),
      testEnv,
    );
    expect(out.status).toBe(200);
    const after = await app.fetch(
      request("/api/auth/token", { headers: { authorization: `Bearer ${token}` } }),
      testEnv,
    );
    expect(after.status).toBe(401);
  });
});

describe("device authorization for conveno login", () => {
  it("runs the whole flow and ends with an access token", async () => {
    const { app, deps } = makeTestApp();
    const { user, headers } = await signedInUser(deps);

    const codeRes = await app.fetch(
      request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
      }),
      testEnv,
    );
    expect(codeRes.status).toBe(200);
    const code = (await codeRes.json()) as {
      device_code: string;
      user_code: string;
      verification_uri: string;
      verification_uri_complete: string;
      interval: number;
      expires_in: number;
    };
    expect(code.verification_uri).toBe("https://api.conveno.dev/device");
    expect(code.verification_uri_complete).toContain("user_code=");
    expect(code.interval).toBe(5);

    const poll = () =>
      app.fetch(
        request("/api/auth/device/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: code.device_code,
            client_id: CLI_CLIENT_ID,
          }),
        }),
        testEnv,
      );

    const pending = await poll();
    expect(pending.status).toBe(400);
    expect(((await pending.json()) as { error: string }).error).toBe("authorization_pending");

    // The user opens the page, sees the code and presses the button.
    const page = await app.fetch(
      request(`/device?user_code=${code.user_code}`, { headers }),
      testEnv,
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(code.user_code);
    const approve = await app.fetch(
      formPost("/device/approve", { user_code: code.user_code }, headers),
      testEnv,
    );
    expect(await approve.text()).toContain("Terminal connected");

    // Better Auth enforces the 5 second interval; skip the wait the CLI would do.
    await testEnv.DB.prepare('UPDATE "deviceCode" SET "lastPolledAt" = NULL').run();
    const done = await poll();
    expect(done.status).toBe(200);
    const tokens = (await done.json()) as { access_token: string; token_type: string };
    expect(tokens.access_token).toBeTruthy();

    // The session token is the CLI's refresh token; it buys a JWT at any time.
    const { payload } = await verify(app, await getToken(app, tokens.access_token));
    expect(payload.sub).toBe(user.id);
  });

  it("refuses a client id other than the CLI's", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(
      request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: "something-else" }),
      }),
      testEnv,
    );
    expect(r.status).toBe(400);
  });

  it("denies a code when the user presses No", async () => {
    const { app, deps } = makeTestApp();
    const { headers } = await signedInUser(deps);
    const code = (await (
      await app.fetch(
        request("/api/auth/device/code", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
        }),
        testEnv,
      )
    ).json()) as { device_code: string; user_code: string };
    await app.fetch(request(`/device?user_code=${code.user_code}`, { headers }), testEnv);
    const deny = await app.fetch(
      formPost("/device/deny", { user_code: code.user_code }, headers),
      testEnv,
    );
    expect(await deny.text()).toContain("Request denied");
    const r = await app.fetch(
      request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: code.device_code,
          client_id: CLI_CLIENT_ID,
        }),
      }),
      testEnv,
    );
    expect(((await r.json()) as { error: string }).error).toBe("access_denied");
  });

  it("asks a signed-out user to sign in before showing a code", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(request("/device?user_code=ABCD1234"), testEnv);
    const text = await r.text();
    expect(text).toContain("Continue with GitHub");
    expect(text).toContain("/device?user_code=ABCD1234");
  });
});
