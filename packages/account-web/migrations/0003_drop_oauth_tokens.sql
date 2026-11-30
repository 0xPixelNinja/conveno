-- The GitHub OAuth tokens are never used after sign-in, so they are no longer stored
-- (databaseHooks in src/auth-options.ts). This clears the ones saved before that change.
update "account"
set "accessToken" = null,
    "refreshToken" = null,
    "idToken" = null,
    "accessTokenExpiresAt" = null,
    "refreshTokenExpiresAt" = null;
