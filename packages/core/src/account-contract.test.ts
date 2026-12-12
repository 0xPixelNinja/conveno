import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ACCOUNT_FIXTURE_FILES,
  AccountFixtureFile,
  APPROVER_SETUP_TICKET_HEADER,
  type AccountFixtureCase as FixtureCase,
} from "@conveno/protocol";
import accountMe from "@conveno/protocol/fixtures/account-api/account-me.json" with {
  type: "json",
};
import approverSetup from "@conveno/protocol/fixtures/account-api/approver-setup.json" with {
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
import deviceLinkRequest from "@conveno/protocol/fixtures/account-api/device-link-request.json" with {
  type: "json",
};
import deviceToken from "@conveno/protocol/fixtures/account-api/device-token.json" with {
  type: "json",
};
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccountError,
  bindAccountDevice,
  DEVICE_CLIENT_ID,
  type DeviceDetails,
  deleteLinkRequest,
  fetchAccountStatus,
  getApproverSetup,
  getLinkRequest,
  jwtClaim,
  pollDeviceCode,
  postApproverSetup,
  postLinkRequest,
  readAccountTokens,
  requestAccessToken,
  requestDeviceCode,
  writeAccountTokens,
} from "./account.js";

/**
 * Replays every case of packages/protocol/fixtures/account-api through the client, with a fake
 * fetch that checks the request the client sends against the fixture and answers with the
 * fixture's response. The account server's own tests check that the real Helper gives the same
 * answers, so the two sides cannot drift apart. A case with no entry in `behaviour` fails.
 */

const FILES = {
  "auth-token": authToken,
  "device-bind": deviceBind,
  "account-me": accountMe,
  "device-code": deviceCode,
  "device-token": deviceToken,
  "device-link-request": deviceLinkRequest,
  "approver-setup": approverSetup,
} satisfies Record<(typeof ACCOUNT_FIXTURE_FILES)[number], unknown>;

const fixtures = Object.fromEntries(
  Object.entries(FILES).map(([k, v]) => [k, AccountFixtureFile.parse(v)]),
) as Record<keyof typeof FILES, AccountFixtureFile>;
const byName = (file: keyof typeof FILES, name: string): FixtureCase => {
  const c = fixtures[file].cases.find((x) => x.name === name);
  if (!c) throw new Error(`no fixture ${file}/${name}`);
  return c;
};

const API = "https://account.test";
const NOW = 1_800_000_000_000;
const REFRESH = "session-token";
const DEVICE_CODE = "fixture-device-code";

const fill = (v: string): string =>
  v.replaceAll("{{refreshToken}}", REFRESH).replaceAll("{{deviceCode}}", DEVICE_CODE);

/** A fetch that insists the request is the fixture's, and answers with the fixture's response. */
function serve(...cases: FixtureCase[]): { fetch: typeof fetch; seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    const c = cases[i++];
    if (!c) throw new Error(`unexpected request ${url}`);
    seen.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    expect(new URL(url).pathname).toBe(c.request.path);
    // The client sends exactly the fixture's query, and none when the fixture has none.
    expect(Object.fromEntries(new URL(url).searchParams), `${c.name}: query`).toEqual(
      c.request.query ?? {},
    );
    expect(init?.method ?? "GET").toBe(c.request.method);
    const sent = new Headers(init?.headers);
    for (const [k, v] of Object.entries(c.request.headers ?? {})) {
      // A fixture lists the headers the client must send; it may send more (origin, accept).
      expect(sent.get(k), `${c.name}: header ${k}`).toBe(fill(v));
    }
    if (c.request.method === "POST") {
      expect(JSON.parse(String(init?.body))).toEqual(
        JSON.parse(fill(JSON.stringify(c.request.body))),
      );
    } else {
      expect(init?.body ?? undefined).toBeUndefined();
    }
    return new Response(c.response.status === 204 ? null : JSON.stringify(c.response.body), {
      status: c.response.status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetch: fakeFetch, seen };
}

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-contract-"));
  file = join(dir, "account.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const io = (f: typeof fetch, device?: DeviceDetails) => ({
  fetch: f,
  apiBase: API,
  now: () => NOW,
  ...(device ? { device } : {}),
});
/** The details a fixture's query or body carries, as the client takes them. */
const detailsOf = (v: unknown): DeviceDetails => {
  const d = (v ?? {}) as DeviceDetails;
  return {
    ...(d.name !== undefined ? { name: d.name } : {}),
    ...(d.platform !== undefined ? { platform: d.platform } : {}),
  };
};
const rejectsWith = async (p: Promise<unknown>, code: string) =>
  expect(
    await p.then(
      () => null,
      (e: unknown) => e,
    ),
  ).toMatchObject({ code });

