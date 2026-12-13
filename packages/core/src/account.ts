import { readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { hostname } from "node:os";
import {
  ACCOUNT_DEVICE_CLIENT_ID,
  AccountMeResponse,
  APPROVER_SETUP_TICKET_HEADER,
  ApproverSetupResponse,
  ApproverSetupStatusResponse,
  AuthTokenResponse,
  DEVICE_GRANT_TYPE,
  DeviceCodeResponse,
  DeviceLinkRequestResponse,
  DeviceLinkStatusResponse,
  DeviceName,
  DevicePlatform,
  DeviceTokenError,
  DeviceTokenSuccess,
} from "@conveno/protocol";
import { writePrivateFile } from "./private-file.js";
import type { Env } from "./win-spawn.js";

/**
 * Conveno account tokens on this machine, and how to get and renew them.
 *
 * The account server (api.conveno.dev) signs a short-lived access token, a
 * JWT, and the CLI keeps it with a long-lived refresh token in `<data dir>/account.json`
 * (mode 0600, a user-only ACL on Windows). The relay's client reads the access token with
 * {@link currentAccessToken}. The contract is PROTOCOL.md section 8; the response schemas
 * (`account-api.ts`) and the JSON fixtures under packages/protocol/fixtures/account-api pin it,
 * and every response below is checked against those schemas.
 *
 * A self-hosted setup points the CLI at its own servers with `CONVENO_API_URL`,
 * `CONVENO_APP_URL`, `CONVENO_RELAY_URL` and
 * `CONVENO_APPROVE_ORIGIN`. The account server a login came from is saved with its tokens, and the
 * refresh token is only ever sent back there.
 *
 * The computer reports itself to the account server: its name and platform go with the device
 * bind and with every access token renewal, and the platform goes with the device code request.
 * Every field is optional, and an invalid one is dropped, never sent.
 */

export const ACCOUNT_API = "https://api.conveno.dev";
/** The hosted web app, where billing lives. */
export const APP_URL = "https://app.conveno.dev";
/** The page that approves a new computer, which a passkey is bound to. */
export const APPROVE_ORIGIN = "https://approve.conveno.dev";
/** The hosted relay. */
export const RELAY_URL = "wss://relay.conveno.dev/v1/connect";
/** The `client_id` of the device authorization grant. The server accepts only this one. */
export const DEVICE_CLIENT_ID = ACCOUNT_DEVICE_CLIENT_ID;
/** Renew an access token this long before it expires, so a request never carries a dead one. */
export const REFRESH_SKEW_MS = 60_000;

/** What `account.json` holds. */
export interface AccountTokens {
  /** Short-lived JWT. `sub` is the user id, `plan` is "free" or "pro". Send it to the relay. */
  accessToken: string;
  /** Long-lived secret that buys new access tokens. Never send it anywhere but the account API. */
  refreshToken: string;
  /** When the access token expires, in milliseconds since the epoch. */
  expiresAt: number;
  /**
   * The account server that issued the tokens. Files from before it was saved have none: they
   * came from `CONVENO_API_URL` or {@link ACCOUNT_API}.
   */
  apiBase?: string;
}

export type AccountErrorCode =
  | "not_logged_in"
  /** The server no longer knows the refresh token. The user must run `conveno login`. */
  | "session_expired"
  /** The user pressed No, or the code was never approved in time. */
  | "denied"
  | "expired"
  | "network"
  | "server"
  /** The account server says the device list revoked the device this login is bound to. */
  | "device_revoked";

export class AccountError extends Error {
  constructor(
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

/** How this computer reports itself to the account server. */
export interface DeviceDetails {
  name?: string;
  platform?: DevicePlatform;
}

/** The platform as the account server names it, from `process.platform` by default. */
export function devicePlatform(p: string = process.platform): DevicePlatform | undefined {
  if (p === "darwin") return "macos";
  if (p === "win32") return "windows";
  if (p === "linux") return "linux";
  return undefined;
}

/**
 * How this computer reports itself before it has a name in a device list: its host name, cleaned
 * the way the daemon cleans the name it shows (letters, digits, `._-` and spaces; 64 characters).
 */
export function localDeviceDetails(host: string = hostname(), p?: string): DeviceDetails {
  const name = host
    .replace(/[^\p{L}\p{N}._ -]/gu, "")
    .trim()
    .slice(0, 64);
  const platform = devicePlatform(p);
  return { name: name || "device", ...(platform ? { platform } : {}) };
}

/** The details that are valid to send: a name that is not a {@link DeviceName} is dropped. */
function validDetails(d: DeviceDetails | undefined): DeviceDetails {
  const out: DeviceDetails = {};
  const name = DeviceName.safeParse(d?.name?.trim());
  if (name.success) out.name = name.data;
  const platform = DevicePlatform.safeParse(d?.platform);
  if (platform.success) out.platform = platform.data;
  return out;
}

/** Things a test replaces. Production code passes none of them. */
export interface AccountIo {
  /** Renew an access token that has less than this left. Default {@link REFRESH_SKEW_MS}. */
  minValidMs?: number;
  /** The account server. Defaults to {@link ACCOUNT_API}. */
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Wait this many milliseconds. Tests pass a fake that returns at once. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * What this computer tells the account server about itself. Only `requestAccessToken` and
   * `bindAccountDevice` send the name. `requestDeviceCode` sends this machine's platform unless
   * this field is set, and then sends only what it holds.
   */
  device?: DeviceDetails;
}

const trimBase = (url: string): string => url.replace(/\/+$/, "");
const base = (io: AccountIo): string => trimBase(io.apiBase ?? ACCOUNT_API);
/** Where requests carrying these tokens go: the server that issued them, never another one. */
const baseFor = (t: AccountTokens, io: AccountIo): string =>
  t.apiBase ? trimBase(t.apiBase) : base(io);
const doFetch = (io: AccountIo): typeof fetch => io.fetch ?? fetch;
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const clock = (io: AccountIo): number => (io.now ?? Date.now)();

// --- The token file -------------------------------------------------------------------------

function isTokens(v: unknown): v is AccountTokens {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  return (
    typeof t.accessToken === "string" &&
    typeof t.refreshToken === "string" &&
    t.refreshToken.length > 0 &&
    typeof t.expiresAt === "number" &&
    Number.isFinite(t.expiresAt) &&
    (t.apiBase === undefined || (typeof t.apiBase === "string" && t.apiBase.length > 0))
  );
}

// --- Which servers -------------------------------------------------------------------------

/**
 * The account server for a new login: `CONVENO_API_URL`, else {@link ACCOUNT_API}. Every other
 * request uses {@link signedInAccountApi}.
 */
export const loginAccountApi = (env: Env = process.env): string =>
  trimBase(env.CONVENO_API_URL || ACCOUNT_API);

/**
 * The account server of the saved login: the one saved in `account.json`, else
 * `CONVENO_API_URL`, else {@link ACCOUNT_API}. Also the server whose `/account` page the user
 * should visit.
 */
export function signedInAccountApi(path: string, env: Env = process.env): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isTokens(parsed) && parsed.apiBase) return trimBase(parsed.apiBase);
  } catch {
    // No login, or an unreadable file: fall through.
  }
  return loginAccountApi(env);
}

