import { z } from "zod";

/**
 * The HTTP contract between the open client (`@conveno/core`, `conveno login`) and the account
 * server (`packages/account-web`). PROTOCOL.md section 8 describes it; the JSON files under
 * `fixtures/account-api/` pin it. The client replays every fixture through its own code, and the
 * account server's tests check that the real Worker answers the same way.
 *
 * Response schemas are lenient (unknown fields are ignored) so a newer server does not break an
 * older client. The server-side tests additionally refuse fields a schema does not list.
 */

/** The `client_id` of the device authorization grant. The server accepts only this one. */
export const ACCOUNT_DEVICE_CLIENT_ID = "conveno-cli";
/** The `grant_type` of a device token poll (RFC 8628 section 3.4). */
export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
/** The `iss` claim of an access token on the production server. */
export const ACCESS_TOKEN_ISSUER = "https://api.conveno.dev";
/** The `aud` claim of every access token. */
export const ACCESS_TOKEN_AUDIENCE = "conveno";

export const ACCOUNT_PLANS = ["free", "pro"] as const;
export const AccountPlan = z.enum(ACCOUNT_PLANS);
export type AccountPlan = z.infer<typeof AccountPlan>;

/** A relay device id: a ULID. */
const DeviceIdString = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);

// --- Access token claims (the JWT the relay verifies) --------------------------------------------

/** The claims of an access token. No email, no name: nothing else is ever present. */
export const AccessTokenClaims = z.object({
  /** The user id, an opaque string: the account id. */
  sub: z.string().min(1),
  plan: AccountPlan,
  /** The relay device id the login is bound to. Absent before `POST /api/device/bind`. */
  did: DeviceIdString.optional(),
  /** The account's relay epoch: how many times the owner reset the devices. */
  rep: z.number().int().nonnegative(),
  /** Seconds since the epoch. */
  iat: z.number().int(),
  /** `iat` plus 15 minutes. */
  exp: z.number().int(),
  iss: z.string().min(1),
  aud: z.literal(ACCESS_TOKEN_AUDIENCE),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;

// --- Errors ------------------------------------------------------------------------------------

/** The error body of the account server's own routes. */
export const ApiError = z.object({ error: z.string().min(1) });
export type ApiError = z.infer<typeof ApiError>;

/** The error body of the Better Auth routes (`/api/auth/token`, `/api/auth/sign-out`). */
export const BetterAuthError = z.object({
  message: z.string().min(1),
  code: z.string().optional(),
});
export type BetterAuthError = z.infer<typeof BetterAuthError>;

// --- GET /api/auth/token -----------------------------------------------------------------------

export const AuthTokenResponse = z.object({ token: z.string().min(1) });
export type AuthTokenResponse = z.infer<typeof AuthTokenResponse>;

// --- POST /api/device/bind ---------------------------------------------------------------------

export const DeviceBindRequest = z.object({ deviceId: z.string() });
export const DeviceBindResponse = z.object({ ok: z.literal(true), deviceId: DeviceIdString });
export type DeviceBindResponse = z.infer<typeof DeviceBindResponse>;

// --- GET /api/account/me -----------------------------------------------------------------------

export const AccountMeResponse = z.object({
  user: z.object({ id: z.string(), name: z.string() }),
  plan: AccountPlan,
  /** Stripe's subscription status, or null when the user never subscribed. */
  status: z.string().nullable(),
  /** Unix seconds, set while a trial runs. */
  trialEnd: z.number().nullable(),
  trialDaysLeft: z.number().nullable(),
  currentPeriodEnd: z.number().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  paymentFailed: z.boolean(),
});
export type AccountMeResponse = z.infer<typeof AccountMeResponse>;

// --- Device authorization grant (RFC 8628) -----------------------------------------------------

export const DeviceCodeRequest = z.object({ client_id: z.string() });
export const DeviceCodeResponse = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().min(1),
  verification_uri_complete: z.string().optional(),
  /** Seconds between polls. */
  interval: z.number().optional(),
  /** Seconds until the code stops working. */
  expires_in: z.number().optional(),
});
export type DeviceCodeResponse = z.infer<typeof DeviceCodeResponse>;

export const DeviceTokenRequest = z.object({
  grant_type: z.literal(DEVICE_GRANT_TYPE),
  device_code: z.string(),
  client_id: z.string(),
});
/** `access_token` is the session token, which the client keeps as its refresh token. */
export const DeviceTokenSuccess = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});
export type DeviceTokenSuccess = z.infer<typeof DeviceTokenSuccess>;

export const DEVICE_TOKEN_ERRORS = [
  "authorization_pending",
  "slow_down",
  "access_denied",
  "expired_token",
  "invalid_request",
  "invalid_grant",
  "invalid_client",
] as const;
export const DeviceTokenError = z.object({
  /** RFC 8628 section 3.5. A client treats a code it does not know as a server failure. */
  error: z.string().min(1),
  error_description: z.string().optional(),
});
export type DeviceTokenError = z.infer<typeof DeviceTokenError>;

// --- Fixtures ------------------------------------------------------------------------------------

/** Every response schema a fixture may name. */
export const accountApiSchemas = {
  AccessTokenClaims,
  AccountMeResponse,
  ApiError,
  AuthTokenResponse,
  BetterAuthError,
  DeviceBindResponse,
  DeviceCodeResponse,
  DeviceTokenError,
  DeviceTokenSuccess,
} as const;
export type AccountApiSchemaName = keyof typeof accountApiSchemas;
export const ACCOUNT_API_SCHEMA_NAMES = Object.keys(accountApiSchemas) as AccountApiSchemaName[];

/** What a fixture's request body must satisfy, by endpoint path. */
export const accountApiRequestSchemas = {
  "/api/device/bind": DeviceBindRequest,
  "/api/auth/device/code": DeviceCodeRequest,
  "/api/auth/device/token": DeviceTokenRequest,
} as const;

/**
 * One request and the answer the account server gives. `setup` names the server state the case
 * needs (the account server's tests build it); the client ignores it. `schema` is the
 * {@link accountApiSchemas} entry the response body satisfies. `exact` means the body is
 * deterministic, so a server must answer it verbatim. Headers may use `{{refreshToken}}`.
 */
export const AccountFixtureCase = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  setup: z.string().min(1),
  request: z.object({
    method: z.enum(["GET", "POST"]),
    path: z.string().startsWith("/"),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
  }),
  response: z.object({
    status: z.number().int(),
    schema: z.enum(ACCOUNT_API_SCHEMA_NAMES as [AccountApiSchemaName, ...AccountApiSchemaName[]]),
    exact: z.boolean().optional(),
    body: z.unknown(),
  }),
});
export type AccountFixtureCase = z.infer<typeof AccountFixtureCase>;

/** A fixture file: every case of one endpoint. */
export const AccountFixtureFile = z.object({
  endpoint: z.string().min(1),
  cases: z.array(AccountFixtureCase).min(1),
});
export type AccountFixtureFile = z.infer<typeof AccountFixtureFile>;

/** The fixture files, by name. `@conveno/protocol/fixtures/account-api/<name>.json`. */
export const ACCOUNT_FIXTURE_FILES = [
  "auth-token",
  "device-bind",
  "account-me",
  "device-code",
  "device-token",
] as const;
