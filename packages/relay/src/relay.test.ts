// Runs the built Worker (dist/index.js) in workerd through Miniflare, with a SQLite-backed Durable
// Object, and talks to it over real WebSockets. The JWKS is served by `outboundService`, and a
// small stand-in account service is bound to the relay both ways.
// https://developers.cloudflare.com/workers/testing/miniflare/
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  appendAdd,
  appendApprover,
  appendRename,
  appendRevoke,
  type ChainEntry,
  chainHead,
  createChain,
  type DeviceIdentity,
  generateIdentity,
  MemoryReplayGuard,
  openEnvelope,
  publicRecord,
  sealEnvelope,
  signRelayHello,
  webAddChallenge,
  webAddEntry,
} from "@conveno/crypto";
import { RelayConnection } from "@conveno/daemon";
import {
  newDeviceId,
  newMessageId,
  parseRelayFrame,
  type RelayEnvelope,
  type RelayFrame,
} from "@conveno/protocol";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { convertV4MiniflareOptions, Response as MfResponse, Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { softApprover } from "../../crypto/src/test-webauthn.js";

const ISSUER = "https://accounts.test";
// Test with the compatibility date the relay deploys with.
const COMPAT_DATE = (/"compatibility_date":\s*"([\d-]+)"/.exec(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
) ?? [])[1];
let mf: Miniflare;
let base: URL;
let signKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let ecKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signKey = privateKey;
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "EdDSA", use: "sig" };
  // A second, ES256 key in the same set: tokens signed with it must still be refused.
  const ec = await generateKeyPair("ES256");
  ecKey = ec.privateKey;
  const ecJwk = { ...(await exportJWK(ec.publicKey)), kid: "k2", alg: "ES256", use: "sig" };
  keys = [jwk, ecJwk];
  mf = startRelay();
  base = await mf.ready;
}, 60_000);

let keys: object[] = [];

/**
 * A stand-in account service: its RelayHooks entrypoint records what the relay reports, and
 * `POST /reset?account=` and the like call the relay's AccountAdmin entrypoint.
 */
const ACCOUNT_SERVICE = `
import { WorkerEntrypoint } from "cloudflare:workers";
const revoked = [];
const added = [];
const approvers = [];
export class RelayHooks extends WorkerEntrypoint {
  async revokeDevices(accountId, reports) {
    revoked.push({ accountId, reports });
  }
  async addDevices(accountId, reports) {
    added.push({ accountId, reports });
  }
  async approvers(accountId, reports) {
    approvers.push({ accountId, reports });
  }
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/revoked") return Response.json(revoked);
    if (url.pathname === "/added") return Response.json(added);
    if (url.pathname === "/approvers") return Response.json(approvers);
    if (url.pathname === "/reset" && req.method === "POST") {
      const resetAt = await env.RELAY.resetAccount(
        url.searchParams.get("account"),
        Number(url.searchParams.get("epoch")),
      );
      return Response.json({ resetAt });
    }
    if (url.pathname === "/epoch" && req.method === "POST") {
      await env.RELAY.raiseEpoch(url.searchParams.get("account"), Number(url.searchParams.get("epoch")));
      return new Response("raised");
    }
    if (url.pathname === "/delete" && req.method === "POST") {
      await env.RELAY.deleteAccount(url.searchParams.get("account"));
      return new Response("deleted");
    }
    return new Response("not found", { status: 404 });
  },
};
`;

/**
 * The relay in workerd; with `persist`, its Durable Object storage is kept in that directory.
 * `vars` adds to the wrangler vars, such as MIN_CLIENT_VERSION. `account: false` leaves out the
 * account service and its binding.
 */
function startRelay(
  persist?: string,
  vars: Record<string, string> = {},
  { account = true }: { account?: boolean } = {},
): Miniflare {
  const accountWorker = {
    name: "account",
    modules: true,
    script: ACCOUNT_SERVICE,
    compatibilityDate: COMPAT_DATE,
    serviceBindings: { RELAY: { name: "relay", entrypoint: "AccountAdmin" } },
  };
  return new Miniflare(
    convertV4MiniflareOptions({
      ...(persist ? { resourcePersistencePath: persist } : {}),
      workers: [
        {
          name: "relay",
          modules: true,
          scriptPath: fileURLToPath(new URL("../dist/index.js", import.meta.url)),
          compatibilityDate: COMPAT_DATE,
          durableObjects: { ACCOUNT_ROOM: { className: "AccountRoom", useSQLite: true } },
          bindings: {
            ACCOUNT_JWKS_URL: `${ISSUER}/api/auth/jwks`,
            ACCOUNT_ISSUER: ISSUER,
            ACCOUNT_AUDIENCE: "conveno",
            ...vars,
          },
          ...(account
            ? { serviceBindings: { ACCOUNT: { name: "account", entrypoint: "RelayHooks" } } }
            : {}),
          outboundService: (req: Request) =>
            new URL(req.url).pathname === "/api/auth/jwks"
              ? MfResponse.json({ keys })
              : new MfResponse("not found", { status: 404 }),
        },
        ...(account ? [accountWorker] : []),
      ],
    }),
  );
}

/** What the relay reported to the account service as revoked. */
type Report = { accountId: string; reports: { deviceId: string; listedAt: number }[] };
async function reportedRevoked(): Promise<Report[]> {
  const res = await (await mf.getWorker("account")).fetch("http://account/revoked");
  return (await res.json()) as Report[];
}

/** What the relay reported to the account service of `kind`, for one account. */
async function reported(kind: "added" | "approvers", accountId: string): Promise<unknown[]> {
  const res = await (await mf.getWorker("account")).fetch(`http://account/${kind}`);
  return ((await res.json()) as { accountId: string; reports: unknown[] }[])
    .filter((x) => x.accountId === accountId)
    .flatMap((x) => x.reports);
}

/** The account service's "reset devices" or account deletion, through AccountAdmin. */
async function accountCall(
  op: "reset" | "delete" | "epoch",
  accountId: string,
  epoch = 1,
): Promise<Response> {
  const res = await (await mf.getWorker("account")).fetch(
    `http://account/${op}?account=${encodeURIComponent(accountId)}&epoch=${epoch}`,
    { method: "POST" },
  );
  expect(res.status).toBe(200);
  return res as unknown as Response;
}
/** Reset the account's devices; resolves with the relay's time of the reset (Unix ms). */
const resetDevices = async (accountId: string, epoch = 1) =>
  ((await (await accountCall("reset", accountId, epoch)).json()) as { resetAt: number }).resetAt;

async function eventually<T>(f: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = await f();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

afterAll(async () => {
  await closeLeftovers();
  await mf?.dispose();
});

async function token(
  claims: JWTPayload & { plan?: string; did?: string; rep?: number; mdv?: number } = {},
  expSeconds = 600,
  header: { alg: string; kid?: string; typ?: string } = { alg: "EdDSA", kid: "k1" },
) {
  // Every token is bound to some device; tests that connect pass the device's id.
  return new SignJWT({ plan: "pro", did: newDeviceId(), rep: 0, ...claims })
    .setProtectedHeader(header)
    .setSubject(claims.sub ?? "user-1")
    .setIssuer(claims.iss ?? ISSUER)
    .setAudience(claims.aud ?? "conveno")
    .setIssuedAt(claims.iat)
    .setExpirationTime(Math.floor(Date.now() / 1000) + expSeconds)
    .sign(header.alg === "ES256" ? ecKey : signKey);
}

const wsUrl = () => `${base.href.replace(/^http/, "ws")}v1/connect`;

/** Clients and daemon connections a test left open, so teardown can close them before workerd stops. */
const openClients = new Set<{ ws: WebSocket; waitClosed(): Promise<void> }>();
const openConnections = new Set<RelayConnection>();

/**
 * Close every socket still open, and wait for the close. Disposing Miniflare with sockets open
 * makes workerd reset them, which on Windows prints "WSARecv ... network name is no longer
 * available" to stderr from the test process.
 */
async function closeLeftovers(): Promise<void> {
  for (const conn of openConnections) conn.stop();
  openConnections.clear();
  const pending = [...openClients];
  for (const c of pending) c.ws.close();
  await Promise.all(
    pending.map((c) =>
      Promise.race([c.waitClosed(), new Promise<void>((r) => setTimeout(r, 2_000))]),
    ),
  );
  openClients.clear();
}

/** A test client: collects every frame, lets a test wait for the next one matching a predicate. */
class Client {
  readonly frames: RelayFrame[] = [];
  private waiters: { pred: (f: RelayFrame) => boolean; resolve: (f: RelayFrame) => void }[] = [];
  closed?: { code: number; reason: string };
  private readonly closedP: Promise<void>;

  constructor(readonly ws: WebSocket) {
    openClients.add(this);
    ws.addEventListener("message", (e) => {
      if (e.data === "pong") return;
      const r = parseRelayFrame(JSON.parse(String(e.data)));
      if (!r.ok) throw new Error(`bad frame from relay: ${e.data}`);
      this.frames.push(r.value);
      this.waiters = this.waiters.filter((w) => {
        if (!w.pred(r.value)) return true;
        w.resolve(r.value);
        return false;
      });
    });
    this.closedP = new Promise((resolve) =>
      ws.addEventListener("close", (e) => {
        this.closed = { code: e.code, reason: e.reason };
        openClients.delete(this);
        resolve();
      }),
    );
  }

  next<T extends RelayFrame["t"]>(
    t: T,
    pred: (f: Extract<RelayFrame, { t: T }>) => boolean = () => true,
    timeoutMs = 5_000,
  ): Promise<Extract<RelayFrame, { t: T }>> {
    const match = (f: RelayFrame) => f.t === t && pred(f as Extract<RelayFrame, { t: T }>);
    const seen = this.frames.find(match);
    if (seen) {
      this.frames.splice(this.frames.indexOf(seen), 1);
      return Promise.resolve(seen as Extract<RelayFrame, { t: T }>);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${t}`)), timeoutMs);
      this.waiters.push({
        pred: match,
        resolve: (f) => {
          clearTimeout(timer);
          this.frames.splice(this.frames.indexOf(f), 1);
          resolve(f as Extract<RelayFrame, { t: T }>);
        },
      });
    });
  }

  send(frame: unknown): void {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  waitClosed(): Promise<void> {
    return this.closedP;
  }

  close(): Promise<void> {
    this.ws.close();
    return this.closedP;
  }
}

async function open(bearer?: string): Promise<Client> {
  const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${bearer}` } : {};
  const ws = new WebSocket(wsUrl(), { headers } as unknown as string[]);
  const c = new Client(ws);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("websocket error")));
  });
  return c;
}