const poll = async (cases: FixtureCase[]) => {
  const sleeps: number[] = [];
  const { fetch: f } = serve(...cases);
  const dc = {
    deviceCode: fill(
      (cases[0]?.request.body as { device_code: string } | undefined)?.device_code ?? "",
    ),
    userCode: "ABCD1234",
    verificationUri: "u",
    verificationUriComplete: "u",
    interval: 5,
    expiresIn: 900,
  };
  const result = pollDeviceCode(dc, {
    ...io(f),
    sleep: async (ms) => {
      // A request the fixture did not expect looks like a dropped connection to the client and
      // would be retried for ever: stop it.
      if (sleeps.push(ms) > 5) throw new Error("polled too often");
    },
  });
  return { result, sleeps };
};

type Behaviour = () => Promise<void>;

const behaviour: Record<string, Behaviour> = {
  "auth-token/free_unbound": async () => {
    const c = byName("auth-token", "free_unbound");
    const got = await requestAccessToken(REFRESH, io(serve(c).fetch));
    expect(got.accessToken).toBe((c.response.body as { token: string }).token);
    expect(got.expiresAt).toBe(1_800_000_900_000);
    expect(jwtClaim(got.accessToken, "plan")).toBe("free");
    expect(jwtClaim(got.accessToken, "did")).toBeUndefined();
  },
  "auth-token/free_unbound_with_details": async () => {
    const c = byName("auth-token", "free_unbound_with_details");
    const got = await requestAccessToken(REFRESH, io(serve(c).fetch, detailsOf(c.request.query)));
    expect(jwtClaim(got.accessToken, "did")).toBeUndefined();
  },
  "auth-token/pro_bound_with_details": async () => {
    const c = byName("auth-token", "pro_bound_with_details");
    const got = await requestAccessToken(REFRESH, io(serve(c).fetch, detailsOf(c.request.query)));
    expect(jwtClaim(got.accessToken, "did")).toBe("01KB0000000000000000000001");
  },
  "auth-token/pro_bound": async () => {
    const c = byName("auth-token", "pro_bound");
    const got = await requestAccessToken(REFRESH, io(serve(c).fetch));
    expect(jwtClaim(got.accessToken, "plan")).toBe("pro");
    expect(jwtClaim(got.accessToken, "did")).toBe("01KB0000000000000000000001");
    expect(jwtClaim(got.accessToken, "rep")).toBe(2);
  },
  "auth-token/unknown_session": () =>
    rejectsWith(
      requestAccessToken(REFRESH, io(serve(byName("auth-token", "unknown_session")).fetch)),
      "session_expired",
    ),
  "auth-token/expired_session": () =>
    rejectsWith(
      requestAccessToken(REFRESH, io(serve(byName("auth-token", "expired_session")).fetch)),
      "session_expired",
    ),
  "auth-token/revoked_device": () =>
    rejectsWith(
      requestAccessToken(REFRESH, io(serve(byName("auth-token", "revoked_device")).fetch)),
      "session_expired",
    ),
  // The client always sends the refresh token. This fixture pins what the server answers without
  // one, which the client reads the same way as any other 401.
  "auth-token/no_authorization": async () => {
    const c = byName("auth-token", "no_authorization");
    const res = (await serve(c).fetch(`${API}/api/auth/token`, {
      headers: c.request.headers,
    })) as Response;
    expect(res.status).toBe(401);
  },

  "device-bind/bound": () => bound("bound"),
  "device-bind/bound_with_details": () => bound("bound_with_details", "pro_bound_with_details"),
  // The client never sends a name or platform the schema refuses: it drops them. The case pins
  // the server's 400 for a client that does, and the client's side is that nothing invalid goes out.
  "device-bind/bad_name": () => neverSendsInvalid("bad_name"),
  "device-bind/bad_platform": () => neverSendsInvalid("bad_platform"),
  "device-bind/bound_again": () => bound("bound_again"),
  "device-bind/malformed_id": () => bindFails("malformed_id", "server"),
  "device-bind/revoked_device": () => bindFails("revoked_device", "device_revoked"),
  "device-bind/bound_to_another": () => bindFails("bound_to_another", "session_expired"),
  "device-bind/unknown_session": () => bindFails("unknown_session", "session_expired"),
  // A 401 for a request with no Authorization header: the client always sends one.
  "device-bind/no_authorization": async () => {
    await writeAccountTokens(file, tokens());
    const c = byName("device-bind", "no_authorization");
    const res = (await serve(c).fetch(`${API}/api/device/bind`, {
      method: "POST",
      headers: c.request.headers,
      body: JSON.stringify(c.request.body),
    })) as Response;
    expect(res.status).toBe(401);
  },

  "account-me/never_subscribed": () => me("never_subscribed"),
  "account-me/trialing": () => me("trialing"),
  "account-me/active_canceling": () => me("active_canceling"),
  "account-me/past_due": () => me("past_due"),
  "account-me/unknown_session": () =>
    rejectsWith(
      fetchAccountStatus(REFRESH, io(serve(byName("account-me", "unknown_session")).fetch)),
      "session_expired",
    ),

  "device-code/issued": async () => {
    const c = byName("device-code", "issued");
    // The default sends this machine's platform; the fixture is a client that sends none.
    const got = await requestDeviceCode(io(serve(c).fetch, {}));
    expect(got).toEqual({
      deviceCode: "fixture-device-code",
      userCode: "ABCD1234",
      verificationUri: "https://api.conveno.dev/device",
      verificationUriComplete: "https://api.conveno.dev/device?user_code=ABCD1234",
      interval: 5,
      expiresIn: 900,
    });
  },
  "device-code/issued_with_platform": async () => {
    const c = byName("device-code", "issued_with_platform");
    await requestDeviceCode(io(serve(c).fetch, detailsOf(c.request.body)));
  },
  "device-code/other_client": () => foreignClient("device-code", "other_client"),

  "device-token/authorization_pending": async () => {
    const { result, sleeps } = await poll([
      byName("device-token", "authorization_pending"),
      byName("device-token", "approved"),
    ]);
    expect(await result).toBe("fixture-session-token");
    expect(sleeps).toEqual([5000, 5000]);
  },
  "device-token/slow_down": async () => {
    const { result, sleeps } = await poll([
      byName("device-token", "slow_down"),
      byName("device-token", "approved"),
    ]);
    expect(await result).toBe("fixture-session-token");
    expect(sleeps).toEqual([5000, 10_000]);
  },
  "device-token/approved": async () => {
    const { result } = await poll([byName("device-token", "approved")]);
    expect(await result).toBe("fixture-session-token");
  },
  "device-token/access_denied": async () => {
    await rejectsWith((await poll([byName("device-token", "access_denied")])).result, "denied");
  },
  "device-token/expired_token": async () => {
    await rejectsWith((await poll([byName("device-token", "expired_token")])).result, "expired");
  },
  "device-token/invalid_grant": async () => {
    await rejectsWith((await poll([byName("device-token", "invalid_grant")])).result, "server");
  },
  "device-token/other_client": () => foreignClient("device-token", "other_client"),

  "device-link-request/waiting_plain": () => linkPost("waiting_plain"),
  "device-link-request/waiting_with_web_fields": () => linkPost("waiting_with_web_fields"),
  "device-link-request/partial_web_fields": () => linkPostFails("partial_web_fields", "server"),
  "device-link-request/not_bound": () => linkPostFails("not_bound", "server"),
  "device-link-request/unknown_session_post": () =>
    linkPostFails("unknown_session_post", "session_expired"),
  "device-link-request/status_waiting": () => linkStatus("status_waiting"),
  "device-link-request/status_declined": () => linkStatus("status_declined"),
  "device-link-request/status_approved": () => linkStatus("status_approved"),
  "device-link-request/status_none": () => linkStatus("status_none"),
  "device-link-request/unknown_session_get": async () => {
    await signedIn();
    await rejectsWith(
      getLinkRequest(file, io(serve(byName("device-link-request", "unknown_session_get")).fetch)),
      "session_expired",
    );
  },
  "device-link-request/withdrawn": async () => {
    await signedIn();
    await deleteLinkRequest(file, io(serve(byName("device-link-request", "withdrawn")).fetch));
  },
  "device-link-request/unknown_session_delete": async () => {
    await signedIn();
    await rejectsWith(
      deleteLinkRequest(
        file,
        io(serve(byName("device-link-request", "unknown_session_delete")).fetch),
      ),
      "session_expired",
    );
  },

  "approver-setup/ticket_issued": async () => {
    await signedIn();
    const c = byName("approver-setup", "ticket_issued");
    expect(await postApproverSetup(file, io(serve(c).fetch))).toEqual(c.response.body);
  },
  "approver-setup/not_a_member": async () => {
    await signedIn();
    await rejectsWith(
      postApproverSetup(file, io(serve(byName("approver-setup", "not_a_member")).fetch)),
      "server",
    );
  },
  "approver-setup/unknown_session_post": async () => {
    await signedIn();
    await rejectsWith(
      postApproverSetup(file, io(serve(byName("approver-setup", "unknown_session_post")).fetch)),
      "session_expired",
    );
  },
  "approver-setup/setup_waiting": () => setupStatus("setup_waiting"),
  "approver-setup/setup_ready": () => setupStatus("setup_ready"),
  "approver-setup/setup_expired": () => setupStatus("setup_expired"),
  "approver-setup/unknown_ticket": async () => {
    await signedIn();
    const c = byName("approver-setup", "unknown_ticket");
    await rejectsWith(
      getApproverSetup(
        file,
        c.request.headers?.[APPROVER_SETUP_TICKET_HEADER] ?? "",
        io(serve(c).fetch),
      ),
      "server",
    );
  },
  // The client always sends a ticket, so this case is only replayed as the server's answer.
  "approver-setup/unknown_session_get": async () => {
    const c = byName("approver-setup", "unknown_session_get");
    const res = (await serve(c).fetch(`${API}/api/approver/setup`, {
      headers: Object.fromEntries(
        Object.entries(c.request.headers ?? {}).map(([k, v]) => [k, fill(v)]),
      ),
    })) as Response;
    expect(res.status).toBe(401);
  },
};

