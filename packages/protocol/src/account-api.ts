import { z } from "zod";

/**
 * The HTTP contract between the open client (`@conveno/core`, `conveno login`) and the account
 * service (api.conveno.dev). PROTOCOL.md section 8 describes it; the JSON files under
 * `fixtures/account-api/` pin it. The client replays every fixture through its own code, and the
 * account service is tested against the same fixtures.
 *
 * Response schemas are lenient (unknown fields are ignored) so a newer server does not break an
 * older client. The account service is also tested to send no field a schema omits.
 */

/** The `client_id` of the device authorization grant. The server accepts only this one. */
export const ACCOUNT_DEVICE_CLIENT_ID = "conveno-cli";
/** The `grant_type` of a device token poll (RFC 8628 section 3.4). */
export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
/** The `iss` claim of an access token. */
export const ACCESS_TOKEN_ISSUER = "https://api.conveno.dev";
/** The `aud` claim of every access token. */
export const ACCESS_TOKEN_AUDIENCE = "conveno";

export const ACCOUNT_PLANS = ["free", "pro"] as const;
export const AccountPlan = z.enum(ACCOUNT_PLANS);
export type AccountPlan = z.infer<typeof AccountPlan>;

/** A relay device id: a ULID. */
const DeviceIdString = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);

/** The systems a computer reports itself as. */
export const DEVICE_PLATFORMS = ["macos", "linux", "windows"] as const;
export const DevicePlatform = z.enum(DEVICE_PLATFORMS);
export type DevicePlatform = z.infer<typeof DevicePlatform>;

/**
 * A computer's name as it reports it: the name in the signed device list once it is in one (it
 * cannot change there), else its local name. 1 to 64 characters, like a name in the device list,
 * and no control characters.
 */
export const DeviceName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}]+$/u);

// --- Access token claims (the JWT the relay verifies) --------------------------------------------

