import { createLocalJWKSet, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { createAuth } from "../../src/auth.ts";
import { CLI_CLIENT_ID, TOKEN_AUDIENCE } from "../../src/auth-options.ts";
import {
  forgetDevices,
  recordPasskeySignIn,
  recordRelayReset,
  revokeDevices,
} from "../../src/devices.ts";
import { RelayHooks } from "../../src/index.ts";
import {
  BASE,
  formPost,
  makeTestApp,
  browserCookie as rawCookie,
  request,
  signedInUser,
  signedInWith,
  testEnv,
} from "./helpers.ts";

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

  it("has no user-callable revoke: a login cannot bind an id and revoke the real devices", async () => {
    const { app, deps } = makeTestApp();
    const { user, token: honest } = await signedInUser(deps);
    const attacker = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", honest, { deviceId: ID_A })).status).toBe(200);
    // Any signed-in session can bind a fresh id of its own...
    expect((await post(app, "/api/device/bind", attacker, { deviceId: ID_B })).status).toBe(200);
    // ...but there is no route to revoke another device with it.
    expect((await post(app, "/api/device/revoke", attacker, { deviceId: ID_A })).status).not.toBe(
      200,
    );
    expect((await claims(app, honest)).payload?.did).toBe(ID_A);
    // A is not revoked: a new login can still bind it.
    const relogin = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", relogin, { deviceId: ID_A })).status).toBe(200);
  });

  it("a revocation the relay reports deletes the device's sessions and refuses its id", async () => {
    const { app, deps } = makeTestApp();
    const { user, token: honest } = await signedInUser(deps);
    const stolen = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", honest, { deviceId: ID_A })).status).toBe(200);
    expect((await post(app, "/api/device/bind", stolen, { deviceId: ID_B })).status).toBe(200);
    // As RelayHooks.revokeDevices does when the relay stores a list that revokes B.
    await revokeDevices(
      testEnv.DB,
      user.id,
      [
        { deviceId: ID_B, listedAt: 1_000 },
        { deviceId: "not-an-id", listedAt: 1_000 },
      ],
      1,
    );
    // The stolen device's refresh token no longer buys access tokens.
    expect((await claims(app, stolen)).status).toBe(401);
    // A fresh login cannot bind the revoked id again.
    const relogin = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", relogin, { deviceId: ID_B })).status).toBe(403);
    // The honest device is untouched, also when the relay reports B again.
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID_B, listedAt: 2_000 }], 2);
    expect((await claims(app, honest)).payload?.did).toBe(ID_A);
  });

  it("the account service exposes the relay's hook only as a named entrypoint", () => {
    expect(Object.getOwnPropertyNames(RelayHooks.prototype)).toContain("revokeDevices");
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

/** The session cookie a browser holds after signing in with GitHub. */
const browserCookie = (deps: ReturnType<typeof makeTestApp>["deps"], token: string) =>
  signedInWith(deps, token, "github");

type Relay = {
  resetAccount(id: string, epoch: number): Promise<number>;
  resets(): Promise<string[]>;
  epochOf(id: string): Promise<number | undefined>;
  failNext(): Promise<void>;
  deleted(): Promise<string[]>;
  raiseEpoch(id: string, epoch: number): Promise<void>;
};
const relay = () => (testEnv as unknown as { RELAY: Relay }).RELAY;

describe("reset devices", () => {
  async function setup(now?: number) {
    const t = makeTestApp(now === undefined ? {} : { now });
    const { user, token } = await signedInUser(t.deps);
    const device = await secondSession(t.deps, user.id);
    expect((await post(t.app, "/api/device/bind", device, { deviceId: ID_A })).status).toBe(200);
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID_C, listedAt: 1_000 }], 1);
    const cookie = await browserCookie(t.deps, token);
    return { ...t, user, token, device, cookie };
  }

  it("after a fresh browser sign-in: ends every device login, forgets revocations, resets the relay", async () => {
    const { app, user, device, cookie } = await setup();
    const r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?reset=1");
    expect(await relay().resets()).toContain(user.id);
    // The device must sign in again; the id the thief had revoked can be bound again.
    expect((await claims(app, device)).status).toBe(401);
    const relogin = await secondSession(makeTestApp().deps, user.id);
    expect((await post(app, "/api/device/bind", relogin, { deviceId: ID_C })).status).toBe(200);
  });

  it("ends every other session, bound or not, and unbinds the one that reset", async () => {
    const { app, deps, user, token, cookie } = await setup();
    // The owner's own browser session was bound to a device (a cookie token used as Bearer).
    expect((await post(app, "/api/device/bind", token, { deviceId: ID_B })).status).toBe(200);
    // A stolen laptop's browser login and an unbound CLI login: neither is bound to a device.
    const stolenBrowser = await secondSession(deps, user.id);
    const unboundCli = await secondSession(deps, user.id);
    const r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?reset=1");
    for (const s of [stolenBrowser, unboundCli]) {
      expect((await claims(app, s)).status).toBe(401);
      expect((await post(app, "/api/device/bind", s, { deviceId: ID_C })).status).toBe(401);
    }
    // The session that reset stays signed in, but its tokens no longer name a device: the relay
    // refuses them until it binds a new one.
    const own = await claims(app, token);
    expect(own.status).toBe(200);
    expect(own.payload?.did).toBeUndefined();
  });

  it("ignores a revocation report for a list from before the reset, even one that races it", async () => {
    const { deps, user } = await setup();
    const { app } = makeTestApp();
    const keep = await secondSession(deps, user.id);
    const keepId = (
      await testEnv.DB.prepare("SELECT id FROM session WHERE token = ?")
        .bind(keep)
        .first<{ id: string }>()
    )?.id as string;
    // The relay stored a thief's revocation of the owner's A at t=5000, then the owner resets.
    await forgetDevices(testEnv.DB, user.id, keepId);
    // The report arrives between the account side of the reset and the relay's.
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID_A, listedAt: 5_000 }], 1);
    await recordRelayReset(testEnv.DB, user.id, 6_000);
    // ...and again later, from the relay's retry.
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID_A, listedAt: 5_000 }], 2);
    expect((await post(app, "/api/device/bind", keep, { deviceId: ID_A })).status).toBe(200);
    // A revocation in a list stored after the reset still counts.
    await revokeDevices(testEnv.DB, user.id, [{ deviceId: ID_B, listedAt: 6_001 }], 3);
    const relogin = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", relogin, { deviceId: ID_B })).status).toBe(403);
  });

  it("needs a sign-in from the last 5 minutes", async () => {
    const { app, user, device, cookie } = await setup(Date.now() + 6 * 60_000);
    const r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=reset-reauth");
    expect(await relay().resets()).not.toContain(user.id);
    expect((await claims(app, device)).status).toBe(200);
  });

  it("refuses a device's CLI login, even a new one, and a missing confirmation", async () => {
    const { app, user, device, cookie } = await setup();
    const bearer = { authorization: `Bearer ${device}` };
    let r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, bearer),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=reset-reauth");
    r = await app.fetch(formPost("/account/reset-devices", { confirm: "" }, { cookie }), testEnv);
    expect(r.headers.get("location")).toBe("/account?error=reset-confirm");
    expect(await relay().resets()).not.toContain(user.id);
  });

  it("ends the logins first, says the relay was not reset, and a second reset finishes", async () => {
    const { app, user, device, cookie } = await setup();
    await relay().failNext();
    let r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=reset-relay");
    expect(await relay().resets()).not.toContain(user.id);
    // The account side is done: the device's login is gone.
    expect((await claims(app, device)).status).toBe(401);
    r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?reset=1");
    expect(await relay().resets()).toContain(user.id);
    expect(await relay().epochOf(user.id)).toBe(2);
  });

  it("puts the relay's deletion marker back when the account was deleted during the reset", async () => {
    const { app, user, cookie } = await setup();
    // The account is deleted while the reset is on its way to the relay.
    await testEnv.DB.prepare(
      `CREATE TRIGGER gone_${user.id.replace(/[^A-Za-z0-9]/g, "")} AFTER INSERT ON relay_reset WHEN new.user_id = '${user.id}'
       BEGIN DELETE FROM "user" WHERE id = new.user_id; END`,
    ).run();
    const r = await app.fetch(
      formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account");
    expect(await relay().resets()).toContain(user.id);
    expect(await relay().deleted()).toContain(user.id);
  });

  it("counts the reset in the relay epoch every token carries", async () => {
    const { app, user, token, cookie } = await setup();
    expect((await claims(app, token)).payload?.rep).toBe(0);
    await app.fetch(formPost("/account/reset-devices", { confirm: "reset" }, { cookie }), testEnv);
    // The relay refuses tokens with a lower epoch, whatever their iat.
    expect(await relay().epochOf(user.id)).toBe(1);
    expect((await claims(app, token)).payload?.rep).toBe(1);
    await app.fetch(formPost("/account/reset-devices", { confirm: "reset" }, { cookie }), testEnv);
    expect(await relay().epochOf(user.id)).toBe(2);
    expect((await claims(app, token)).payload?.rep).toBe(2);
  });

  it("ends a conveno login code that was approved but not yet picked up", async () => {
    const { app, cookie, user } = await setup();
    const codeRes = await app.fetch(
      request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
      }),
      testEnv,
    );
    const code = (await codeRes.json()) as { device_code: string; user_code: string };
    // A thief with a session approves a login for a terminal of their own...
    const thief = await secondSession(makeTestApp().deps, user.id);
    await app.fetch(
      request(`/device?user_code=${code.user_code}`, {
        headers: { authorization: `Bearer ${thief}` },
      }),
      testEnv,
    );
    const approve = await app.fetch(
      formPost(
        "/device/approve",
        { user_code: code.user_code },
        { authorization: `Bearer ${thief}` },
      ),
      testEnv,
    );
    expect(await approve.text()).toContain("Terminal connected");
    // ...and the owner resets before the terminal polls.
    await app.fetch(formPost("/account/reset-devices", { confirm: "reset" }, { cookie }), testEnv);
    await testEnv.DB.prepare('UPDATE "deviceCode" SET "lastPolledAt" = NULL').run();
    const poll = await app.fetch(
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
    expect(poll.status).not.toBe(200);
    const n = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM "deviceCode" WHERE "userId" = ?')
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("says the relay was reset when only recording the reset fails", async () => {
    const { app, user, cookie } = await setup();
    const trigger = `norecord_${user.id.replace(/[^A-Za-z0-9]/g, "")}`;
    await testEnv.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE UPDATE OF reset_at ON relay_reset WHEN new.user_id = '${user.id}' BEGIN SELECT RAISE(ABORT, 'no'); END`,
    ).run();
    try {
      const r = await app.fetch(
        formPost("/account/reset-devices", { confirm: "reset" }, { cookie }),
        testEnv,
      );
      expect(r.headers.get("location")).toBe("/account?error=reset-record");
      expect(await relay().resets()).toContain(user.id);
      const page = await (
        await app.fetch(request("/account?error=reset-record", { headers: { cookie } }), testEnv)
      ).text();
      expect(page).toContain("the relay was reset");
      expect(page).toContain("Reset again to finish");
      expect(page).not.toContain("could not be reset");
    } finally {
      await testEnv.DB.prepare(`DROP TRIGGER ${trigger}`).run();
    }
  });
});

describe("conveno login during a reset", () => {
  /** A device code approved by a session of `userId`, ready to be exchanged. */
  async function approvedCode(app: App, userId: string) {
    const codeRes = await app.fetch(
      request("/api/auth/device/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
      }),
      testEnv,
    );
    const code = (await codeRes.json()) as { device_code: string; user_code: string };
    const approver = await secondSession(makeTestApp().deps, userId);
    await app.fetch(
      request(`/device?user_code=${code.user_code}`, {
        headers: { authorization: `Bearer ${approver}` },
      }),
      testEnv,
    );
    await app.fetch(
      formPost(
        "/device/approve",
        { user_code: code.user_code },
        { authorization: `Bearer ${approver}` },
      ),
      testEnv,
    );
    await testEnv.DB.prepare('UPDATE "deviceCode" SET "lastPolledAt" = NULL WHERE "deviceCode" = ?')
      .bind(code.device_code)
      .run();
    return code.device_code;
  }

  const exchange = (app: App, deviceCode: string) =>
    app.fetch(
      request("/api/auth/device/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: deviceCode,
          client_id: CLI_CLIENT_ID,
        }),
      }),
      testEnv,
    );

  const sessionCount = async (userId: string) =>
    (
      await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM session WHERE "userId" = ?')
        .bind(userId)
        .first<{ n: number }>()
    )?.n;

  it("gives a session when nothing happens in between", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const r = await exchange(app, await approvedCode(app, user.id));
    expect(r.status).toBe(200);
    const { access_token } = (await r.json()) as { access_token: string };
    expect((await claims(app, access_token)).status).toBe(200);
  });

  for (const [what, sql] of [
    [
      "a reset raised the epoch",
      `INSERT INTO relay_reset (user_id, epoch) VALUES (new."userId", 1)
       ON CONFLICT (user_id) DO UPDATE SET epoch = epoch + 1`,
    ],
    ["a reset ended the session", "DELETE FROM session WHERE id = new.id"],
  ] as const) {
    it(`leaves no session when ${what} between the code's claim and the session`, async () => {
      const { app, deps } = makeTestApp();
      const { user } = await signedInUser(deps);
      const deviceCode = await approvedCode(app, user.id);
      const before = await sessionCount(user.id);
      const trigger = `login_${user.id.replace(/[^A-Za-z0-9]/g, "")}`;
      await testEnv.DB.prepare(
        `CREATE TRIGGER ${trigger} AFTER INSERT ON session WHEN new."userId" = '${user.id}' BEGIN ${sql}; END`,
      ).run();
      try {
        const r = await exchange(app, deviceCode);
        expect(r.status).toBe(400);
        expect(((await r.json()) as { error: string }).error).toBe("access_denied");
      } finally {
        await testEnv.DB.prepare(`DROP TRIGGER ${trigger}`).run();
      }
      expect(await sessionCount(user.id)).toBe(before);
    });
  }
});