const signedIn = () => writeAccountTokens(file, tokens());

async function linkPost(name: string) {
  await signedIn();
  const c = byName("device-link-request", name);
  const body = c.request.body as Parameters<typeof postLinkRequest>[1];
  const sent = body && Object.keys(body).length > 0 ? body : undefined;
  expect(await postLinkRequest(file, sent, io(serve(c).fetch))).toEqual(c.response.body);
}

async function linkPostFails(name: string, code: string) {
  await signedIn();
  const c = byName("device-link-request", name);
  await rejectsWith(
    postLinkRequest(
      file,
      c.request.body as Parameters<typeof postLinkRequest>[1],
      io(serve(c).fetch),
    ),
    code,
  );
}

async function linkStatus(name: string) {
  await signedIn();
  const c = byName("device-link-request", name);
  expect(await getLinkRequest(file, io(serve(c).fetch))).toEqual(c.response.body);
}

async function setupStatus(name: string) {
  await signedIn();
  const c = byName("approver-setup", name);
  expect(
    await getApproverSetup(
      file,
      c.request.headers?.[APPROVER_SETUP_TICKET_HEADER] ?? "",
      io(serve(c).fetch),
    ),
  ).toEqual(c.response.body);
}

/**
 * The client only ever sends `conveno-cli`, so a case with another client id is not replayed
 * through it: the case pins that the server refuses one, and the client's id is the one the
 * "issued" and "approved" cases send.
 */