/** The claims of an access token. No email, no name: nothing else is ever present. */
export const AccessTokenClaims = z.object({
  /** The user id, an opaque string: the account id. */
  sub: z.string().min(1),
  plan: AccountPlan,
  /**
   * How many computers the account may link. Present for the free plan (2); a Pro token has none,
   * and the relay then allows as many as it holds.
   */
  mdv: z.number().int().min(1).max(64).optional(),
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

/** The error body of the auth routes (`/api/auth/token`, `/api/auth/sign-out`). */
export const AccountErrorBody = z.object({
  message: z.string().min(1),
  code: z.string().optional(),
});
export type AccountErrorBody = z.infer<typeof AccountErrorBody>;

// --- GET /api/auth/token -----------------------------------------------------------------------

/**
 * Optional query parameters of `GET /api/auth/token`: the computer reporting itself (name and
 * platform), once its login is bound to a device. The account service records them with the time
 * as "last seen" and ignores values that are not valid; the token is issued either way.
 */
export const AuthTokenQuery = z.object({
  name: DeviceName.optional(),
  platform: DevicePlatform.optional(),
});

export const AuthTokenResponse = z.object({ token: z.string().min(1) });
export type AuthTokenResponse = z.infer<typeof AuthTokenResponse>;

// --- POST /api/device/bind ---------------------------------------------------------------------

/**
 * `name` and `platform` are optional (older clients send neither). The account service lists the
 * computer under them. A name that is not a {@link DeviceName} or a platform that is not a
 * {@link DevicePlatform} is refused with 400, so the wire shape here is any string.
 */
export const DeviceBindRequest = z.object({
  deviceId: z.string(),
  name: z.string().optional(),
  platform: z.string().optional(),
});
export const DeviceBindResponse = z.object({ ok: z.literal(true), deviceId: DeviceIdString });
export type DeviceBindResponse = z.infer<typeof DeviceBindResponse>;

// --- GET /api/account/me -----------------------------------------------------------------------

export const AccountMeResponse = z.object({
  user: z.object({ id: z.string(), name: z.string() }),
  plan: AccountPlan,
  /** The subscription status, or null when the user never subscribed. */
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

/**
 * `platform` is optional: the approval page shows it ("Conveno on Windows"). One that is not a
 * {@link DevicePlatform} is ignored.
 */
export const DeviceCodeRequest = z.object({
  client_id: z.string(),
  platform: z.string().optional(),
});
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

// --- Linking a computer: the new computer's request and web approval -----------------------------

const Base64Field = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const ChainHash = z.string().regex(/^(?:[0-9a-f]{64})?$/);
const Key32Base64 = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);

/** A computer's record as the device list holds it (`@conveno/crypto` `DevicePublic`). */
export const LinkDevice = z.object({
  deviceId: DeviceIdString,
  name: DeviceName,
  signingKey: Key32Base64,
  kxKey: Key32Base64,
});

/**
 * What the passkey signed for a web add, base64: the three fields of a WebAuthn assertion. The
 * limits bound the size only; `@conveno/crypto` checks the contents.
 */
export const WebAssertion = z.object({
  authenticatorData: Base64Field(1400),
  clientDataJSON: Base64Field(4096),
  signature: Base64Field(400),
});
export type WebAssertion = z.infer<typeof WebAssertion>;

/** `alg` of an approval passkey: COSE ES256 (P-256) or EdDSA (Ed25519). */
export const ApproverAlg = z.union([z.literal(-7), z.literal(-8)]);

/**
 * `POST /api/device/link-request`: the new computer says it waits. The four web fields go
 * together, and only when the computer can be approved on the web: the entry it would sign
 * (`seq` and `prev` of the relay's list, `ts`, its own record). The server answers 400 when only
 * some are present; this wire shape accepts any subset.
 */
export const DeviceLinkRequestBody = z.object({
  seq: z.number().int().min(0).optional(),
  prev: ChainHash.optional(),
  ts: z.number().int().min(0).optional(),
  device: LinkDevice.optional(),
});
export const DeviceLinkRequestResponse = z.object({
  /** The account has an approval passkey, so the dashboard can offer Approve on the web. */
  web: z.boolean(),
});
export type DeviceLinkRequestResponse = z.infer<typeof DeviceLinkRequestResponse>;

export const LINK_REQUEST_POLL_STATES = ["waiting", "declined", "approved", "none"] as const;
export const DeviceLinkStatusResponse = z.object({
  state: z.enum(LINK_REQUEST_POLL_STATES),
  /** With `approved`: the signed assertion and the approver that made it. */
  approval: WebAssertion.extend({ approverId: DeviceIdString }).optional(),
});
export type DeviceLinkStatusResponse = z.infer<typeof DeviceLinkStatusResponse>;

/** `DELETE /api/device/link-request` answers 204 with no body. */
export const NoContent = z.null();

/** `POST /api/approver/setup`: a member asks for a setup ticket. No body. */
export const ApproverSetupRequest = z.object({});
export const ApproverSetupResponse = z.object({
  /** Lasts 10 minutes. */
  ticket: z.string().min(1).max(200),
  /** The setup page, ticket in the fragment. */
  url: z.string().min(1),
});
export type ApproverSetupResponse = z.infer<typeof ApproverSetupResponse>;

/** `GET /api/approver/setup` carries the ticket in this header, never in the URL. */
export const APPROVER_SETUP_TICKET_HEADER = "x-setup-ticket";
export const ApproverSetupTicket = z.string().min(1).max(200);

/** What the setup page sends back (and the member reads), base64; `publicKey` is the raw key. */
export const ApproverCredential = z.object({
  credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1023}$/),
  publicKey: Base64Field(200),
  alg: ApproverAlg,
  clientDataJSON: Base64Field(4096),
  authenticatorData: Base64Field(1400),
});
export type ApproverCredential = z.infer<typeof ApproverCredential>;

export const APPROVER_SETUP_STATES = ["waiting", "ready", "expired"] as const;
export const ApproverSetupStatusResponse = z.object({
  state: z.enum(APPROVER_SETUP_STATES),
  credential: ApproverCredential.optional(),
});
export type ApproverSetupStatusResponse = z.infer<typeof ApproverSetupStatusResponse>;

/*
 * Calls of the approve page (approve.conveno.dev). They use a same-site cookie session and a CSRF
 * token, not the refresh token, so no fixture replays them.
 */

/** `GET /api/approve/request?device=`: what the page shows and signs. */
export const ApproveRequestQuery = z.object({ device: DeviceIdString });
export const ApproveRequestResponse = z.object({
  device: LinkDevice,
  platform: DevicePlatform.optional(),
  seq: z.number().int().min(0),
  prev: ChainHash,
  ts: z.number().int().min(0),
  /** Unix ms when the computer started asking. */
  requestedAt: z.number().int().min(0),
  /** A coarse place from the request's network, such as "Lisbon, Portugal". */
  place: z.string().max(120).optional(),
  /** The account's approval passkeys, for `allowCredentials`. */
  approvers: z.array(z.object({ approverId: DeviceIdString, credentialId: z.string() })).max(4),
});
export type ApproveRequestResponse = z.infer<typeof ApproveRequestResponse>;

/** `POST /api/approve/assertion` */
export const ApproveAssertionBody = WebAssertion.extend({
  device: DeviceIdString,
  approverId: DeviceIdString,
});
/** `POST /api/approve/decline` */
export const ApproveDeclineBody = z.object({ device: DeviceIdString });
/** `POST /api/approve/setup/finish` */
export const ApproveSetupFinishBody = ApproverCredential.extend({
  ticket: z.string().min(1).max(200),
});
/** Answer of the three POST calls above. */
export const ApproveOkResponse = z.object({ ok: z.literal(true) });

// --- Fixtures ------------------------------------------------------------------------------------

/** Every response schema a fixture may name. */
export const accountApiSchemas = {
  AccessTokenClaims,
  AccountMeResponse,
  ApiError,
  AuthTokenResponse,
  AccountErrorBody,
  DeviceBindResponse,
  DeviceCodeResponse,
  DeviceTokenError,
  DeviceTokenSuccess,
  DeviceLinkRequestResponse,
  DeviceLinkStatusResponse,
  NoContent,
  ApproverSetupResponse,
  ApproverSetupStatusResponse,
} as const;
export type AccountApiSchemaName = keyof typeof accountApiSchemas;
export const ACCOUNT_API_SCHEMA_NAMES = Object.keys(accountApiSchemas) as AccountApiSchemaName[];

/** What a fixture's request body must satisfy, by endpoint path. */
export const accountApiRequestSchemas = {
  "/api/device/bind": DeviceBindRequest,
  "/api/auth/device/code": DeviceCodeRequest,
  "/api/auth/device/token": DeviceTokenRequest,
  "/api/device/link-request": DeviceLinkRequestBody,
  "/api/approver/setup": ApproverSetupRequest,
} as const;

/** What a fixture's query parameters must satisfy, by endpoint path. */
export const accountApiQuerySchemas = {
  "/api/auth/token": AuthTokenQuery,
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
    method: z.enum(["GET", "POST", "DELETE"]),
    path: z.string().startsWith("/"),
    /** Query parameters, sent URL-encoded after `path`. */
    query: z.record(z.string(), z.string()).optional(),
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

/** A fixture file: every case of one path. `endpoint` is `<METHOD[, METHOD]> <path>`. */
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
  "device-link-request",
  "approver-setup",
] as const;