/** Connect with a login bound to `id`, and finish the hello. */
async function connect(
  id: DeviceIdentity,
  sub = "user-1",
  iat?: number,
  epoch = 0,
  claims: { plan?: string; mdv?: number } = {},
) {
  const c = await open(
    await token({ sub, did: id.deviceId, rep: epoch, ...(iat ? { iat } : {}), ...claims }),
  );
  const challenge = await c.next("challenge");
  c.send(signRelayHello(id, challenge.nonce));
  const ready = await c.next("ready");
  // The relay's device list comes right after `ready`.
  const list = await c.next("list");
  return { c, ready, list };
}

/** The hello of `id` on a fresh connection; resolves with the first error, if any. */
async function helloError(id: DeviceIdentity, sub: string, did = id.deviceId) {
  const c = await open(await token({ sub, did }));
  c.send(signRelayHello(id, (await c.next("challenge")).nonce));
  const e = await c.next("error");
  await c.waitClosed();
  return e.code;
}

const device = () => generateIdentity(newDeviceId());

/**
 * Wait until the room has handled every frame `c` sent, and `c` has every frame the room sent it
 * before. The room handles a socket's frames one at a time, in order, and answers an `error` frame
 * from a device with `bad_frame`.
 */
async function settle(c: Client): Promise<void> {
  c.send({ t: "error", code: "settle", message: "" });
  await c.next("error", (f) => f.code === "bad_frame" && f.message.includes('"error"'));
}

/** `c` got no frame of type `t` (that a test has not taken yet). */
async function expectNone(c: Client, t: RelayFrame["t"]): Promise<void> {
  await settle(c);
  expect(c.frames.filter((f) => f.t === t)).toEqual([]);
}

/** A device list made by `ids[0]`, adding the others. */
function listOf(...ids: DeviceIdentity[]): ChainEntry[] {
  const [first, ...rest] = ids as [DeviceIdentity, ...DeviceIdentity[]];
  let chain = createChain(first, publicRecord(first, "d0"), Date.now());
  rest.forEach((d, i) => {
    chain = appendAdd(chain, first, publicRecord(d, `d${i + 1}`), Date.now());
  });
  return chain;
}

/** Publish a list from `c` and wait until the relay sends it back. */
async function publish(c: Client, chain: ChainEntry[]) {
  c.send({ t: "list", v: 1, chain });
  const head = chainHead(chain).head;
  return c.next(
    "list",
    (f) => f.chain.length > 0 && chainHead(f.chain as ChainEntry[]).head === head,
  );
}

/** Connect every device and store a list with all of them, published by the first. */
async function account(sub: string, ...ids: DeviceIdentity[]) {
  const chain = listOf(...ids);
  const conns = [];
  for (const id of ids) conns.push(await connect(id, sub));
  await publish((conns[0] as { c: Client }).c, chain);
  for (const x of conns.slice(1)) await x.c.next("list", (f) => f.chain.length > 0);
  return { conns, chain };
}

const LIST = { head: "ab".repeat(32), length: 1 };

function seal(from: DeviceIdentity, to: DeviceIdentity, text: string): RelayEnvelope {
  return sealEnvelope({
    sender: from,
    recipient: publicRecord(to, "to"),
    id: newMessageId(),
    plaintext: new TextEncoder().encode(text),
    ts: Date.now(),
    list: LIST,
  });
}

/**
 * Ask for a WebSocket upgrade the relay refuses, and read its JSON error. This is a plain HTTP
 * request on purpose: `mf.dispatchFetch` with an `Upgrade` header goes through Miniflare's `ws`
 * client, which leaves the socket without an error listener once the refusal is read, so on
 * Windows the peer's reset after the response became an unhandled ECONNRESET.
 */
function connectError(bearer?: string): Promise<{ status: number; code: string }> {
  const headers: Record<string, string> = {
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
  };
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  return new Promise((resolve, reject) => {
    // `agent: false` gives the request its own socket, closed once the response is read.
    const req = httpRequest(new URL("/v1/connect", base), { headers, agent: false });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Error("the relay accepted the upgrade"));
    });
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            error: { code: string };
          };
          resolve({ status: res.statusCode ?? 0, code: body.error.code });
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