async function foreignClient(name: keyof typeof FILES, caseName: string) {
  const c = byName(name, caseName);
  expect((c.request.body as { client_id: string }).client_id).not.toBe(DEVICE_CLIENT_ID);
  expect(c.response.status).toBe(400);
  expect((c.response.body as { error: string }).error).toBe("invalid_client");
}

const tokens = () => ({
  accessToken: "old",
  refreshToken: REFRESH,
  expiresAt: NOW - 1,
});

async function bound(name: string, renewal = "pro_bound") {
  await writeAccountTokens(file, tokens());
  const bind = byName("device-bind", name);
  const renewed = byName("auth-token", renewal);
  const { fetch: f, seen } = serve(bind, renewed);
  const token = await bindAccountDevice(
    file,
    (bind.request.body as { deviceId: string }).deviceId,
    io(f, detailsOf(bind.request.body)),
  );
  expect(jwtClaim(token, "did")).toBe((bind.request.body as { deviceId: string }).deviceId);
  expect(seen).toEqual(["POST /api/device/bind", "GET /api/auth/token"]);
  expect((await readAccountTokens(file))?.accessToken).toBe(token);
}

/** The case is a bad name or platform: the client drops it, so the body has only the valid rest. */
async function neverSendsInvalid(name: string) {
  await writeAccountTokens(file, tokens());
  const bind = byName("device-bind", name);
  expect(bind.response.status).toBe(400);
  const sent: unknown[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname === "/api/device/bind") sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(byName("auth-token", "pro_bound").response.body), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  await bindAccountDevice(
    file,
    (bind.request.body as { deviceId: string }).deviceId,
    io(f, detailsOf(bind.request.body)),
  ).catch(() => undefined);
  const body = bind.request.body as { name?: string; platform?: string };
  const want: Record<string, string> = {
    deviceId: (bind.request.body as { deviceId: string }).deviceId,
  };
  if (body.name && body.name !== "") want.name = body.name;
  if (body.platform === "macos" || body.platform === "linux" || body.platform === "windows")
    want.platform = body.platform;
  expect(sent).toEqual([want]);
}

