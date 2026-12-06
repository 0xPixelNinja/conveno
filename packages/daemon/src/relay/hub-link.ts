import { AccountError, jwtClaim } from "@conveno/core";
import {
  type DeviceId,
  RELAY_CLIENT_NAME,
  type RelayFrame,
  type RelayState as RelayStateName,
} from "@conveno/protocol";
import type { ConnectionEvents } from "./connection.js";
import type { RelayHub } from "./hub.js";
import { NOT_PRO } from "./hub-account.js";
import { failPendingList, greet, isRevoked, onRelayList, paired } from "./hub-chain.js";
import { expireHeld, onEnvelope } from "./hub-envelopes.js";
import { failPairing, onPair, PAIR_TEXT, pairingActive, pairingTick } from "./hub-pairing.js";
import { expireRemote, publishAll } from "./hub-sessions.js";
import { saveNewIdentity } from "./state.js";

const MAX_BACKOFF_MS = 60_000;

/**
 * Relay error codes after which retrying soon cannot help. `token_expired` is not one: the next
 * attempt renews the token.
 */
const AUTH_CODES = new Set([
  "unauthorized",
  "plan_required",
  "device_key_mismatch",
  "device_mismatch",
  "device_revoked",
]);

/** What the owner sees when the relay refuses this version of Conveno. */
export function upgradeText(clientVersion: string | undefined, minVersion?: string): string {
  const pkg = clientVersion?.includes("-") ? "@conveno/cli@next" : "@conveno/cli@latest";
  const need = minVersion ? `The relay needs Conveno ${minVersion} or newer. ` : "";
  return `${need}Update Conveno to keep using your other computers: npm i -g ${pkg}`;
}

export function start(hub: RelayHub): void {
  evaluate(hub);
  const t = setInterval(() => {
    evaluate(hub);
    if (hub.linkReady) publishAll(hub);
    expireRemote(hub);
    expireHeld(hub);
  }, hub.publishMs);
  t.unref();
  hub.timers.push(t);
  const prune = setInterval(() => hub.state.pruneSeen(hub.ms()), 3_600_000);
  prune.unref();
  hub.timers.push(prune);
}

export function stop(hub: RelayHub): void {
  hub.stopped = true;
  for (const t of hub.timers) clearInterval(t);
  if (hub.retryTimer) clearTimeout(hub.retryTimer);
  if (hub.publishTimer) clearTimeout(hub.publishTimer);
  disconnect(hub);
  hub.state.close();
}

/**
 * Decide whether to be connected, and connect or disconnect. Called often; runs one check at a
 * time and once more if asked meanwhile. The returned promise settles when the check is done.
 */
export function evaluate(hub: RelayHub): Promise<void> {
  if (hub.evaluating) {
    hub.evaluateAgain = true;
    return hub.evaluating;
  }
  hub.evaluating = (async () => {
    do {
      hub.evaluateAgain = false;
      try {
        await evaluateOnce(hub);
      } catch (e) {
        hub.o.host.log.error("relay: state check failed", e);
      }
    } while (hub.evaluateAgain && !hub.stopped);
  })().finally(() => {
    hub.evaluating = undefined;
  });
  return hub.evaluating;
}

/**
 * How long to wait between renewals while unpaired: short while the stored token is not Pro or
 * has run out (a plan bought after login shows only in a new token), long while it is Pro.
 */
function renewEvery(hub: RelayHub, token: string): number {
  const exp = jwtClaim(token, "exp");
  const expired = typeof exp === "number" && exp * 1000 <= hub.ms();
  return jwtClaim(token, "plan") !== "pro" || expired ? hub.renewMs : hub.renewProMs;
}

export async function evaluateOnce(hub: RelayHub): Promise<void> {
  if (hub.stopped) return;
  if (isRevoked(hub)) {
    return idle(hub, "revoked", REVOKED_TEXT);
  }
  if (hub.upgradeRequired) return idle(hub, "upgrade_required", hub.upgradeRequired);
  const want = paired(hub) || pairingActive(hub);
  const self = hub.identity.deviceId;
  if (!want) {
    let stored = await hub.accessToken(false, self);
    if (stored && hub.ms() - hub.lastRenewAt >= renewEvery(hub, stored)) {
      // A plan bought after login only shows in a new token. Renew it, but never bind the login.
      hub.lastRenewAt = hub.ms();
      try {
        stored = (await hub.renewToken()) ?? stored;
      } catch (e) {
        if (e instanceof AccountError && e.code === "session_expired") {
          return idle(hub, "logged_out", `${e.message} Run "conveno login" again.`);
        }
        // The account server is unreachable: keep what the stored token says.
      }
    }
    if (!stored) return idle(hub, "logged_out", 'Not logged in. Run "conveno login".');
    if (boundElsewhere(stored, self)) return idle(hub, "logged_out", SIGN_IN_AGAIN);
    if (jwtClaim(stored, "plan") !== "pro") return idle(hub, "not_pro", NOT_PRO);
    return idle(hub, "unpaired", 'Pair this device first: "conveno devices pair".');
  }
  let token: string | null;
  try {
    token = await hub.accessToken(true, self);
  } catch (e) {
    if (e instanceof AccountError && e.code === "device_revoked") {
      // The account server knows the list revoked this device: the relay would refuse it too.
      hub.relayRevoked = true;
      if (pairingActive(hub)) failPairing(hub, PAIR_TEXT.removed, false);
      return idle(hub, "revoked", REVOKED_TEXT);
    }
    if (e instanceof AccountError && e.code === "session_expired") {
      return idle(hub, "logged_out", `${e.message} Run "conveno login" again.`);
    }
    // The account server is unreachable: keep a working connection, else report and retry.
    if (!hub.link) {
      hub.connState = "disconnected";
      hub.detail = "Could not renew the access token. Retrying.";
    }
    return;
  }
  if (hub.stopped) return;
  if (!token) return idle(hub, "logged_out", 'Not logged in. Run "conveno login".');
  if (jwtClaim(token, "plan") !== "pro") return idle(hub, "not_pro", NOT_PRO);
  if (hub.link || hub.retryTimer) return;
  saveIdentity(hub);
  hub.connState = "connecting";
  hub.detail = undefined;
  const events: ConnectionEvents = {
    ready: (online) => onReady(hub, online),
    frame: (f) => onFrame(hub, f),
    down: (detail, code, min) => onDown(hub, detail, code, min),
  };
  hub.link = hub.connectImpl({
    url: hub.url,
    identity: hub.identity,
    token,
    events,
    ...(hub.o.clientVersion
      ? { client: { name: RELAY_CLIENT_NAME, version: hub.o.clientVersion } }
      : {}),
    log: (line) => hub.o.host.log.note(line),
  });
  hub.link.start();
}