describe("worker", () => {
  it("answers the health check and 404s everything else", async () => {
    expect(await (await mf.dispatchFetch(new URL("/healthz", base))).text()).toBe("ok");
    expect((await mf.dispatchFetch(new URL("/nope", base))).status).toBe(404);
  });

  it("checks the token first, then requires a WebSocket upgrade", async () => {
    const plain = (bearer: string) =>
      mf.dispatchFetch(new URL("/v1/connect", base), {
        headers: { Authorization: `Bearer ${bearer}` },
      });
    expect((await plain(await token())).status).toBe(426);
    expect((await plain(await token({ plan: "free" }))).status).toBe(426);
    expect((await plain(await token({ plan: "team" }))).status).toBe(401);
    expect((await mf.dispatchFetch(new URL("/v1/connect", base))).status).toBe(401);
  });

  it("refuses a plain request with a token from before a reset", async () => {
    const id = device();
    await resetDevices("user-plain-reset", 1);
    const res = await mf.dispatchFetch(new URL("/v1/connect", base), {
      headers: {
        Authorization: `Bearer ${await token({ sub: "user-plain-reset", did: id.deviceId, rep: 0 })}`,
      },
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
  });

  it("refuses a missing, forged, expired, foreign or unknown-plan token", async () => {
    expect(await connectError()).toEqual({ status: 401, code: "unauthorized" });
    expect(await connectError("not.a.jwt")).toEqual({ status: 401, code: "unauthorized" });
    const good = await token();
    const forged = `${good.slice(0, good.lastIndexOf(".") + 1)}${"A".repeat(86)}`;
    expect(await connectError(forged)).toEqual({ status: 401, code: "unauthorized" });
    expect(await connectError(await token({}, -120))).toEqual({
      status: 401,
      code: "token_expired",
    });
    expect(await connectError(await token({ iss: "https://evil.test" }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    expect(await connectError(await token({ aud: "someone-else" }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    expect(await connectError(await token({ plan: "team" }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    expect(await connectError(await token({ mdv: 0 }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
  });

  it("refuses a token not bound to a device", async () => {
    const unauthorized = { status: 401, code: "unauthorized" };
    const unbound = await new SignJWT({ plan: "pro" })
      .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
      .setSubject("user-1")
      .setIssuer(ISSUER)
      .setAudience("conveno")
      .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
      .sign(signKey);
    expect(await connectError(unbound)).toEqual(unauthorized);
    expect(await connectError(await token({ did: "not-a-device-id" }))).toEqual(unauthorized);
  });

  it("refuses a token without a relay epoch", async () => {
    const noEpoch = await new SignJWT({ plan: "pro", did: newDeviceId() })
      .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
      .setSubject("user-1")
      .setIssuer(ISSUER)
      .setAudience("conveno")
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
      .sign(signKey);
    expect(await connectError(noEpoch)).toEqual({ status: 401, code: "unauthorized" });
    expect(await connectError(await token({ rep: -1 }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
  });

  it("accepts only EdDSA tokens with a kid and no foreign typ", async () => {
    const unauthorized = { status: 401, code: "unauthorized" };
    expect(await connectError(await token({}, 600, { alg: "ES256", kid: "k2" }))).toEqual(
      unauthorized,
    );
    expect(await connectError(await token({}, 600, { alg: "EdDSA" }))).toEqual(unauthorized);
    const cacheTyp = { alg: "EdDSA", kid: "k1", typ: "better-auth.session-cache+jwt" };
    expect(await connectError(await token({}, 600, cacheTyp))).toEqual(unauthorized);
    const noPlan = await new SignJWT({ did: newDeviceId() })
      .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
      .setSubject("user-1")
      .setIssuer(ISSUER)
      .setAudience("conveno")
      .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
      .sign(signKey);
    expect(await connectError(noPlan)).toEqual(unauthorized);
    // `typ: JWT` is fine.
    const typed = await token({}, 600, { alg: "EdDSA", kid: "k1", typ: "JWT" });
    const res = await mf.dispatchFetch(new URL("/v1/connect", base), {
      headers: { Authorization: `Bearer ${typed}` },
    });
    expect(res.status).toBe(426);
  });
});

describe("account room", () => {
  it("binds a device on hello and announces presence", async () => {
    const a = device();
    const b = device();
    const ca = await connect(a);
    expect(ca.ready.deviceId).toBe(a.deviceId);
    const cb = await connect(b);
    expect(cb.ready.online).toContain(a.deviceId);
    const p = await ca.c.next("presence", (f) => f.deviceId === b.deviceId);
    expect(p.online).toBe(true);
    await cb.c.close();
    expect((await ca.c.next("presence", (f) => f.deviceId === b.deviceId)).online).toBe(false);
    await ca.c.close();
  });

  it("refuses a bad hello signature and a frame before hello", async () => {
    const id = device();
    const c = await open(await token({ did: id.deviceId }));
    const challenge = await c.next("challenge");
    const hello = signRelayHello(device(), challenge.nonce);
    c.send({ ...hello, deviceId: id.deviceId });
    expect((await c.next("error")).code).toBe("bad_hello");
    await c.waitClosed();

    const c2 = await open(await token());
    await c2.next("challenge");
    c2.send({ t: "ack", id: newMessageId() });
    expect((await c2.next("error")).code).toBe("not_ready");
    await c2.waitClosed();
  });

  it("accepts a hello exactly as 0.2.0-rc.16 sends it, and one with client info", async () => {
    const a = device();
    const c = await open(await token({ did: a.deviceId }));
    const { nonce } = await c.next("challenge");
    const s = signRelayHello(a, nonce);
    // rc.16 sends these fields, in this order, and nothing else.
    c.send(
      `{"t":"hello","v":1,"deviceId":${JSON.stringify(s.deviceId)},"signingKey":"${s.signingKey}","sig":"${s.sig}"}`,
    );
    expect((await c.next("ready")).deviceId).toBe(a.deviceId);
    await c.close();

    const c2 = await open(await token({ did: a.deviceId }));
    const hello = signRelayHello(a, (await c2.next("challenge")).nonce);
    c2.send({ ...hello, client: { name: "conveno-cli", version: "9.9.9" }, features: ["x"] });
    expect((await c2.next("ready")).deviceId).toBe(a.deviceId);
    await c2.close();
  });

  it("refuses a second key for a bound device id", async () => {
    const a = device();
    const { c } = await connect(a, "user-key");
    await c.close();
    const impostor = { ...device(), deviceId: a.deviceId };
    expect(await helloError(impostor, "user-key")).toBe("device_key_mismatch");
  });

  it("binds a device in the list to the list's key, not to whoever said hello first", async () => {
    const a = device();
    const b = device();
    // Someone with a login for b's id says hello before b ever does, and is bound to its key.
    expect((await connect({ ...device(), deviceId: b.deviceId }, "user-tofu")).ready).toBeDefined();
    const ca = await connect(a, "user-tofu");
    // The list then names b with b's real key: only that key is accepted from now on.
    const chain = listOf(a, b);
    await publish(ca.c, chain);
    const cb = await connect(b, "user-tofu");
    expect(cb.ready.deviceId).toBe(b.deviceId);
    expect(await helloError({ ...device(), deviceId: b.deviceId }, "user-tofu")).toBe(
      "device_key_mismatch",
    );
    // A member that never connected is no first-come binding either.
    const c = device();
    await publish(ca.c, appendAdd(chain, a, publicRecord(c, "c"), Date.now()));
    expect(await helloError({ ...device(), deviceId: c.deviceId }, "user-tofu")).toBe(
      "device_key_mismatch",
    );
    await cb.c.close();
    await ca.c.close();
  });

  it("(e) refuses a login bound to another device id", async () => {
    const a = device();
    const b = device();
    // A token for b, used by a: the relay holds the token's device to it.
    expect(await helloError(a, "user-did", b.deviceId)).toBe("device_mismatch");
  });

  it("routes a sealed envelope live; the recipient decrypts it", async () => {
    const a = device();
    const b = device();
    const {
      conns: [ca, cb],
    } = await account("user-live", a, b);
    if (!ca || !cb) throw new Error("not connected");
    const env = seal(a, b, "hello b");
    ca.c.send(env);
    const got = await cb.c.next("envelope");
    expect(got).toEqual(env);
    const pt = openEnvelope(got, {
      self: b,
      // (The relay does not check list heads; devices do.)
      sender: (d) => (d === a.deviceId ? publicRecord(a, "a") : undefined),
      replay: new MemoryReplayGuard(),
      now: Date.now(),
    });
    expect(new TextDecoder().decode(pt)).toBe("hello b");
    await ca.c.close();
    await cb.c.close();
  });

  it("queues for an offline device until it acknowledges", async () => {
    const a = device();
    const b = device();
    const {
      conns: [ca, first],
    } = await account("user-queue", a, b);
    if (!ca || !first) throw new Error("not connected");
    await first.c.close();
    const e1 = seal(a, b, "one");
    const e2 = seal(a, b, "two");
    ca.c.send(e1);
    ca.c.send(e2);
    await settle(ca.c);

    const cb = await connect(b, "user-queue");
    expect((await cb.c.next("envelope")).id).toBe(e1.id);
    expect((await cb.c.next("envelope")).id).toBe(e2.id);
    cb.c.send({ t: "ack", id: e1.id });
    await settle(cb.c);
    await cb.c.close();

    const again = await connect(b, "user-queue");
    expect((await again.c.next("envelope")).id).toBe(e2.id);
    await expectNone(again.c, "envelope");
    await again.c.close();
    await ca.c.close();
  });

  it("refuses a forged sender and a recipient outside the device list", async () => {
    const a = device();
    const b = device();
    const stranger = device();
    const other = device();
    const {
      conns: [ca],
    } = await account("user-iso", a, b);
    if (!ca) throw new Error("not connected");
    const co = await connect(other, "user-other");
    ca.c.send({ ...seal(a, b, "x"), fromDevice: b.deviceId });
    expect((await ca.c.next("error")).code).toBe("wrong_sender");
    // `other` is in a different account, so it is not in this list.
    ca.c.send(seal(a, other, "cross-account"));
    expect((await ca.c.next("error")).code).toBe("not_member");
    // A device that logged in to the account but was never paired can neither send nor receive.
    const cs = await connect(stranger, "user-iso");
    ca.c.send(seal(a, stranger, "to a stranger"));
    expect((await ca.c.next("error")).code).toBe("not_member");
    cs.c.send(seal(stranger, a, "from a stranger"));
    expect((await cs.c.next("error")).code).toBe("not_member");
    await cs.c.close();
    await expectNone(co.c, "envelope");
    await ca.c.close();
    await co.c.close();
  });

  it("limits how much one device may queue for another", { timeout: 60_000 }, async () => {
    const a = device();
    const b = device();
    const c = device();
    const {
      conns: [ca, first, cc],
    } = await account("user-quota", a, b, c);
    if (!ca || !first || !cc) throw new Error("not connected");
    await first.c.close();
    for (let i = 0; i < 100; i++) ca.c.send(seal(a, b, `n${i}`));
    ca.c.send(seal(a, b, "one too many"));
    // The room stores 100 envelopes first, which takes longer on Windows runners.
    const e = await ca.c.next("error", () => true, 30_000);
    expect(e.code).toBe("queue_full");
    expect(e.message).toMatch(/from this device/);
    // Another device can still reach b.
    cc.c.send(seal(c, b, "from c"));
    await expectNone(cc.c, "error");
    await ca.c.close();
    await cc.c.close();
  });

  it("takes a computer's rename of itself, and refuses a changed name", async () => {
    const a = device();
    const b = device();
    const { conns, chain } = await account("user-rename", a, b);
    const [ca, cb] = conns as { c: Client }[];
    if (!ca || !cb) throw new Error("not connected");
    const named = appendRename(chain, b, "desk2", Date.now());
    const forged = [...named.slice(0, -1), { ...(named.at(-1) as ChainEntry), name: "desk3" }];
    ca.c.send({ t: "list", v: 1, chain: forged });
    expect((await ca.c.next("error")).code).toBe("list_rejected");
    const stored = await publish(cb.c, named);
    expect(stored.chain).toEqual(named);
    await ca.c.close();
    await cb.c.close();
  });

  it("sends the list to its members only; any other device gets its head and length", async () => {
    const a = device();
    const b = device();
    const x = device();
    const { conns, chain } = await account("user-members", a, b);
    const cx = await connect(x, "user-members");
    expect(cx.list).toEqual({ t: "list", v: 1, chain: [], ...chainHead(chain), online: 2 });
    // When the list changes, the outsider again gets only the new head.
    const next = appendAdd(chain, a, publicRecord(device(), "c"), Date.now());
    await publish((conns[0] as { c: Client }).c, next);
    expect(await cx.c.next("list")).toEqual({
      t: "list",
      v: 1,
      chain: [],
      ...chainHead(next),
      online: 2,
    });
    expect((await (conns[1] as { c: Client }).c.next("list")).chain).toEqual(next);
    for (const c of [...conns, cx]) await c.c.close();
  });

  it("tells only members, or anyone while there is no list, which devices are online", async () => {
    const a = device();
    const b = device();
    const x = device();
    const { conns, chain } = await account("user-presence", a, b);
    const [ca, cb] = conns as { c: Client }[];
    if (!ca || !cb) throw new Error("not connected");
    // An outsider learns no member ids: none in ready, none from presence.
    const cx = await connect(x, "user-presence");
    expect(cx.ready.online).toEqual([]);
    // Members learn that it came online (an inviter needs that to take its pairing commit).
    expect((await ca.c.next("presence", (f) => f.deviceId === x.deviceId)).online).toBe(true);
    await cb.c.close();
    await ca.c.next("presence", (f) => f.deviceId === b.deviceId && !f.online);
    await expectNone(cx.c, "presence");
    // Once the list adds it, it is told who is online.
    await publish(ca.c, appendAdd(chain, a, publicRecord(x, "x"), Date.now()));
    expect((await cx.c.next("presence", (f) => f.deviceId === a.deviceId)).online).toBe(true);
    for (const c of [ca, cx]) await c.c.close();
  });

  it("checks who publishes and that the list extends before verifying any signature", async () => {
    const a = device();
    const b = device();
    const x = device();
    const { conns, chain } = await account("user-cheap", a, b);
    const cx = await connect(x, "user-cheap");
    // Unsigned junk from a non-member is turned away on membership alone.
    const junk = [
      ...chain,
      { ...(chain[0] as ChainEntry), seq: chain.length, sig: `${"A".repeat(86)}==` },
    ];
    cx.c.send({ t: "list", v: 1, chain: junk });
    expect((await cx.c.next("error")).message).toMatch(/active member/);
    // From a member, a bad signature in a new entry is still caught.
    const ca = (conns[0] as { c: Client }).c;
    const good = appendAdd(chain, a, publicRecord(device(), "c"), Date.now());
    const bad = good.map((e, i) =>
      i === good.length - 1 ? { ...e, sig: (good[0] as ChainEntry).sig } : e,
    );
    ca.send({ t: "list", v: 1, chain: bad });
    expect((await ca.next("error")).message).toMatch(/does not verify/);
    for (const c of [...conns, cx]) await c.c.close();
  });

  it("stores the first list only with its publisher in it, and sends it to everyone", async () => {
    const a = device();
    const b = device();
    const ca = await connect(a, "user-list");
    const cb = await connect(b, "user-list");
    expect(ca.list.chain).toEqual([]);
    ca.c.send({ t: "list", v: 1, chain: listOf(b) });
    expect((await ca.c.next("error")).code).toBe("list_rejected");
    const chain = listOf(a, b);
    await publish(ca.c, chain);
    expect((await cb.c.next("list", (f) => f.chain.length > 0)).chain).toEqual(chain);
    // A device that connects later gets it right after `ready`.
    await cb.c.close();
    expect((await connect(b, "user-list")).list.chain).toEqual(chain);
    await ca.c.close();
  });

  it("(b) keeps one history: refuses a second branch, a shorter list and a non-member", async () => {
    const a = device();
    const b = device();
    const x = device();
    const {
      conns: [ca, cb],
      chain,
    } = await account("user-branch", a, b);
    if (!ca || !cb) throw new Error("not connected");
    const cx = await connect(x, "user-branch");
    const one = appendAdd(chain, a, publicRecord(device(), "one"), Date.now());
    const two = appendAdd(chain, b, publicRecord(device(), "two"), Date.now());
    await publish(ca.c, one);
    // b signed its change on the version before: not an extension of what is stored.
    cb.c.send({ t: "list", v: 1, chain: two });
    expect((await cb.c.next("error")).code).toBe("list_rejected");
    ca.c.send({ t: "list", v: 1, chain });
    expect((await ca.c.next("error")).code).toBe("list_rejected");
    // A logged-in device that is not a member cannot change the list, even validly signed by it.
    const own = appendAdd(listOf(x), x, publicRecord(device(), "mine"), Date.now());
    cx.c.send({ t: "list", v: 1, chain: own });
    expect((await cx.c.next("error")).code).toBe("list_rejected");
    // And a list whose genesis differs is never an extension.
    cx.c.send({ t: "list", v: 1, chain: [...one, ...one].slice(0, 2) });
    expect((await cx.c.next("error")).code).toBe("list_rejected");
    for (const c of [ca, cb, cx]) await c.c.close();
  });

  it("(a)(c) a revocation cuts the device off, drops its queues and refuses it for good", async () => {
    const a = device();
    const b = device();
    const c = device();
    const {
      conns: [ca, cb, cc],
      chain,
    } = await account("user-revoke", a, b, c);
    if (!ca || !cb || !cc) throw new Error("not connected");
    // b queues something for c while c is away, then a revokes b.
    await cc.c.close();
    cb.c.send(seal(b, c, "from the thief"));
    await settle(cb.c);
    const revoked = appendRevoke(chain, a, b.deviceId, Date.now());
    await publish(ca.c, revoked);
    expect((await cb.c.next("error")).code).toBe("device_revoked");
    await cb.c.waitClosed();
    // b can no longer connect to publish the revocation of a it signed on the old version, and
    // c, an active member, cannot publish one either: it does not extend the stored list.
    expect(await helloError(b, "user-revoke")).toBe("device_revoked");
    // c gets nothing b queued.
    const back = await connect(c, "user-revoke");
    expect(back.list.chain).toEqual(revoked);
    await expectNone(back.c, "envelope");
    back.c.send({ t: "list", v: 1, chain: appendRevoke(chain, c, a.deviceId, Date.now()) });
    expect((await back.c.next("error")).code).toBe("list_rejected");
    // The relay told the account service, which ends b's logins.
    const reports = await eventually(async () => {
      const r = (await reportedRevoked()).filter((x) => x.accountId === "user-revoke");
      return r.length ? r : undefined;
    }, "the revocation report");
    expect(reports).toEqual([
      {
        accountId: "user-revoke",
        reports: [{ deviceId: b.deviceId, listedAt: expect.any(Number) }],
      },
    ]);
    // When the relay stored the list, by its own clock.
    expect(reports[0]?.reports[0]?.listedAt).toBeLessThanOrEqual(Date.now() + 1_000);
    await back.c.close();
    await ca.c.close();
  });

  it("reset devices: every device sees the list gone, revocations and queues forgotten", async () => {
    const a = device();
    const b = device();
    const c = device();
    const {
      conns: [ca, cb, cc],
      chain,
    } = await account("user-reset", a, b, c);
    if (!ca || !cb || !cc) throw new Error("not connected");
    // A thief holding b revokes the owner's c, and queues something for a while a is away.
    await publish(cb.c, appendRevoke(chain, b, c.deviceId, Date.now()));
    await cc.c.waitClosed();
    await ca.c.close();
    cb.c.send(seal(b, a, "from the thief"));
    await settle(cb.c);
    // A login from before the reset, still within its token's lifetime.
    const old = await token({
      sub: "user-reset",
      did: b.deviceId,
      iat: Math.floor(Date.now() / 1000) - 60,
    });
    // The owner resets the account's devices (after a fresh sign-in at the account service).
    const resetAt = await resetDevices("user-reset");
    const resetSecond = Math.floor(resetAt / 1000);
    expect(await cb.c.next("list", (f) => f.chain.length === 0)).toEqual({
      t: "list",
      v: 1,
      chain: [],
    });
    await cb.c.waitClosed();
    expect(await connectError(old)).toEqual({ status: 401, code: "unauthorized" });
    // The epoch decides, whatever the clocks say: a token minted before the reset carries epoch 0,
    // even one whose request straddled the reset and got a later `iat`.
    const straddling = await token({
      sub: "user-reset",
      did: c.deviceId,
      rep: 0,
      iat: resetSecond + 1,
    });
    expect(await connectError(straddling)).toEqual({ status: 401, code: "unauthorized" });
    // `iat` is checked too, in whole seconds: one before the reset's second is refused, one from
    // the reset's own second is not.
    const before = await token({
      sub: "user-reset",
      did: c.deviceId,
      rep: 1,
      iat: resetSecond - 1,
    });
    expect(await connectError(before)).toEqual({ status: 401, code: "unauthorized" });
    const sameSecond = await connect(c, "user-reset", resetSecond, 1);
    await sameSecond.c.close();
    // c is no longer refused, nothing queued survives, and a new list can be started.
    const back = await connect(c, "user-reset", resetSecond + 1, 1);
    expect(back.list).toEqual({ t: "list", v: 1, chain: [] });
    const ba = await connect(a, "user-reset", resetSecond + 1, 1);
    await expectNone(ba.c, "envelope");
    await publish(ba.c, listOf(a, c));
    for (const x of [back, ba]) await x.c.close();
  });

  it("(e) has no unbind: such a frame is refused and a revoked id stays revoked", async () => {
    const a = device();
    const b = device();
    const {
      conns: [ca, cb],
      chain,
    } = await account("user-unbind", a, b);
    if (!ca || !cb) throw new Error("not connected");
    ca.c.send({ t: "unbind", v: 1, deviceId: b.deviceId });
    expect((await ca.c.next("error")).code).toBe("bad_frame");
    await publish(ca.c, appendRevoke(chain, a, b.deviceId, Date.now()));
    await cb.c.waitClosed();
    // Neither its key nor a fresh login brings b back.
    expect(await helloError(b, "user-unbind")).toBe("device_revoked");
    expect(await helloError({ ...device(), deviceId: b.deviceId }, "user-unbind")).toBe(
      "device_revoked",
    );
    await ca.c.close();
  });

  it("drops the queue of a device idle for 30 days, but keeps its key bound", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-relay-persist-"));
    const saved = base;
    let mf2 = startRelay(dir);
    try {
      base = await mf2.ready;
      const idle = device();
      const sender = device();
      const {
        conns: [cs, ci],
      } = await account("user-idle", sender, idle);
      if (!cs || !ci) throw new Error("not connected");
      await ci.c.close();
      cs.c.send(seal(sender, idle, "stale"));
      await settle(cs.c);
      await cs.c.close();
      await closeLeftovers();
      await mf2.dispose();
      // Age the idle device by 31 days, as if time had passed.
      const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
        (f) => f.endsWith(".sqlite") && !f.includes("metadata"),
      );
      let aged = 0;
      for (const f of files) {
        const db = new DatabaseSync(join(dir, f));
        try {
          aged += Number(
            db
              .prepare("UPDATE devices SET last_seen = last_seen - ? WHERE device_id = ?")
              .run(31 * 24 * 3_600_000, idle.deviceId).changes,
          );
        } catch {
          // Not the room's database.
        } finally {
          db.close();
        }
      }
      expect(aged).toBe(1);
      mf2 = startRelay(dir);
      base = await mf2.ready;
      // A new device binding prunes the idle device's queue.
      const fresh = await connect(device(), "user-idle");
      await fresh.c.close();
      // Its id still needs its own key: another key is refused.
      expect(await helloError({ ...device(), deviceId: idle.deviceId }, "user-idle")).toBe(
        "device_key_mismatch",
      );
      const back = await connect(idle, "user-idle");
      await expectNone(back.c, "envelope");
      await back.c.close();
    } finally {
      base = saved;
      await closeLeftovers();
      await mf2.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("without an account service, enforces a revocation and queues no report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-relay-persist-"));
    const saved = base;
    const mf2 = startRelay(dir, {}, { account: false });
    let running = true;
    try {
      base = await mf2.ready;
      const a = device();
      const b = device();
      const {
        conns: [ca, cb],
        chain,
      } = await account("user-standalone", a, b);
      if (!ca || !cb) throw new Error("not connected");
      await publish(ca.c, appendRevoke(chain, a, b.deviceId, Date.now()));
      expect((await cb.c.next("error")).code).toBe("device_revoked");
      await cb.c.waitClosed();
      expect(await helloError(b, "user-standalone")).toBe("device_revoked");
      await ca.c.close();
      await closeLeftovers();
      await mf2.dispose();
      running = false;
      let rooms = 0;
      const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
        (f) => f.endsWith(".sqlite") && !f.includes("metadata"),
      );
      for (const f of files) {
        const db = new DatabaseSync(join(dir, f));
        try {
          const isRoom = db
            .prepare("SELECT 1 FROM sqlite_master WHERE name = 'account_revoke'")
            .get();
          if (!isRoom) continue;
          rooms++;
          expect(db.prepare("SELECT COUNT(*) AS n FROM account_revoke").get()).toEqual({ n: 0 });
        } finally {
          db.close();
        }
      }
      expect(rooms).toBe(1);
    } finally {
      base = saved;
      await closeLeftovers();
      if (running) await mf2.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("deleting the account closes every connection, keeps nothing, and refuses old tokens", async () => {
    const a = device();
    const b = device();
    const {
      conns: [ca, cb],
      chain,
    } = await account("user-delete", a, b);
    if (!ca || !cb) throw new Error("not connected");
    await publish(ca.c, appendRevoke(chain, a, b.deviceId, Date.now()));
    await cb.c.waitClosed();
    // A token minted before the deletion, still valid for up to 15 minutes.
    const before = await token({ sub: "user-delete", did: a.deviceId });
    await accountCall("delete", "user-delete");
    await ca.c.waitClosed();
    // Nothing is kept but the marker: no connection is taken again, so nothing is stored again.
    expect(await connectError(before)).toEqual({ status: 401, code: "unauthorized" });
    expect(await connectError(await token({ sub: "user-delete", rep: 9 }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
  });

  it("a reset lifts the marker of a deletion that failed part way", async () => {
    const a = device();
    await accountCall("delete", "user-half-deleted");
    expect(await connectError(await token({ sub: "user-half-deleted", did: a.deviceId }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    // The account still exists (its rows were not deleted), so its owner resets the devices.
    const resetAt = await resetDevices("user-half-deleted", 1);
    const back = await connect(a, "user-half-deleted", Math.floor(resetAt / 1000) + 1, 1);
    expect(back.list).toEqual({ t: "list", v: 1, chain: [] });
    await back.c.close();
  });

  it("raising the epoch (a deleted passkey) closes older connections and keeps the list", async () => {
    const a = device();
    const b = device();
    const { conns, chain } = await account("user-epoch", a, b);
    const [ca, cb] = conns as { c: Client }[];
    if (!ca || !cb) throw new Error("not connected");
    await accountCall("epoch", "user-epoch", 1);
    await ca.c.waitClosed();
    await cb.c.waitClosed();
    expect(await connectError(await token({ sub: "user-epoch", did: a.deviceId }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    // Signed in again, with the new epoch: the device list is still there.
    const back = await connect(a, "user-epoch", undefined, 1);
    expect(back.list.chain).toEqual(chain);
    // Never lowered: a later, smaller epoch changes nothing.
    await accountCall("epoch", "user-epoch", 1);
    expect(back.c.closed).toBeUndefined();
    await back.c.close();
  });

  it("broadcasts pairing frames live within the account only", async () => {
    const a = device();
    const b = device();
    const x = device();
    const ca = await connect(a, "user-pair");
    const cb = await connect(b, "user-pair");
    const cx = await connect(x, "user-pair-other");
    ca.c.send({ t: "pair", v: 1, fromDevice: a.deviceId, data: btoa("hi") });
    expect((await cb.c.next("pair")).data).toBe(btoa("hi"));
    await expectNone(cx.c, "pair");
    for (const c of [ca, cb, cx]) await c.c.close();
  });

  it("with a list, a broadcast goes from a device outside it to the members only", async () => {
    const a = device();
    const b = device();
    const x = device();
    const y = device();
    const {
      conns: [ca, cb],
    } = await account("user-pair-list", a, b);
    if (!ca || !cb) throw new Error("not connected");
    const cx = await connect(x, "user-pair-list");
    const cy = await connect(y, "user-pair-list");
    cx.c.send({ t: "pair", v: 1, fromDevice: x.deviceId, data: btoa("candidate") });
    expect((await ca.c.next("pair")).data).toBe(btoa("candidate"));
    expect((await cb.c.next("pair")).data).toBe(btoa("candidate"));
    await expectNone(cy.c, "pair");
    // A member answers the candidate by name; it cannot broadcast.
    ca.c.send({ t: "pair", v: 1, fromDevice: a.deviceId, data: btoa("all") });
    expect((await ca.c.next("error")).code).toBe("bad_frame");
    ca.c.send({ t: "pair", v: 1, fromDevice: a.deviceId, toDevice: x.deviceId, data: btoa("x") });
    expect((await cx.c.next("pair")).data).toBe(btoa("x"));
    for (const c of [ca, cb, cx, cy]) await c.c.close();
  });

  it("rate-limits a device that floods", async () => {
    const a = device();
    const { c } = await connect(a, "user-flood");
    for (let i = 0; i < 200; i++) c.send({ t: "ack", id: newMessageId() });
    expect((await c.next("error")).code).toBe("rate_limited");
    await c.close();
  });

  it("closes a connection when its access token expires", async () => {
    // Expired a second ago: the Worker still lets it in (it allows for clock skew), but the room
    // goes by the token's own expiry, so the next frame closes the connection.
    const a = device();
    const c = await open(await token({ sub: "user-exp-conn", did: a.deviceId }, -1));
    c.send(signRelayHello(a, (await c.next("challenge")).nonce));
    expect((await c.next("error")).code).toBe("token_expired");
    await c.waitClosed();
    expect(c.closed?.code).toBe(4001);
  });

  it("keeps the old connection until the new one has its ready, then closes it as replaced", async () => {
    const a = device();
    const { c: old } = await connect(a, "user-swap");
    const second = await open(await token({ sub: "user-swap", did: a.deviceId }));
    second.send(signRelayHello(a, (await second.next("challenge")).nonce));
    await second.next("ready");
    await old.waitClosed();
    expect(old.closed?.code).toBe(1000);
    expect(old.closed?.reason).toBe("replaced");
    // The new connection works and the device is still online.
    second.send({ t: "ack", id: newMessageId() });
    await second.next("list");
    await second.close();
  });

  it("answers ping with pong without a frame", async () => {
    const a = device();
    const { c } = await connect(a, "user-ping");
    const pong = new Promise<string>((resolve) =>
      c.ws.addEventListener("message", (e) => resolve(String(e.data))),
    );
    c.send("ping");
    expect(await pong).toBe("pong");
    await c.close();
  });
});

describe("the daemon's relay client against the relay", () => {
  type Events = {
    ready: string[][];
    frames: RelayFrame[];
    down: { detail: string; code?: string }[];
  };

  function client(id: DeviceIdentity, bearer: string) {
    const ev: Events = { ready: [], frames: [], down: [] };
    const conn = new RelayConnection({
      url: wsUrl(),
      identity: id,
      token: bearer,
      events: {
        ready: (online) => ev.ready.push(online),
        frame: (f) => ev.frames.push(f),
        down: (detail, code) => ev.down.push(code === undefined ? { detail } : { detail, code }),
      },
    });
    openConnections.add(conn);
    conn.start();
    return { conn, ev };
  }

  async function until(f: () => boolean, what: string): Promise<void> {
    const end = Date.now() + 5_000;
    while (!f()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  it("connects, signs the hello and carries a sealed envelope", async () => {
    const a = device();
    const b = device();
    const A = client(a, await token({ sub: "user-client", did: a.deviceId }));
    const B = client(b, await token({ sub: "user-client", did: b.deviceId }));
    await until(() => A.ev.ready.length > 0 && B.ev.ready.length > 0, "both ready");
    const chain = listOf(a, b);
    A.conn.send({ t: "list", v: 1, chain });
    await until(
      () => B.ev.frames.some((f) => f.t === "list" && f.chain.length === chain.length),
      "list at B",
    );
    const env = seal(a, b, "over the real client");
    expect(A.conn.send(env)).toBe(true);
    await until(() => B.ev.frames.some((f) => f.t === "envelope"), "envelope at B");
    expect(B.ev.frames.find((f) => f.t === "envelope")).toEqual(env);
    A.conn.stop();
    B.conn.stop();
  });

  it("explains a refused upgrade with the relay's error code", async () => {
    const D = client(device(), await token({ sub: "user-exp" }, -120));
    await until(() => D.ev.down.length > 0, "down");
    expect(D.ev.down[0]?.code).toBe("token_expired");
  });
});

describe("the device limit of the plan", () => {
  /** Connect `id` on a login with the given plan claims. */
  async function connectAs(
    id: DeviceIdentity,
    sub: string,
    claims: { plan?: string; mdv?: number },
  ) {
    const c = await open(await token({ sub, did: id.deviceId, ...claims }));
    c.send(signRelayHello(id, (await c.next("challenge")).nonce));
    return c;
  }

  it("lets a free account link two computers and refuses a third", async () => {
    const [a, b, c] = [device(), device(), device()] as [
      DeviceIdentity,
      DeviceIdentity,
      DeviceIdentity,
    ];
    const ca = await connectAs(a, "user-free-2", { plan: "free" });
    await ca.next("ready");
    const cb = await connectAs(b, "user-free-2", { plan: "free" });
    await cb.next("ready");
    const cc = await connectAs(c, "user-free-2", { plan: "free" });
    const e = await cc.next("error");
    expect(e).toMatchObject({ code: "device_limit", maxDevices: 2 });
    await cc.waitClosed();
    expect(cc.closed?.code).toBe(1008);
    // The two it has keep working, and a known device reconnects.
    await ca.close();
    const again = await connectAs(a, "user-free-2", { plan: "free" });
    await again.next("ready");
    await again.close();
    await cb.close();
  });

  it("takes a revoked device's place back", async () => {
    const [a, b, c] = [device(), device(), device()] as [
      DeviceIdentity,
      DeviceIdentity,
      DeviceIdentity,
    ];
    const sub = "user-free-revoke";
    const { conns, chain } = await account(sub, a, b);
    const [ca] = conns as { c: Client }[];
    if (!ca) throw new Error("not connected");
    const revoked = appendRevoke(chain, a, b.deviceId, Date.now());
    await publish(ca.c, revoked);
    const cc = await connectAs(c, sub, { plan: "free" });
    await cc.next("ready");
    for (const x of [ca, ...conns.slice(1)]) await x.c.close();
    await cc.close();
  });

  it("refuses a device list that grows past the limit, and lets it shrink", async () => {
    const [a, b, c] = [device(), device(), device()] as [
      DeviceIdentity,
      DeviceIdentity,
      DeviceIdentity,
    ];
    const sub = "user-free-list";
    const ca = await connectAs(a, sub, { plan: "pro" });
    await ca.next("ready");
    await ca.next("list");
    // A pro login stores three members, then the same account on a free login cannot add a fourth.
    const three = listOf(a, b, c);
    await publish(ca, three);
    await ca.close();
    const free = await connectAs(a, sub, { plan: "free" });
    await free.next("ready");
    await free.next("list");
    const four = appendAdd(three, a, publicRecord(device(), "x"), Date.now());
    free.send({ t: "list", v: 1, chain: four });
    expect(await free.next("error")).toMatchObject({ code: "device_limit", maxDevices: 2 });
    // Shrinking is always allowed.
    await publish(free, appendRevoke(three, a, c.deviceId, Date.now()));
    await free.close();
  });

  it("pauses all but the 2 most recently used computers when Pro ends, and brings them back", async () => {
    const [a, b, c] = [device(), device(), device()] as [
      DeviceIdentity,
      DeviceIdentity,
      DeviceIdentity,
    ];
    const sub = "user-pro-ended";
    for (const id of [a, b, c]) {
      const x = await connectAs(id, sub, { plan: "pro" });
      await x.next("ready");
      await x.close();
      await new Promise((r) => setTimeout(r, 15));
    }
    // a was used longest ago: it is the one that pauses.
    const stale = await connectAs(a, sub, { plan: "free", mdv: 2 });
    const e = await stale.next("error");
    expect(e).toMatchObject({ code: "device_limit", maxDevices: 2 });
    expect(e.message).toMatch(/paused.*Remove a computer or subscribe/);
    await stale.waitClosed();
    for (const id of [b, c]) {
      const x = await connectAs(id, sub, { plan: "free", mdv: 2 });
      await x.next("ready");
      await x.close();
    }
    // Refusing a did not make it more recent: it is still the one paused. Nothing was deleted.
    const again = await connectAs(a, sub, { plan: "free", mdv: 2 });
    expect((await again.next("error")).code).toBe("device_limit");
    // Pro again: it reconnects.
    const back = await connectAs(a, sub, { plan: "pro" });
    await back.next("ready");
    await back.close();
  });

  it("follows the token's own limit, and the plan's default without one", async () => {
    const [a, b, c] = [device(), device(), device()] as [
      DeviceIdentity,
      DeviceIdentity,
      DeviceIdentity,
    ];
    for (const claims of [{ plan: "pro" }, { plan: "free", mdv: 3 }]) {
      const sub = `user-limit-${claims.mdv ?? claims.plan}`;
      const open3 = [];
      for (const id of [a, b, c]) {
        const x = await connectAs(id, sub, claims);
        await x.next("ready");
        open3.push(x);
      }
      for (const x of open3) await x.close();
    }
    const one = await connectAs(a, "user-one", { plan: "pro", mdv: 1 });
    await one.next("ready");
    const two = await connectAs(b, "user-one", { plan: "pro", mdv: 1 });
    expect((await two.next("error")).code).toBe("device_limit");
    await one.close();
  });

  it("an unlinked device not seen for a day gives up its place", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-relay-persist-"));
    const saved = base;
    let mf2 = startRelay(dir);
    try {
      base = await mf2.ready;
      const sub = "user-unlinked-idle";
      const [a, b, c] = [device(), device(), device()] as [
        DeviceIdentity,
        DeviceIdentity,
        DeviceIdentity,
      ];
      for (const id of [a, b]) {
        const x = await connectAs(id, sub, { plan: "free" });
        await x.next("ready");
        await x.close();
      }
      const full = await connectAs(c, sub, { plan: "free" });
      expect((await full.next("error")).code).toBe("device_limit");
      await closeLeftovers();
      await mf2.dispose();
      const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
        (f) => f.endsWith(".sqlite") && !f.includes("metadata"),
      );
      let aged = 0;
      for (const f of files) {
        const db = new DatabaseSync(join(dir, f));
        try {
          aged += Number(
            db
              .prepare("UPDATE devices SET last_seen = last_seen - ? WHERE device_id = ?")
              .run(25 * 3_600_000, b.deviceId).changes,
          );
        } catch {
          // Not the room's database.
        } finally {
          db.close();
        }
      }
      expect(aged).toBe(1);
      mf2 = startRelay(dir);
      base = await mf2.ready;
      const room = await connectAs(c, sub, { plan: "free" });
      const got = await Promise.race([room.next("ready"), room.next("error")]);
      expect(got.t).toBe("ready");
      await room.close();
    } finally {
      base = saved;
      await closeLeftovers();
      await mf2.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the daemon's client reports device_limit and stops retrying fast", async () => {
    const sub = "user-free-daemon";
    for (const id of [device(), device()]) {
      const x = await connectAs(id, sub, { plan: "free" });
      await x.next("ready");
    }
    const id = device();
    const down: { code?: string }[] = [];
    const conn = new RelayConnection({
      url: wsUrl(),
      identity: id,
      token: await token({ sub, did: id.deviceId, plan: "free" }),
      events: { ready: () => {}, frame: () => {}, down: (_d, code) => down.push({ code }) },
    });
    conn.start();
    await eventually(async () => down[0], "down");
    expect(down[0]).toEqual({ code: "device_limit" });
    conn.stop();
  });
});

describe("ephemeral envelopes and the daily cap", () => {
  /** Run `f` on every Durable Object database in `dir` that is a room's. */
  function onRoomDb(dir: string, f: (db: DatabaseSync) => void): void {
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
      (n) => n.endsWith(".sqlite") && !n.includes("metadata"),
    );
    for (const n of files) {
      const db = new DatabaseSync(join(dir, n));
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'queue'").get()) f(db);
      } finally {
        db.close();
      }
    }
  }

  /** Run the body against a relay that keeps its storage in a directory, then clean up. */
  async function persisted(body: (dir: string, restart: () => Promise<void>) => Promise<void>) {
    const dir = mkdtempSync(join(tmpdir(), "conveno-relay-eph-"));
    const saved = base;
    let mf2 = startRelay(dir);
    try {
      base = await mf2.ready;
      await body(dir, async () => {
        await closeLeftovers();
        await mf2.dispose();
        mf2 = startRelay(dir);
        base = await mf2.ready;
      });
    } finally {
      base = saved;
      await closeLeftovers();
      await mf2.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("sends an ephemeral envelope live, stores nothing and drops it for an offline device", async () => {
    await persisted(async (dir, restart) => {
      const a = device();
      const b = device();
      const {
        conns: [ca, cb],
      } = await account("user-eph", a, b);
      if (!ca || !cb) throw new Error("not connected");
      const live = { ...seal(a, b, "live"), eph: true as const };
      ca.c.send(live);
      expect(await cb.c.next("envelope")).toEqual(live);
      await cb.c.close();
      ca.c.send({ ...seal(a, b, "dropped"), eph: true });
      const kept = seal(a, b, "kept");
      ca.c.send(kept);
      await settle(ca.c);
      const back = await connect(b, "user-eph");
      expect((await back.c.next("envelope")).id).toBe(kept.id);
      await expectNone(back.c, "envelope");
      await back.c.close();
      await ca.c.close();
      // Restarting stops the relay, so its database is complete on disk.
      await restart();
      let rooms = 0;
      onRoomDb(dir, (db) => {
        rooms++;
        expect(db.prepare("SELECT COUNT(*) AS n FROM queue").get()).toEqual({ n: 1 });
      });
      expect(rooms).toBe(1);
    });
  });

  it("answers an error frame when the room fails on a frame", async () => {
    await persisted(async (dir, restart) => {
      const a = device();
      const b = device();
      const { conns } = await account("user-internal", a, b);
      for (const x of conns) await x.c.close();
      await restart();
      onRoomDb(dir, (db) =>
        db.prepare("UPDATE kv SET value = 'not json' WHERE key = 'list_state'").run(),
      );
      await restart();
      const c = await open(await token({ sub: "user-internal", did: a.deviceId, rep: 0 }));
      const challenge = await c.next("challenge");
      c.send(signRelayHello(a, challenge.nonce));
      expect((await c.next("error")).code).toBe("internal");
      await c.close();
    });
  });

  it.each([
    ["free", 2_000],
    ["pro", 20_000],
  ])("counts a %s account's envelopes per UTC day and refuses the rest", async (plan, cap) => {
    await persisted(async (dir, restart) => {
      const a = device();
      const b = device();
      const free = { plan };
      const conns = [await connect(a, `user-cap-${plan}`, undefined, 0, free)];
      conns.push(await connect(b, `user-cap-${plan}`, undefined, 0, free));
      const [ca, cb] = conns as [(typeof conns)[number], (typeof conns)[number]];
      await publish(ca.c, listOf(a, b));
      await cb.c.next("list", (f) => f.chain.length > 0);
      await restart();
      // One envelope below the cap, as the room saved it earlier today.
      const today = new Date().toISOString().slice(0, 10);
      onRoomDb(dir, (db) =>
        db
          .prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('daily', ?)")
          .run(`${today}:${cap - 1}`),
      );
      await restart();
      const fa = await connect(a, `user-cap-${plan}`, undefined, 0, free);
      const fb = await connect(b, `user-cap-${plan}`, undefined, 0, free);
      const last = seal(a, b, "last of the day");
      fa.c.send(last);
      expect((await fb.c.next("envelope")).id).toBe(last.id);
      fa.c.send(seal(a, b, "over"));
      expect((await fa.c.next("error")).code).toBe("daily_limit");
      await expectNone(fb.c, "envelope");
      // Session lists are not counted.
      const eph = { ...seal(a, b, "list"), eph: true as const };
      fa.c.send(eph);
      expect((await fb.c.next("envelope")).id).toBe(eph.id);
      await restart();
      onRoomDb(dir, (db) => {
        expect(db.prepare("SELECT value FROM kv WHERE key = 'daily'").get()).toEqual({
          value: `${today}:${cap}`,
        });
      });
    });
  });
});

describe("a relay with a minimum client version", () => {
  let mfMin: Miniflare;
  let minUrl: string;
  beforeAll(async () => {
    mfMin = startRelay(undefined, { MIN_CLIENT_VERSION: "0.3.0" });
    minUrl = `${(await mfMin.ready).href.replace(/^http/, "ws")}v1/connect`;
  }, 60_000);
  afterAll(async () => {
    await closeLeftovers();
    await mfMin?.dispose();
  });

  /** The first frame after hello, and how the connection closed if it did. */
  async function helloWith(client?: { name: string; version: string }) {
    const id = device();
    const ws = new WebSocket(minUrl, {
      headers: { Authorization: `Bearer ${await token({ did: id.deviceId })}` },
    } as unknown as string[]);
    const c = new Client(ws);
    await c.next("challenge").then(({ nonce }) => {
      const hello = signRelayHello(id, nonce);
      c.send(client ? { ...hello, client } : hello);
    });
    const f = await Promise.race([c.next("error"), c.next("ready")]);
    return { c, f };
  }

  it("refuses an older or unversioned client with upgrade_required and the minimum", async () => {
    for (const client of [undefined, { name: "conveno-cli", version: "0.2.0-rc.16" }]) {
      const { c, f } = await helloWith(client);
      expect(f).toMatchObject({ t: "error", code: "upgrade_required", minVersion: "0.3.0" });
      await c.waitClosed();
      expect(c.closed?.code).toBe(1008);
    }
  });

  it("lets a new enough client in", async () => {
    const { c, f } = await helloWith({ name: "conveno-cli", version: "0.3.0" });
    expect(f.t).toBe("ready");
    await c.close();
  });

  it("the daemon's client stops with upgrade_required and the minimum", async () => {
    const id = device();
    const down: { code?: string; min?: string }[] = [];
    const conn = new RelayConnection({
      url: minUrl,
      identity: id,
      token: await token({ did: id.deviceId }),
      client: { name: "conveno-cli", version: "0.2.0" },
      events: {
        ready: () => {},
        frame: () => {},
        down: (_d, code, min) => down.push({ code, min }),
      },
    });
    conn.start();
    await eventually(async () => down[0], "down");
    expect(down[0]).toEqual({ code: "upgrade_required", min: "0.3.0" });
    conn.stop();
  });
});

describe("linking: outsiders, web adds and reports", () => {
  const approverOf = softApprover(-8);

  /** An account of `a` and `b` with an approver, both connected; plus the outsider `x`. */
  async function setup(sub: string, claims: { mdv?: number } = {}) {
    const a = device();
    const b = device();
    const x = device();
    const chain = appendApprover(listOf(a, b), a, approverOf.approver, Date.now());
    const ca = await connect(a, sub, undefined, 0, claims);
    const cb = await connect(b, sub, undefined, 0, claims);
    await publish(ca.c, chain);
    await cb.c.next("list", (f) => f.chain.length > 0);
    return { a, b, x, chain, ca, cb, sub };
  }

  /** The web add of `id` at the end of `chain`, as the approve page and the new computer build it. */
  function webAdd(
    chain: ChainEntry[],
    id: DeviceIdentity,
    o: { seq?: number; prev?: string } = {},
  ) {
    const r = {
      seq: o.seq ?? chain.length,
      prev: o.prev ?? chainHead(chain).head,
      ts: Date.now(),
      device: publicRecord(id, "web"),
    };
    return webAddEntry(r, approverOf.approver.approverId, approverOf.assert(webAddChallenge(r)));
  }

  it("tells an outsider how many members are online, as they connect and leave", async () => {
    const t = await setup("user-online");
    const cx = await connect(t.x, t.sub);
    expect((cx.list as { online?: number }).online).toBe(2);
    await t.cb.c.close();
    expect((await cx.c.next("list")).online).toBe(1);
    const back = await connect(t.b, t.sub);
    expect((await cx.c.next("list")).online).toBe(2);
    for (const c of [t.ca, back, cx]) await c.c.close();
  });

  it("sends an outsider presence of members only after its pairing broadcast", async () => {
    const t = await setup("user-commit");
    const cx = await connect(t.x, t.sub);
    await t.cb.c.close();
    await expectNone(cx.c, "presence");
    cx.c.send({ t: "pair", v: 1, fromDevice: t.x.deviceId, data: btoa("commit") });
    expect((await cx.c.next("presence", (f) => f.deviceId === t.a.deviceId)).online).toBe(true);
    const back = await connect(t.b, t.sub);
    expect((await cx.c.next("presence", (f) => f.deviceId === t.b.deviceId)).online).toBe(true);
    await back.c.close();
    expect((await cx.c.next("presence", (f) => f.deviceId === t.b.deviceId)).online).toBe(false);
    for (const c of [t.ca, cx]) await c.c.close();
  });

  it("never tells an outsider about another outsider", async () => {
    const t = await setup("user-outsiders");
    const cx = await connect(t.x, t.sub);
    cx.c.send({ t: "pair", v: 1, fromDevice: t.x.deviceId, data: btoa("commit") });
    await cx.c.next("presence", (f) => f.deviceId === t.a.deviceId);
    await cx.c.next("presence", (f) => f.deviceId === t.b.deviceId);
    const y = await connect(device(), t.sub);
    await y.c.close();
    await expectNone(cx.c, "presence");
    for (const c of [t.ca, t.cb, cx]) await c.c.close();
  });

  it("stores a web add, sends the list to all and reports the device as added via the web", async () => {
    const t = await setup("user-join");
    const cx = await connect(t.x, t.sub);
    const entry = webAdd(t.chain, t.x);
    cx.c.send({ t: "join", v: 1, entry });
    const mine = await cx.c.next("list", (f) => f.chain.length > 0);
    expect(mine.chain).toEqual([...t.chain, entry]);
    expect((await t.ca.c.next("list", (f) => f.chain.length > t.chain.length)).chain).toHaveLength(
      t.chain.length + 1,
    );
    const rows = await eventually(async () => {
      const r = (await reported("added", t.sub)) as { deviceId: string; via: string }[];
      return r.some((x) => x.deviceId === t.x.deviceId) ? r : undefined;
    }, "add report");
    expect(rows.find((x) => x.deviceId === t.x.deviceId)).toMatchObject({ via: "web" });
    for (const c of [t.ca, t.cb, cx]) await c.c.close();
  });

  it("refuses a web add whose place moved on, with reason stale", async () => {
    const t = await setup("user-join-stale");
    const cx = await connect(t.x, t.sub);
    const entry = webAdd(t.chain, t.x);
    await publish(t.ca.c, appendAdd(t.chain, t.a, publicRecord(device(), "c"), Date.now()));
    cx.c.send({ t: "join", v: 1, entry });
    expect(await cx.c.next("error")).toMatchObject({ code: "list_rejected", reason: "stale" });
    for (const [seq, prev] of [
      [t.chain.length + 1, chainHead(t.chain).head],
      [t.chain.length, "00".repeat(32)],
    ] as const) {
      cx.c.send({ t: "join", v: 1, entry: webAdd(t.chain, t.x, { seq, prev }) });
      expect((await cx.c.next("error")).reason).toBe("stale");
    }
    for (const c of [t.ca, t.cb, cx]) await c.c.close();
  });

  it("refuses a web add from a member", async () => {
    const t = await setup("user-join-member");
    t.cb.c.send({ t: "join", v: 1, entry: webAdd(t.chain, t.b) });
    expect(await t.cb.c.next("error")).toMatchObject({
      code: "list_rejected",
      reason: "not_allowed",
    });
    for (const c of [t.ca, t.cb]) await c.c.close();
  });

  it("refuses a web add for another device id or for a key the id is not bound to", async () => {
    const t = await setup("user-join-id");
    const cx = await connect(t.x, t.sub);
    cx.c.send({ t: "join", v: 1, entry: webAdd(t.chain, device()) });
    expect(await cx.c.next("error")).toMatchObject({
      code: "list_rejected",
      reason: "not_allowed",
    });
    const other = generateIdentity(t.x.deviceId);
    cx.c.send({ t: "join", v: 1, entry: webAdd(t.chain, other) });
    expect(await cx.c.next("error")).toMatchObject({
      code: "list_rejected",
      reason: "not_allowed",
    });
    for (const c of [t.ca, t.cb, cx]) await c.c.close();
  });

  it("refuses a web add that does not verify and an entry that is not a web add", async () => {
    const t = await setup("user-join-invalid");
    const cx = await connect(t.x, t.sub);
    const good = webAdd(t.chain, t.x);
    const forged = { ...good, ts: good.ts + 1 };
    cx.c.send({ t: "join", v: 1, entry: forged });
    expect(await cx.c.next("error")).toMatchObject({ code: "list_rejected", reason: "invalid" });
    const signed = appendAdd(t.chain, t.a, publicRecord(t.x, "x"), Date.now()).at(-1);
    cx.c.send({ t: "join", v: 1, entry: signed });
    expect(await cx.c.next("error")).toMatchObject({ code: "list_rejected", reason: "invalid" });
    cx.c.send({ t: "join", v: 1, entry: { junk: true } });
    expect(await cx.c.next("error")).toMatchObject({ code: "list_rejected", reason: "invalid" });
    for (const c of [t.ca, t.cb, cx]) await c.c.close();
  });

  it("refuses a web add past the plan's device limit", async () => {
    const a = device();
    const x = device();
    const chain = appendApprover(listOf(a, device()), a, approverOf.approver, Date.now());
    const ca = await connect(a, "user-join-limit", undefined, 0, { mdv: 2 });
    await publish(ca.c, chain);
    const cx = await connect(x, "user-join-limit", undefined, 0, { mdv: 2 });
    cx.c.send({ t: "join", v: 1, entry: webAdd(chain, x) });
    expect(await cx.c.next("error")).toMatchObject({ code: "device_limit", maxDevices: 2 });
    for (const c of [ca, cx]) await c.c.close();
  });

  it("refuses a web add while there is no list", async () => {
    const x = device();
    const cx = await connect(x, "user-join-nolist");
    cx.c.send({ t: "join", v: 1, entry: webAdd(listOf(device()), x) });
    expect(await cx.c.next("error")).toMatchObject({
      code: "list_rejected",
      reason: "not_allowed",
    });
    await cx.c.close();
  });

  it("reports added devices and approvers, and an approver's removal", async () => {
    const t = await setup("user-reports");
    const { approverId, credentialId } = approverOf.approver;
    const rows = await eventually(async () => {
      const r = (await reported("approvers", t.sub)) as {
        approverId: string;
        credentialId: string;
        active: boolean;
      }[];
      return r.length ? r : undefined;
    }, "approver report");
    expect(rows).toEqual([{ approverId, credentialId, active: true }]);
    const added = await eventually(async () => {
      const r = (await reported("added", t.sub)) as { deviceId: string; via: string }[];
      return r.length >= 2 ? r : undefined;
    }, "add report");
    expect(added.map((x) => [x.deviceId, x.via]).sort()).toEqual(
      [t.a, t.b].map((d) => [d.deviceId, "computer"]).sort(),
    );
    await publish(t.ca.c, appendRevoke(t.chain, t.a, approverId, Date.now()));
    const after = await eventually(async () => {
      const r = (await reported("approvers", t.sub)) as { active: boolean }[];
      return r.length >= 2 ? r : undefined;
    }, "approver removal");
    expect(after.at(-1)).toMatchObject({ approverId, credentialId, active: false });
    for (const c of [t.ca, t.cb]) await c.c.close();
  });
});