async function withPasskey(userId: string, id: string, name: string) {
  await testEnv.DB.prepare(
    `INSERT INTO passkey (id, name, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp", "createdAt")
     VALUES (?, ?, 'pk', ?, ?, 0, 'multiDevice', 0, '2026-11-01T00:00:00.000Z')`,
  )
    .bind(id, name, userId, `cred-${id}`)
    .run();
}

const passkeyCount = async (id: string) =>
  (
    await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM passkey WHERE id = ?")
      .bind(id)
      .first<{ n: number }>()
  )?.n;

const sessionIdOf = async (token: string) =>
  (
    await testEnv.DB.prepare("SELECT id FROM session WHERE token = ?")
      .bind(token)
      .first<{ id: string }>()
  )?.id ?? "";

describe("passkeys in the reset", () => {
  it("lists the passkeys to tick, marks the one this browser signed in with, deletes the ticked ones", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    await withPasskey(user.id, `own-${user.id}`, "my laptop");
    await withPasskey(user.id, `thief-${user.id}`, "added by a thief");
    expect(
      await recordPasskeySignIn(testEnv.DB, await sessionIdOf(token), `cred-own-${user.id}`),
    ).toBe(true);
    const passkeyCookie = await rawCookie(deps, token);
    const page = await (
      await app.fetch(request("/account", { headers: { cookie: passkeyCookie } }), testEnv)
    ).text();
    expect(page).toContain(`name="passkey" value="thief-${user.id}"`);
    expect(page).toContain(
      'my laptop <span class="quiet">multiDevice, added 2026-11-01, you signed in with this one',
    );
    expect(page).toContain("(you signed in with this one)");

    // A passkey sign-in does not count: only GitHub can reset or remove passkeys.
    let r = await app.fetch(
      formPost(
        "/account/reset-devices",
        { confirm: "reset", passkey: [`own-${user.id}`] },
        { cookie: passkeyCookie },
      ),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=reset-reauth");
    expect(await passkeyCount(`own-${user.id}`)).toBe(1);

    const cookie = await browserCookie(deps, await secondSession(deps, user.id));
    r = await app.fetch(
      formPost(
        "/account/reset-devices",
        { confirm: "reset", passkey: [`thief-${user.id}`] },
        { cookie },
      ),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?reset=1");
    expect(await passkeyCount(`thief-${user.id}`)).toBe(0);
    expect(await passkeyCount(`own-${user.id}`)).toBe(1);
  });

  it("deletes ticked passkeys only of the user who resets", async () => {
    const { deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const other = await signedInUser(deps);
    await withPasskey(other.user.id, `pk-${other.user.id}`, "theirs");
    await forgetDevices(testEnv.DB, user.id, await sessionIdOf(token), [`pk-${other.user.id}`]);
    expect(await passkeyCount(`pk-${other.user.id}`)).toBe(1);
  });
});

describe("passkeys after a reset", () => {
  it("lists the passkeys with a delete button, and the reset notice says to check them", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    await withPasskey(user.id, `pk-${user.id}`, "thief's key");
    const cookie = await browserCookie(deps, token);
    const page = await (
      await app.fetch(request("/account?reset=1", { headers: { cookie } }), testEnv)
    ).text();
    expect(page).toContain("thief&#39;s key");
    expect(page).toContain('action="/account/passkey/delete"');
    expect(page).toContain("delete any you did not add yourself");
  });

  it("deletes one of the user's own passkeys, only after a fresh sign-in", async () => {
    const fresh = makeTestApp();
    const { user, token } = await signedInUser(fresh.deps);
    const other = await signedInUser(fresh.deps);
    await withPasskey(user.id, `pk-${user.id}`, "mine");
    await withPasskey(other.user.id, `pk-${other.user.id}`, "theirs");
    const cookie = await browserCookie(fresh.deps, token);
    const count = passkeyCount;

    // An old session may not.
    const stale = makeTestApp({ now: Date.now() + 6 * 60_000 });
    let r = await stale.app.fetch(
      formPost("/account/passkey/delete", { id: `pk-${user.id}` }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=passkey-reauth");
    expect(await count(`pk-${user.id}`)).toBe(1);
    // Another user's passkey is out of reach.
    r = await fresh.app.fetch(
      formPost("/account/passkey/delete", { id: `pk-${other.user.id}` }, { cookie }),
      testEnv,
    );
    expect(await count(`pk-${other.user.id}`)).toBe(1);
    r = await fresh.app.fetch(
      formPost("/account/passkey/delete", { id: `pk-${user.id}` }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?passkey=deleted");
    expect(await count(`pk-${user.id}`)).toBe(0);
  });
});

describe("deleting a passkey later", () => {
  it("ends every other sign-in and login code and raises the relay epoch, keeping the device list", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    await withPasskey(user.id, `pk-${user.id}`, "used by a thief");
    // A session the passkey may have opened, already bound to a relay device.
    const thief = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", thief, { deviceId: ID_B })).status).toBe(200);
    await testEnv.DB.prepare(
      `INSERT INTO "deviceCode" (id, "deviceCode", "userCode", "userId", "expiresAt", status) VALUES (?, ?, ?, ?, 0, 'approved')`,
    )
      .bind(`dc-${user.id}`, `dev-${user.id}`, `U-${user.id}`, user.id)
      .run();
    const cookie = await browserCookie(deps, token);
    expect((await claims(app, token)).payload?.rep).toBe(0);

    const r = await app.fetch(
      formPost("/account/passkey/delete", { id: `pk-${user.id}` }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?passkey=deleted");
    expect(await passkeyCount(`pk-${user.id}`)).toBe(0);
    expect((await claims(app, thief)).status).toBe(401);
    const codes = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM "deviceCode" WHERE "userId" = ?',
    )
      .bind(user.id)
      .first<{ n: number }>();
    expect(codes?.n).toBe(0);
    // The relay refuses tokens below the new epoch; new tokens carry it.
    expect(await relay().epochOf(user.id)).toBe(1);
    expect((await claims(app, token)).payload?.rep).toBe(1);
    // The relay's device list and the revoked ids stay: devices sign in again and reconnect.
    const relogin = await secondSession(deps, user.id);
    expect((await post(app, "/api/device/bind", relogin, { deviceId: ID_A })).status).toBe(200);
    expect(await relay().resets()).not.toContain(user.id);
  });

  it("commits the deletion first, says when the relay was not told, and tells it again", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    await withPasskey(user.id, `pk-${user.id}`, "used by a thief");
    const other = await secondSession(deps, user.id);
    const cookie = await browserCookie(deps, token);
    await relay().failNext();
    let r = await app.fetch(
      formPost("/account/passkey/delete", { id: `pk-${user.id}` }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=passkey-relay");
    expect(await passkeyCount(`pk-${user.id}`)).toBe(0);
    expect((await claims(app, other)).status).toBe(401);
    expect((await claims(app, token)).payload?.rep).toBe(1);
    expect(await relay().epochOf(user.id)).toBeUndefined();
    const page = await (
      await app.fetch(request("/account?error=passkey-relay", { headers: { cookie } }), testEnv)
    ).text();
    expect(page).toContain('action="/account/relay-epoch"');
    r = await app.fetch(formPost("/account/relay-epoch", {}, { cookie }), testEnv);
    expect(r.headers.get("location")).toBe("/account?passkey=deleted");
    expect(await relay().epochOf(user.id)).toBe(1);
  });

  it("tells the relay nothing when the deletion itself fails", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    await withPasskey(user.id, `pk-${user.id}`, "kept");
    const other = await secondSession(deps, user.id);
    const cookie = await browserCookie(deps, token);
    const trigger = `keep_pk_${user.id.replace(/[^A-Za-z0-9]/g, "")}`;
    await testEnv.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE DELETE ON passkey WHEN old."userId" = '${user.id}' BEGIN SELECT RAISE(ABORT, 'kept'); END`,
    ).run();
    try {
      const r = await app.fetch(
        formPost("/account/passkey/delete", { id: `pk-${user.id}` }, { cookie }),
        testEnv,
      );
      expect(r.headers.get("location")).toBe("/account?error=passkey");
    } finally {
      await testEnv.DB.prepare(`DROP TRIGGER ${trigger}`).run();
    }
    expect(await passkeyCount(`pk-${user.id}`)).toBe(1);
    expect((await claims(app, other)).status).toBe(200);
    expect((await claims(app, token)).payload?.rep).toBe(0);
    expect(await relay().epochOf(user.id)).toBeUndefined();
  });

  it("needs a GitHub sign-in: a passkey sign-in or a CLI login cannot delete passkeys", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    await withPasskey(user.id, `pk-${user.id}`, "the owner's");
    await withPasskey(user.id, `thief-${user.id}`, "the thief's");
    const cookie = await signedInWith(deps, token, "passkey", `thief-${user.id}`);
    const r = await app.fetch(
      formPost("/account/passkey/delete", { id: `pk-${user.id}` }, { cookie }),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account?error=passkey-reauth");
    expect(await passkeyCount(`pk-${user.id}`)).toBe(1);
    // A CLI login, even one marked as GitHub, never counts.
    const bearer = await secondSession(deps, user.id);
    await signedInWith(deps, bearer, "github");
    const r2 = await app.fetch(
      formPost(
        "/account/passkey/delete",
        { id: `pk-${user.id}` },
        { authorization: `Bearer ${bearer}` },
      ),
      testEnv,
    );
    expect(r2.headers.get("location")).toBe("/account?error=passkey-reauth");
    expect(await passkeyCount(`pk-${user.id}`)).toBe(1);
  });
});