export const REVOKED_TEXT = "This device was removed from the device list.";
const SIGN_IN_AGAIN =
  'This device started over with a new identity, so its login must be renewed. Run "conveno login" again.';

/**
 * The login is bound to another device id (its `did` claim): this device started over with a new
 * identity. The account server never binds a login twice, so only a new login helps.
 */
function boundElsewhere(token: string, self: DeviceId): boolean {
  const did = jwtClaim(token, "did");
  return typeof did === "string" && did !== self;
}

export function saveIdentity(hub: RelayHub): void {
  if (hub.identitySaved) return;
  saveNewIdentity(hub.identityPath, hub.identity);
  hub.identitySaved = true;
}

export function idle(hub: RelayHub, state: RelayStateName, detail: string): void {
  hub.connState = state;
  hub.detail = detail;
  disconnect(hub);
}

export function disconnect(hub: RelayHub): void {
  hub.link?.stop();
  hub.link = undefined;
  hub.linkReady = false;
  hub.listReceived = false;
  hub.online.clear();
  hub.remote.clear();
  failPendingList(hub, "The relay connection closed.");
}

export function onReady(hub: RelayHub, online: DeviceId[]): void {
  hub.linkReady = true;
  hub.listReceived = false;
  hub.failures = 0;
  hub.connState = "connected";
  hub.detail = undefined;
  hub.online.clear();
  for (const d of online) hub.online.add(d);
  // Sessions go out once the relay's list has arrived and checked out (`onRelayList`).
  pairingTick(hub);
}

export function onDown(hub: RelayHub, detail: string, frameCode?: string, frameMin?: string): void {
  const code = frameCode ?? hub.lastErrorCode;
  const min = frameMin ?? hub.lastErrorMin;
  hub.lastErrorCode = undefined;
  hub.lastErrorMin = undefined;
  hub.link = undefined;
  hub.linkReady = false;
  hub.listReceived = false;
  hub.online.clear();
  hub.remote.clear();
  failPendingList(hub, "The relay connection closed.");
  if (hub.stopped) return;
  if (code === "device_revoked") {
    // The relay's list revokes this device; it will not let it connect again.
    hub.relayRevoked = true;
    // A pairing cannot go on: say why instead of waiting until it times out.
    if (pairingActive(hub)) failPairing(hub, PAIR_TEXT.removed, false);
    idle(hub, "revoked", "The relay says the device list revokes this device.");
    return;
  }
  if (code === "upgrade_required") {
    // Retrying cannot help until Conveno is updated (which restarts the daemon).
    hub.upgradeRequired = upgradeText(hub.o.clientVersion, min);
    hub.o.host.log.note(`relay: refused this version of Conveno (${detail})`);
    idle(hub, "upgrade_required", hub.upgradeRequired);
    return;
  }
  hub.connState = "disconnected";
  hub.detail = detail;
  hub.failures++;
  const backoff =
    code !== undefined && AUTH_CODES.has(code)
      ? MAX_BACKOFF_MS
      : Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.min(hub.failures - 1, 6));
  const delay = Math.round(backoff * (0.5 + Math.random() / 2));
  hub.retryTimer = setTimeout(() => {
    hub.retryTimer = undefined;
    evaluate(hub);
  }, delay);
  hub.retryTimer.unref();
}

export function onFrame(hub: RelayHub, f: RelayFrame): void {
  switch (f.t) {
    case "list":
      onRelayList(
        hub,
        f.chain,
        f.head !== undefined && f.length !== undefined
          ? { head: f.head, length: f.length }
          : undefined,
      );
      return;
    case "envelope":
      onEnvelope(hub, f);
      return;
    case "presence":
      if (f.online) {
        hub.online.add(f.deviceId);
        if (hub.listReceived) greet(hub, f.deviceId);
      } else {
        hub.online.delete(f.deviceId);
        hub.remote.delete(f.deviceId);
      }
      return;
    case "pair":
      onPair(hub, f.fromDevice, f.toDevice, f.data);
      return;
    case "error":
      hub.detail = `The relay reported: ${f.message}`;
      hub.lastErrorCode = f.code;
      hub.lastErrorMin = f.minVersion;
      if (f.code === "list_rejected") failPendingList(hub, f.message);
      return;
    default:
      return;
  }
}
