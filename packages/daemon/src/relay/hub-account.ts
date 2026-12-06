import {
  bindAccountDevice,
  currentAccessToken,
  jwtClaim,
  readAccountTokens,
  refreshAccountTokens,
  signedInAccountApi,
} from "@conveno/core";
import type { DeviceId } from "@conveno/protocol";

export const NOT_PRO = "The relay is part of Conveno Pro. This account is on the free plan.";

/**
 * The default `RelayHubOptions.accessToken`, on the login in `accountFile`. With `refresh` false,
 * the stored token as is, without any network call; with `refresh` true, one renewed if it is about
 * to expire and bound to `deviceId`, which binds the login to this device on first use.
 */
export function accountAccessToken(
  accountFile: string,
): (refresh: boolean, deviceId: DeviceId) => Promise<string | null> {
  return async (refresh, deviceId) => {
    if (!refresh) return (await readAccountTokens(accountFile))?.accessToken ?? null;
    // The server that issued the login, so its refresh token never goes anywhere else.
    const io = { apiBase: signedInAccountApi(accountFile) };
    const token = await currentAccessToken(accountFile, io);
    if (token === null || jwtClaim(token, "did") === deviceId) return token;
    // First use of this login for the relay: bind it to this device for good.
    return bindAccountDevice(accountFile, deviceId, io);
  };
}

/**
 * The default `RelayHubOptions.renewToken`: trade the refresh token for a new access token and
 * save it. Never binds the login to a device.
 */
export function accountRenewToken(accountFile: string): () => Promise<string | null> {
  return async () => {
    if (!(await readAccountTokens(accountFile))) return null;
    const io = { apiBase: signedInAccountApi(accountFile) };
    return (await refreshAccountTokens(accountFile, io)).accessToken;
  };
}