async function bindFails(name: string, code: string) {
  await writeAccountTokens(file, tokens());
  const bind = byName("device-bind", name);
  const { fetch: f, seen } = serve(bind);
  await rejectsWith(
    bindAccountDevice(file, (bind.request.body as { deviceId: string }).deviceId, io(f)),
    code,
  );
  expect(seen).toEqual(["POST /api/device/bind"]);
}

async function me(name: string) {
  const c = byName("account-me", name);
  expect(await fetchAccountStatus(REFRESH, io(serve(c).fetch))).toEqual(c.response.body);
}

describe("account API contract: the client replays every fixture", () => {
  it("has a behaviour for every fixture case and no stale ones", () => {
    const all = Object.entries(fixtures).flatMap(([f, x]) => x.cases.map((c) => `${f}/${c.name}`));
    expect(Object.keys(behaviour).sort()).toEqual(all.sort());
  });

  for (const [key, run] of Object.entries(behaviour)) {
    it(key, async () => {
      await run();
    });
  }

  it("the client reads a plan other than pro as not pro", async () => {
    const c = byName("account-me", "past_due");
    const s = await fetchAccountStatus(REFRESH, io(serve(c).fetch));
    expect(s.plan).toBe("free");
    expect(s.paymentFailed).toBe(true);
  });

  it("refuses an answer that does not match the schema", async () => {
    const bad = (async () =>
      new Response(JSON.stringify({ plan: "gold" }), { status: 200 })) as unknown as typeof fetch;
    await expect(fetchAccountStatus(REFRESH, io(bad))).rejects.toBeInstanceOf(AccountError);
    await rejectsWith(requestAccessToken(REFRESH, io(bad)), "server");
    await rejectsWith(requestDeviceCode(io(bad)), "server");
  });
});
