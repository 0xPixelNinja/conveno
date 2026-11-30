import { passkey } from "@better-auth/passkey";
import type { BetterAuthOptions } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";

/** The only OAuth client id the device flow accepts: the `conveno` command. */
export const CLI_CLIENT_ID = "conveno-cli";
/** `aud` claim of every access token. The relay checks it. */
export const TOKEN_AUDIENCE = "conveno";
/** Access tokens live this long. The CLI refreshes them. */
export const TOKEN_TTL = "15m";

export interface AuthSettings {
  /** Anything Better Auth's built-in Kysely adapter takes: a D1 binding, or a SQLite handle. */
  database: NonNullable<BetterAuthOptions["database"]>;
  baseURL: string;
  secret: string;
  githubClientId: string;
  githubClientSecret: string;
  rpID: string;
  /** Extra JWT claims for a user's session. The Worker puts the plan and the device id here. */
  jwtClaims(userId: string, sessionId: string): Promise<Record<string, unknown>>;
  /** Runs before a user is deleted: cancel billing, remove our own rows. */
  beforeDeleteUser(userId: string): Promise<void>;
  /** Runs when a session is created (sign-in) or used again. Records the last sign-in. */
  onSessionActive?(userId: string): Promise<void>;
  /** A session was created by a passkey sign-in, with the credential named. */
  onPasskeySignIn?(sessionId: string, credentialId: string): Promise<void>;
}

/** `databaseHooks.account.*.before`: blank every OAuth credential, keep the rest of the row. */
export async function dropTokens(account: Record<string, unknown>) {
  return {
    data: {
      ...account,
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    },
  };
}

/**
 * Better Auth configuration, in one place so the Worker and the schema generator
 * (`pnpm schema:generate`) read the same plugin list.
 * Docs: https://www.better-auth.com/docs/guides/cloudflare
 */
export function authOptions(s: AuthSettings) {
  const origin = new URL(s.baseURL).origin;
  return {
    appName: "Conveno",
    baseURL: s.baseURL,
    secret: s.secret,
    database: s.database,
    trustedOrigins: [origin, "https://conveno.dev", "https://www.conveno.dev"],
    socialProviders: {
      github: { clientId: s.githubClientId, clientSecret: s.githubClientSecret },
    },
    session: {
      // A CLI keeps its session token as the refresh token. The session slides: a day of use
      // pushes the expiry out again, so an active CLI stays signed in and an idle one expires.
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    user: {
      deleteUser: {
        enabled: true,
        beforeDelete: async (user: { id: string }) => s.beforeDeleteUser(user.id),
      },
    },
    databaseHooks: {
      // The GitHub token is never used after sign-in, so it is never stored.
      account: { create: { before: dropTokens }, update: { before: dropTokens } },
      // Better Auth removes sessions a week after they expire, so the last sign-in is kept in
      // our own table (account_activity) for the 24-month inactive-account rule. A session that
      // slides forward (the CLI refreshing its token) counts as use.
      session: {
        create: {
          after: async (session: { userId: string }) => s.onSessionActive?.(session.userId),
        },
        update: {
          after: async (session: Partial<{ userId: string }>) => {
            if (session.userId) await s.onSessionActive?.(session.userId);
          },
        },
      },
    },
    hooks: {
      // Remember which passkey a session signed in with: the account page marks it as the
      // owner's own when they delete the others after a reset.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/passkey/verify-authentication") return;
        const sessionId = ctx.context.newSession?.session.id;
        const credentialId = (ctx.body as { response?: { id?: unknown } } | undefined)?.response
          ?.id;
        if (sessionId && typeof credentialId === "string") {
          await s.onPasskeySignIn?.(sessionId, credentialId);
        }
      }),
    },
    rateLimit: { enabled: true, storage: "database" as const },
    advanced: {
      cookiePrefix: "conveno",
      // The session cookie is shared by the account page and any other *.conveno.dev site.
      crossSubDomainCookies: { enabled: true, domain: `.${s.rpID}` },
      // Workers do not set X-Forwarded-For. https://www.better-auth.com/docs/guides/cloudflare
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    plugins: [
      // Lets the CLI call the API with its session token in `Authorization: Bearer`.
      // https://www.better-auth.com/docs/plugins/bearer
      bearer(),
      // Signs the short-lived access tokens and serves /api/auth/jwks.
      // https://www.better-auth.com/docs/plugins/jwt
      jwt({
        jwks: { rotationInterval: 60 * 60 * 24 * 90, gracePeriod: 60 * 60 * 24 * 7 },
        jwt: {
          issuer: new URL(s.baseURL).origin,
          audience: TOKEN_AUDIENCE,
          expirationTime: TOKEN_TTL,
          // Only `sub`, `plan`, `did` (once the session is bound to a device) and the registered
          // claims. No email, no name.
          definePayload: async ({ user, session }) => s.jwtClaims(user.id, session.id),
        },
      }),
      // https://www.better-auth.com/docs/plugins/passkey
      passkey({
        rpID: s.rpID,
        rpName: "Conveno",
        origin: origin,
      }),
      // RFC 8628, for `conveno login`. https://www.better-auth.com/docs/plugins/device-authorization
      deviceAuthorization({
        verificationUri: "/device",
        expiresIn: "15m",
        interval: "5s",
        validateClient: (clientId) => clientId === CLI_CLIENT_ID,
      }),
    ],
  } satisfies BetterAuthOptions;
}