/** The web app: `CONVENO_APP_URL`, else {@link APP_URL}. Dev and test setups point it at their own app. */
export const appUrl = (env: Env = process.env): string => trimBase(env.CONVENO_APP_URL || APP_URL);

/**
 * The origin web approval passkeys are bound to: `CONVENO_APPROVE_ORIGIN` (a self-hosted setup),
 * else {@link APPROVE_ORIGIN}. Never taken from a server response.
 */
export const approveOrigin = (env: Env = process.env): string =>
  trimBase(env.CONVENO_APPROVE_ORIGIN || APPROVE_ORIGIN);

/** The relay the daemon connects to: `CONVENO_RELAY_URL`, else {@link RELAY_URL}. */
export const relayUrl = (env: Env = process.env): string => env.CONVENO_RELAY_URL || RELAY_URL;

/** The saved tokens, or null when the user is not logged in or the file is unreadable. */
export async function readAccountTokens(path: string): Promise<AccountTokens | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isTokens(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Save the tokens, readable by this user only. See {@link writePrivateFile}. */
export async function writeAccountTokens(path: string, tokens: AccountTokens): Promise<void> {
  const body = `${JSON.stringify(
    {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      ...(tokens.apiBase ? { apiBase: tokens.apiBase } : {}),
    },
    null,
    2,
  )}\n`;
  await writePrivateFile(path, body);
}

/** Delete the saved tokens. Returns whether there was a file. */
export async function clearAccountTokens(path: string): Promise<boolean> {
  try {
    await rm(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

// --- Access tokens --------------------------------------------------------------------------

/** The `exp` claim of a JWT in milliseconds. It is read, not verified: the relay verifies. */
export function jwtExpiry(jwt: string): number | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof claims.exp === "number" ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Is the access token good for at least {@link REFRESH_SKEW_MS} more. */
export const isFresh = (
  t: AccountTokens,
  nowMs: number,
  skewMs: number = REFRESH_SKEW_MS,
): boolean => t.expiresAt - nowMs > skewMs;

/**
 * Trade the refresh token for a new access token: `GET /api/auth/token` with the refresh token
 * as a Bearer token.
 */
export async function requestAccessToken(
  refreshToken: string,
  io: AccountIo = {},
): Promise<{ accessToken: string; expiresAt: number }> {
  let res: Response;
  try {
    const query = new URLSearchParams(validDetails(io.device) as Record<string, string>).toString();
    res = await doFetch(io)(`${base(io)}/api/auth/token${query ? `?${query}` : ""}`, {
      headers: { authorization: `Bearer ${refreshToken}`, accept: "application/json" },
    });
  } catch {
    throw new AccountError("network", "Could not reach the Conveno account server.");
  }
  if (res.status === 401 || res.status === 403) {
    throw new AccountError("session_expired", "The login has expired or was revoked.");
  }
  if (!res.ok) throw new AccountError("server", `The account server answered ${res.status}.`);
  const body = AuthTokenResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) {
    throw new AccountError("server", "The account server sent no access token.");
  }
  // 15 minutes is the server's setting. Use it only when the token has no readable `exp`.
  const expiresAt = jwtExpiry(body.data.token) ?? clock(io) + 15 * 60_000;
  return { accessToken: body.data.token, expiresAt };
}

/** Renew the access token and save it. The refresh token stays as it is. */
export async function refreshAccountTokens(
  path: string,
  io: AccountIo = {},
): Promise<AccountTokens> {
  const current = await readAccountTokens(path);
  if (!current) throw new AccountError("not_logged_in", "Not logged in. Run conveno login.");
  const fresh = await requestAccessToken(current.refreshToken, {
    ...io,
    apiBase: baseFor(current, io),
  });
  const next: AccountTokens = {
    ...fresh,
    refreshToken: current.refreshToken,
    ...(current.apiBase ? { apiBase: current.apiBase } : {}),
  };
  await writeAccountTokens(path, next);
  return next;
}

/**
 * The access token to send to the relay. Renews it first when it is within a minute of
 * expiring. Returns null when the user never ran `conveno login`; throws
 * {@link AccountError} when the login is no longer valid (code `session_expired`) or the
 * server cannot be reached (`network`).
 */
export async function currentAccessToken(path: string, io: AccountIo = {}): Promise<string | null> {
  const tokens = await readAccountTokens(path);
  if (!tokens) return null;
  if (isFresh(tokens, clock(io), io.minValidMs)) return tokens.accessToken;
  return (await refreshAccountTokens(path, io)).accessToken;
}

// --- Relay device binding ------------------------------------------------------------------

/** A claim of a JWT, read without verifying it (the relay verifies). */
export function jwtClaim(jwt: string, name: string): unknown {
  const part = jwt.split(".")[1];
  if (!part) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    return claims[name];
  } catch {
    return undefined;
  }
}

async function devicePost(
  path: string,
  route: "bind",
  deviceId: string,
  io: AccountIo,
): Promise<Response> {
  const tokens = await readAccountTokens(path);
  if (!tokens) throw new AccountError("not_logged_in", "Not logged in. Run conveno login.");
  try {
    return await doFetch(io)(`${baseFor(tokens, io)}/api/device/${route}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.refreshToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ deviceId, ...validDetails(io.device) }),
    });
  } catch {
    throw new AccountError("network", "Could not reach the Conveno account server.");
  }
}

/**
 * Bind this login to the relay device id, once, and renew the access token so it carries the id
 * as its `did` claim. The relay accepts a token only for that device. Returns the new token.
 * A login already bound to another id, or an id that was revoked, is `session_expired`: the user
 * must run `conveno login` again (on a device that is not revoked).
 */
/** The account server says a reset of the account's computers has not finished yet. */
export const RESET_FINISHING = "Finishing a reset. Try again in a minute.";

export async function bindAccountDevice(
  path: string,
  deviceId: string,
  io: AccountIo = {},
): Promise<string> {
  const res = await devicePost(path, "bind", deviceId, io);
  if (res.status === 401) {
    throw new AccountError("session_expired", "The login has expired or was revoked.");
  }
  if (res.status === 403) {
    throw new AccountError("device_revoked", "This device was revoked from your device list.");
  }
  if (res.status === 409) {
    throw new AccountError(
      "session_expired",
      "This login belongs to another computer. Run conveno login on this computer again.",
    );
  }
  if (res.status === 503) throw new AccountError("server", RESET_FINISHING);
  if (!res.ok) throw new AccountError("server", `The account server answered ${res.status}.`);
  // The 200 body (`DeviceBindResponse`) carries nothing the client needs: the renewed token does.
  return (await refreshAccountTokens(path, io)).accessToken;
}

// --- Linking calls --------------------------------------------------------------------------

/** One call with the refresh token. A 401 is `session_expired`; any other failure is `server`. */
async function linkCall(
  path: string,
  io: AccountIo,
  method: "GET" | "POST" | "DELETE",
  route: string,
  o: { query?: Record<string, string>; headers?: Record<string, string>; body?: unknown } = {},
): Promise<Response> {
  const tokens = await readAccountTokens(path);
  if (!tokens) throw new AccountError("not_logged_in", "Not logged in. Run conveno login.");
  const query = o.query ? `?${new URLSearchParams(o.query).toString()}` : "";
  let res: Response;
  try {
    res = await doFetch(io)(`${baseFor(tokens, io)}${route}${query}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens.refreshToken}`,
        accept: "application/json",
        ...o.headers,
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(o.body ?? {}) } : {}),
    });
  } catch {
    throw new AccountError("network", "Could not reach the Conveno account server.");
  }
  if (res.status === 401) {
    throw new AccountError("session_expired", "The login has expired or was revoked.");
  }
  if (!res.ok) throw new AccountError("server", `The account server answered ${res.status}.`);
  return res;
}

const unexpected = () =>
  new AccountError("server", "The account server sent an unexpected answer.");

/** What a computer that asks to link tells the account service: the web entry it would sign. */
export interface LinkRequestBody {
  seq: number;
  prev: string;
  ts: number;
  device: { deviceId: string; name: string; signingKey: string; kxKey: string };
}

/** `POST /api/device/link-request`: this computer waits. `web` says approval on the web is set up. */
export async function postLinkRequest(
  path: string,
  request: LinkRequestBody | undefined,
  io: AccountIo = {},
): Promise<DeviceLinkRequestResponse> {
  const res = await linkCall(path, io, "POST", "/api/device/link-request", { body: request });
  const body = DeviceLinkRequestResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) throw unexpected();
  return body.data;
}

/** `GET /api/device/link-request`: whether the web approved or declined. */
export async function getLinkRequest(
  path: string,
  io: AccountIo = {},
): Promise<DeviceLinkStatusResponse> {
  const res = await linkCall(path, io, "GET", "/api/device/link-request");
  const body = DeviceLinkStatusResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) throw unexpected();
  return body.data;
}

/** `DELETE /api/device/link-request`: this computer stopped waiting. */
export async function deleteLinkRequest(path: string, io: AccountIo = {}): Promise<void> {
  await linkCall(path, io, "DELETE", "/api/device/link-request");
}

/** `POST /api/approver/setup`: a ticket and the page for setting up web approval. */
export async function postApproverSetup(
  path: string,
  io: AccountIo = {},
): Promise<ApproverSetupResponse> {
  const res = await linkCall(path, io, "POST", "/api/approver/setup");
  const body = ApproverSetupResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) throw unexpected();
  return body.data;
}

/** `GET /api/approver/setup`: whether the passkey for `ticket` came back. */
export async function getApproverSetup(
  path: string,
  ticket: string,
  io: AccountIo = {},
): Promise<ApproverSetupStatusResponse> {
  const res = await linkCall(path, io, "GET", "/api/approver/setup", {
    headers: { [APPROVER_SETUP_TICKET_HEADER]: ticket },
  });
  const body = ApproverSetupStatusResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) throw unexpected();
  return body.data;
}

// --- Plan and trial -------------------------------------------------------------------------

export interface AccountStatus {
  user: { id: string; name: string };
  plan: "free" | "pro";
  /** The subscription status, or null when the user never subscribed. */
  status: string | null;
  /** Unix seconds, set while a trial runs. */
  trialEnd: number | null;
  trialDaysLeft: number | null;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  paymentFailed: boolean;
}

/** The user's plan and trial, from `GET /api/account/me`. */
export async function fetchAccountStatus(
  refreshToken: string,
  io: AccountIo = {},
): Promise<AccountStatus> {
  let res: Response;
  try {
    res = await doFetch(io)(`${base(io)}/api/account/me`, {
      headers: { authorization: `Bearer ${refreshToken}`, accept: "application/json" },
    });
  } catch {
    throw new AccountError("network", "Could not reach the Conveno account server.");
  }
  if (res.status === 401) {
    throw new AccountError("session_expired", "The login has expired or was revoked.");
  }
  if (!res.ok) throw new AccountError("server", `The account server answered ${res.status}.`);
  const body = AccountMeResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) {
    throw new AccountError("server", "The account server sent an unexpected account status.");
  }
  return body.data;
}

// --- Device login (RFC 8628) ----------------------------------------------------------------

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  /** Seconds between polls. */
  interval: number;
  /** Seconds until the code stops working. */
  expiresIn: number;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify(body),
});

/** Ask the server for a device code. RFC 8628 section 3.1. */
export async function requestDeviceCode(io: AccountIo = {}): Promise<DeviceCode> {
  const platform = io.device ? validDetails(io.device).platform : devicePlatform();
  const ask = async (): Promise<Response> => {
    try {
      return await doFetch(io)(
        `${base(io)}/api/auth/device/code`,
        json({
          client_id: DEVICE_CLIENT_ID,
          ...(platform ? { platform } : {}),
        }),
      );
    } catch {
      throw new AccountError("network", "Could not reach the Conveno account server.");
    }
  };
  let res = await ask();
  if (res.status === 429) {
    // Several logins behind one address can trip the limit. Wait as asked, once, then say so.
    const wait = retryAfterSeconds(res) ?? 5;
    if (wait <= 30) {
      await (io.sleep ?? realSleep)(wait * 1000);
      res = await ask();
    }
    if (res.status === 429) {
      throw new AccountError(
        "server",
        "Too many sign-in attempts from this network. Try again in a minute.",
      );
    }
  }
  if (!res.ok) throw new AccountError("server", `The account server answered ${res.status}.`);
  const parsed = DeviceCodeResponse.safeParse(await res.json().catch(() => null));
  if (!parsed.success) {
    throw new AccountError("server", "The account server sent an unexpected device code.");
  }
  const b = parsed.data;
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri: b.verification_uri,
    verificationUriComplete: b.verification_uri_complete ?? b.verification_uri,
    interval: b.interval !== undefined && b.interval > 0 ? b.interval : 5,
    expiresIn: b.expires_in !== undefined && b.expires_in > 0 ? b.expires_in : 900,
  };
}

export interface PollOptions extends AccountIo {
  signal?: AbortSignal;
}

/** The longest `Retry-After` we act on, in seconds. A server asking for more gets this much. */
const MAX_RETRY_AFTER_S = 120;

/** `Retry-After` in whole seconds (the delay form; a date is ignored), or undefined. */
function retryAfterSeconds(res: Response): number | undefined {
  const raw = res.headers.get("retry-after")?.trim();
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  return Math.min(Number(raw), MAX_RETRY_AFTER_S);
}

/**
 * Poll until the user approves the code. Returns the session token, which becomes the refresh
 * token. Follows RFC 8628 section 3.5: keep the interval, add 5 seconds on `slow_down`, stop on
 * `access_denied` or `expired_token`. An HTTP 429 counts as `slow_down` (logins sharing an
 * address can hit the limit), and waits at least as long as its `Retry-After` says.
 */
export async function pollDeviceCode(code: DeviceCode, o: PollOptions = {}): Promise<string> {
  const sleep = o.sleep ?? realSleep;
  let interval = code.interval;
  const deadline = clock(o) + code.expiresIn * 1000;
  let waitFor = interval;
  for (;;) {
    await sleep(waitFor * 1000);
    waitFor = interval;
    if (o.signal?.aborted) throw new AccountError("denied", "Login cancelled.");
    if (clock(o) > deadline)
      throw new AccountError("expired", "The code expired before it was approved.");
    let res: Response;
    try {
      res = await doFetch(o)(
        `${base(o)}/api/auth/device/token`,
        json({
          grant_type: DEVICE_GRANT_TYPE,
          device_code: code.deviceCode,
          client_id: DEVICE_CLIENT_ID,
        }),
      );
    } catch {
      // A dropped connection is not a refusal. Try again at the next interval.
      continue;
    }
    if (res.status === 429) {
      interval += 5;
      waitFor = Math.max(interval, retryAfterSeconds(res) ?? 0);
      continue;
    }
    const raw: unknown = await res.json().catch(() => null);
    const granted = DeviceTokenSuccess.safeParse(raw);
    if (res.ok && granted.success) return granted.data.access_token;
    const failed = DeviceTokenError.safeParse(raw);
    switch (failed.success ? failed.data.error : undefined) {
      case "authorization_pending":
        continue;
      case "slow_down":
        interval += 5;
        waitFor = interval;
        continue;
      case "temporarily_unavailable":
        // A reset of the account's computers is still finishing: keep polling.
        continue;
      case "access_denied":
        throw new AccountError("denied", "The login was denied in the browser.");
      case "expired_token":
        throw new AccountError("expired", "The code expired before it was approved.");
      default:
        throw new AccountError("server", `The account server answered ${res.status}.`);
    }
  }
}

/**
 * After approval: keep the session token as the refresh token and get a first access token. The
 * account server is saved with them, so later requests go back to it.
 */
export async function completeLogin(
  path: string,
  sessionToken: string,
  io: AccountIo = {},
): Promise<AccountTokens> {
  const previous = await readAccountTokens(path);
  const fresh = await requestAccessToken(sessionToken, io);
  const tokens: AccountTokens = { ...fresh, refreshToken: sessionToken, apiBase: base(io) };
  await writeAccountTokens(path, tokens);
  // Signing in again replaces the old login: end it on the server, so the computer is not listed
  // twice. Best effort: it expires on its own anyway.
  if (previous && previous.refreshToken !== sessionToken) {
    await signOutOnServer(previous, io).catch(() => false);
  }
  return tokens;
}

/** End one login on the server. True when the server heard it (or no longer knew it). */
async function signOutOnServer(tokens: AccountTokens, io: AccountIo): Promise<boolean> {
  const server = baseFor(tokens, io);
  const res = await doFetch(io)(`${server}/api/auth/sign-out`, {
    ...json({}),
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${tokens.refreshToken}`,
      // The server refuses a state-changing request with no Origin.
      origin: server,
    },
  });
  return res.ok || res.status === 401;
}

/**
 * Sign out on the server (the refresh token stops working) and delete the local file. The file
 * is deleted even when the server cannot be reached; `revoked` says whether the server heard it.
 */
export async function logoutAccount(
  path: string,
  io: AccountIo = {},
): Promise<{ hadLogin: boolean; revoked: boolean }> {
  const tokens = await readAccountTokens(path);
  let revoked = false;
  if (tokens) {
    try {
      revoked = await signOutOnServer(tokens, io);
    } catch {
      revoked = false;
    }
  }
  const removed = await clearAccountTokens(path);
  return { hadLogin: tokens !== null || removed, revoked };
}
