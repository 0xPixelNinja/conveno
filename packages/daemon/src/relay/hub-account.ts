import {
  bindAccountDevice,
  currentAccessToken,
  type DeviceDetails,
  jwtClaim,
  readAccountTokens,
  refreshAccountTokens,
  signedInAccountApi,
} from "@conveno/core";
import type { DeviceId } from "@conveno/protocol";

/** What the owner sees when the account's plan links no more computers. */
export const limitText = (max: number | undefined): string =>
  max === undefined || max === 2
    ? "Free links 2 computers. Pro links as many as you like."
    : `This account links ${max} computers. Pro links as many as you like.`;

/**
 * The default `RelayHubOptions.accessToken`, on the login in `accountFile`. With `refresh` false,
 * the stored token as is, without any network call; with `refresh` true, one renewed if it is about
 * to expire and bound to `deviceId`, which binds the login to this device on first use.
 * `details` is read at each call, because the name changes once the device joins a device list;
 * it goes to the account server with the bind and the renewal.
 */
export function accountAccessToken(
  accountFile: string,
  details: () => DeviceDetails = () => ({}),
): (refresh: boolean, deviceId: DeviceId, minValidMs?: number) => Promise<string | null> {
  return async (refresh, deviceId, minValidMs) => {
    if (!refresh) return (await readAccountTokens(accountFile))?.accessToken ?? null;
    // The server that issued the login, so its refresh token never goes anywhere else.
    const io = {
      apiBase: signedInAccountApi(accountFile),
      device: details(),
      ...(minValidMs !== undefined ? { minValidMs } : {}),
    };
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
export function accountRenewToken(
  accountFile: string,
  details: () => DeviceDetails = () => ({}),
): () => Promise<string | null> {
  return async () => {
    if (!(await readAccountTokens(accountFile))) return null;
    // The renewal also reports the computer, so the web app keeps it listed and "last seen" fresh.
    const io = { apiBase: signedInAccountApi(accountFile), device: details() };
    return (await refreshAccountTokens(accountFile, io)).accessToken;
  };
}
