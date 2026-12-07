// Token checks against a JWKS endpoint that fails, is slow to change, or rate-limits.
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyAccessToken } from "./auth.js";

const DID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
let n = 0;
const jwksUrl = () => `https://accounts.test/${n++}/jwks`;

async function signer(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "EdDSA", use: "sig" };
  const token = (claims: Record<string, unknown> = {}) =>
    new SignJWT({ plan: "pro", did: DID, rep: 0, ...claims })
      .setProtectedHeader({ alg: "EdDSA", kid })
      .setSubject("acct")
      .setIssuer("https://accounts.test")
      .setAudience("conveno")
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(privateKey);
  return { jwk, token };
}

const env = (url: string) => ({
  ACCOUNT_JWKS_URL: url,
  ACCOUNT_ISSUER: "https://accounts.test",
  ACCOUNT_AUDIENCE: "conveno",
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the fetched keys for hours instead of ten minutes", async () => {
  const url = jwksUrl();
  const a = await signer("k1");
  const fetchMock = vi.fn(async () => Response.json({ keys: [a.jwk] }));
  vi.stubGlobal("fetch", fetchMock);
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
  vi.advanceTimersByTime(11 * 60 * 60 * 1000);
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("keeps using the last good keys when a refetch is rate-limited or fails", async () => {
  const url = jwksUrl();
  const a = await signer("k1");
  let mode: "ok" | "429" | "down" = "ok";
  const fetchMock = vi.fn(async () => {
    if (mode === "429") return new Response("slow down", { status: 429 });
    if (mode === "down") throw new TypeError("network");
    return Response.json({ keys: [a.jwk] });
  });
  vi.stubGlobal("fetch", fetchMock);
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
  // The cache runs out and the endpoint refuses: the old keys still verify.
  vi.advanceTimersByTime(13 * 60 * 60 * 1000);
  mode = "429";
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
  const calls = fetchMock.mock.calls.length;
  // It does not ask again for every token while it is failing.
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(calls);
  vi.advanceTimersByTime(31_000);
  mode = "down";
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
});

it("fetches again for a key it does not know, and still refuses one that is not there", async () => {
  const url = jwksUrl();
  const a = await signer("k1");
  const b = await signer("k2");
  const c = await signer("k3");
  let keys = [a.jwk];
  const fetchMock = vi.fn(async () => Response.json({ keys }));
  vi.stubGlobal("fetch", fetchMock);
  expect((await verifyAccessToken(await a.token(), env(url))).ok).toBe(true);
  keys = [a.jwk, b.jwk];
  vi.advanceTimersByTime(61_000);
  expect((await verifyAccessToken(await b.token(), env(url))).ok).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(61_000);
  const r = await verifyAccessToken(await c.token(), env(url));
  expect(r.ok).toBe(false);
});

it("fails when the keys never could be fetched", async () => {
  const url = jwksUrl();
  const a = await signer("k1");
  vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
  const r = await verifyAccessToken(await a.token(), env(url));
  expect(r.ok).toBe(false);
});

it("gives each plan its device limit, unless the token names one", async () => {
  const url = jwksUrl();
  const a = await signer("k1");
  vi.stubGlobal("fetch", async () => Response.json({ keys: [a.jwk] }));
  const limit = async (claims: Record<string, unknown>) => {
    const r = await verifyAccessToken(await a.token(claims), env(url));
    return r.ok ? r.maxDevices : r.code;
  };
  expect(await limit({})).toBe(64);
  expect(await limit({ plan: "free" })).toBe(2);
  expect(await limit({ plan: "free", mdv: 5 })).toBe(5);
  expect(await limit({ plan: "pro", mdv: 100 })).toBe(64);
  expect(await limit({ plan: "free", mdv: 0 })).toBe("unauthorized");
  expect(await limit({ plan: "free", mdv: "2" })).toBe("unauthorized");
  expect(await limit({ plan: "enterprise" })).toBe("unauthorized");
});
