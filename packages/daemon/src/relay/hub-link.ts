import { AccountError, jwtClaim } from "@conveno/core";
import {
  type DeviceId,
  RELAY_CLIENT_NAME,
  type RelayFrame,
  type RelayState as RelayStateName,
} from "@conveno/protocol";
import type { ConnectionEvents } from "./connection.js";
import type { RelayHub, RelayLink } from "./hub.js";
import { limitText } from "./hub-account.js";
import { failPendingList, greet, isRevoked, onRelayList } from "./hub-chain.js";
import { announceSignedOut, expireHeld, onEnvelope, setSignedOut } from "./hub-envelopes.js";
import { failLink, LINK_TEXT, linkingActive, onPair, runTick } from "./hub-pairing.js";
import { DAILY_LIMIT_TEXT, expireRemote, publishAll } from "./hub-sessions.js";
import { onJoinRejected, releaseHolds } from "./hub-web.js";
import { saveNewIdentity } from "./state.js";

const MAX_BACKOFF_MS = 15_000;

/**
 * How long before the access token runs out the connection is handed over to one with a fresh
 * token. The relay closes a socket when its token expires.
 */
const ROTATE_AHEAD_MS = 120_000;

/**
 * Relay refusals that retrying soon cannot fix, so they wait the longest. `unauthorized` and
 * `token_expired` are not among them: the next attempt renews the token.
 */
const AUTH_CODES = new Set(["device_key_mismatch", "device_mismatch", "device_revoked"]);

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
    expireRemote(hub);
    expireHeld(hub);
    releaseHolds(hub);
  }, hub.publishMs);
  t.unref();
  hub.timers.push(t);
  // Slow keep-alive so peers keep this computer's sessions. Changes and new peers publish sooner.
  const alive = setInterval(() => {
    if (hub.linkReady) publishAll(hub);
  }, hub.keepAliveMs);
  alive.unref();
  hub.timers.push(alive);
  const prune = setInterval(() => hub.state.pruneSeen(hub.ms()), 3_600_000);
  prune.unref();
  hub.timers.push(prune);
}

export function stop(hub: RelayHub): void {
  hub.stopped = true;
  for (const t of hub.timers) clearInterval(t);
  if (hub.tick) clearInterval(hub.tick);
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

/** The sign-in or the plan may have changed: renew and connect now, not at the next timer. */
export async function recheck(hub: RelayHub): Promise<Record<string, never>> {
  hub.loginRefused = true;
  hub.lastRenewAt = 0;
  if (!hub.link && hub.retryTimer) {
    clearTimeout(hub.retryTimer);
    hub.retryTimer = undefined;
  }
  await evaluate(hub);
  return {};
}

export async function evaluateOnce(hub: RelayHub): Promise<void> {
  if (hub.stopped) return;
  if (isRevoked(hub)) {
    return idle(hub, "revoked", REVOKED_TEXT);
  }
  if (hub.upgradeRequired) return idle(hub, "upgrade_required", hub.upgradeRequired);
  const self = hub.identity.deviceId;
  // The relay refused the login, or said the plan links no more computers. A plan bought since shows only in a new
  // token, so look for one now and then; the retry below connects with it.
  const limited = hub.deviceLimit && !hub.retryTimer && hub.ms() - hub.lastRenewAt >= hub.renewMs;
  if (hub.loginRefused || limited) {
    hub.loginRefused = false;
    hub.lastRenewAt = hub.ms();
    try {
      await hub.renewToken();
    } catch (e) {
      if (e instanceof AccountError && e.code === "session_expired") {
        return idle(hub, "logged_out", `${e.message} Run "conveno login" again.`);
      }
      // The account server is unreachable: connect with what is stored.
    }
  }
  let token: string | null;
  try {
    // While connected, renew early enough to switch to the new token before the old one expires.
    token = hub.link
      ? await hub.accessToken(true, self, ROTATE_AHEAD_MS)
      : await hub.accessToken(true, self);
  } catch (e) {
    if (e instanceof AccountError && e.code === "device_revoked") {
      // The account server knows the list revoked this device: the relay would refuse it too.
      hub.relayRevoked = true;
      failLink(hub, LINK_TEXT.removed);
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
  if (hub.retryTimer) return;
  if (hub.link) {
    rotate(hub, token);
    return;
  }
  saveIdentity(hub);
  hub.connState = "connecting";
  hub.detail = undefined;
  const link: RelayLink = open(hub, token, {
    ready: (online) => {
      if (hub.link === link) onReady(hub, online);
    },
    frame: (f) => {
      if (hub.link === link) onFrame(hub, f);
    },
    down: (detail, code, min, max) => {
      if (hub.link !== link) return;
      if (hub.nextLink) {
        // The relay closed this socket because the one with the fresh token took its place. The
        // new one decides what happens next.
        hub.linkReplaced = true;
        return;
      }
      onDown(hub, detail, code, min, max);
    },
  });
  hub.link = link;
  hub.linkToken = token;
  link.start();
  scheduleRotate(hub);
}

function open(hub: RelayHub, token: string, events: ConnectionEvents): RelayLink {
  return hub.connectImpl({
    url: hub.url,
    identity: hub.identity,
    token,
    events,
    ...(hub.o.clientVersion
      ? { client: { name: RELAY_CLIENT_NAME, version: hub.o.clientVersion } }
      : {}),
    log: (line) => hub.o.host.log.note(line),
  });
}

/**
 * Switch to a connection with a fresher token, make-before-break: the new one connects while
 * the old one keeps working, and takes over once the relay accepted it. Nothing is sent or
 * received through a gap, and the relay's own close of the older socket is not a failure.
 */
function rotate(hub: RelayHub, token: string): void {
  if (hub.nextLink || !hub.linkReady || token === hub.linkToken) return;
  const next: RelayLink = open(hub, token, {
    ready: (online) => {
      if (hub.nextLink !== next) return;
      const old = hub.link;
      hub.nextLink = undefined;
      hub.linkReplaced = false;
      hub.link = next;
      hub.linkToken = token;
      old?.stop();
      // The device list and the sessions are unchanged: only the socket is new. The relay sends
      // its list and anything queued again, which the hub treats as it always does.
      hub.linkReady = true;
      hub.failures = 0;
      hub.connState = "connected";
      hub.detail = undefined;
      hub.lastErrorCode = undefined;
      hub.lastErrorMin = undefined;
      hub.lastErrorMax = undefined;
      hub.deviceLimit = false;
      hub.online.clear();
      for (const d of online) hub.online.add(d);
      runTick(hub);
      scheduleRotate(hub);
    },
    frame: (f) => {
      if (hub.link === next) onFrame(hub, f);
    },
    down: (detail, code, min, max) => {
      if (hub.nextLink === next) {
        hub.nextLink = undefined;
        hub.o.host.log.note(`relay: switching to a new access token failed (${detail})`);
        // The old socket is already gone: this is an ordinary failure now.
        if (hub.linkReplaced) {
          hub.linkReplaced = false;
          onDown(hub, detail, code, min, max);
        }
        return;
      }
      if (hub.link === next) onDown(hub, detail, code, min, max);
    },
  });
  hub.nextLink = next;
  hub.linkReplaced = false;
  next.start();
}

/** Wake up shortly before the token of the current connection runs low. */
function scheduleRotate(hub: RelayHub): void {
  if (hub.rotateTimer) clearTimeout(hub.rotateTimer);
  hub.rotateTimer = undefined;
  const exp = hub.linkToken ? jwtClaim(hub.linkToken, "exp") : undefined;
  if (typeof exp !== "number") return;
  const wait = exp * 1000 - ROTATE_AHEAD_MS - hub.ms();
  if (wait <= 0) return; // the regular check takes care of it
  hub.rotateTimer = setTimeout(
    () => {
      hub.rotateTimer = undefined;
      void evaluate(hub);
    },
    Math.min(wait + 1_000, 2_147_483_647),
  );
  hub.rotateTimer.unref();
}

const REVOKED_TEXT = "This device was removed from the device list.";

export function saveIdentity(hub: RelayHub): void {
  if (hub.identitySaved) return;
  saveNewIdentity(hub.identityPath, hub.identity);
  hub.identitySaved = true;
}

function idle(hub: RelayHub, state: RelayStateName, detail: string): void {
  if (state === "logged_out") {
    if (hub.linkReady) announceSignedOut(hub);
    failLink(hub, LINK_TEXT.signedOut, "cancelled");
  }
  hub.connState = state;
  hub.detail = detail;
  disconnect(hub);
}

export function disconnect(hub: RelayHub): void {
  hub.link?.stop();
  hub.link = undefined;
  dropNext(hub);
  hub.linkReady = false;
  hub.listReceived = false;
  hub.online.clear();
  hub.remote.clear();
  failPendingList(hub, "The relay connection closed.");
}

function dropNext(hub: RelayHub): void {
  hub.nextLink?.stop();
  hub.nextLink = undefined;
  hub.linkReplaced = false;
  hub.linkToken = undefined;
  if (hub.rotateTimer) clearTimeout(hub.rotateTimer);
  hub.rotateTimer = undefined;
}

function onReady(hub: RelayHub, online: DeviceId[]): void {
  hub.linkReady = true;
  hub.listReceived = false;
  hub.failures = 0;
  hub.connState = "connected";
  hub.detail = undefined;
  hub.deviceLimit = false;
  hub.online.clear();
  for (const d of online) hub.online.add(d);
  // Sessions go out once the relay's list has arrived and checked out (`onRelayList`).
  runTick(hub);
}

export function onDown(
  hub: RelayHub,
  detail: string,
  frameCode?: string,
  frameMin?: string,
  frameMax?: number,
): void {
  const code = frameCode ?? hub.lastErrorCode;
  const min = frameMin ?? hub.lastErrorMin;
  const max = frameMax ?? hub.lastErrorMax;
  hub.lastErrorCode = undefined;
  hub.lastErrorMin = undefined;
  hub.lastErrorMax = undefined;
  hub.link = undefined;
  dropNext(hub);
  hub.linkReady = false;
  hub.listReceived = false;
  hub.online.clear();
  hub.remote.clear();
  failPendingList(hub, "The relay connection closed.");
  if (hub.stopped) return;
  if (code === "device_revoked") {
    // The relay's list revokes this device; it will not let it connect again.
    hub.relayRevoked = true;
    // A link cannot go on: say why instead of waiting until it times out.
    failLink(hub, LINK_TEXT.removed);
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
  // The login was cut off (a reset, a sign-out): the next attempt asks the account server, not
  // the cached token.
  if (code === "unauthorized") hub.loginRefused = true;
  let delay: number;
  if (code === "device_limit") {
    // Only a plan change or a removed computer helps, so look again every few minutes, not every
    // few seconds. A link that needed the place stops here, and the next one looks at once.
    hub.deviceLimit = true;
    const text = limitText(max);
    hub.limitText = text;
    if (linkingActive(hub.linking)) {
      hub.linking.limit = true;
      failLink(hub, text);
    }
    hub.connState = "device_limit";
    // Turned away: the plan links fewer computers than are linked (Pro ended), or no more.
    hub.detail = `${text} Remove a computer or subscribe to use this one.`;
    delay = hub.renewMs;
  } else if (code === "token_expired") {
    // Not a failure: the token ran out. The next attempt renews it, so there is nothing to wait for.
    hub.connState = "disconnected";
    hub.detail = detail;
    delay = 0;
  } else {
    hub.connState = "disconnected";
    hub.detail = detail;
    hub.failures++;
    const backoff =
      code !== undefined && AUTH_CODES.has(code)
        ? MAX_BACKOFF_MS
        : Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.min(hub.failures - 1, 6));
    delay = Math.round(backoff * (0.5 + Math.random() / 2));
  }
  hub.retryTimer = setTimeout(() => {
    hub.retryTimer = undefined;
    evaluate(hub);
  }, delay);
  hub.retryTimer.unref();
}

function onFrame(hub: RelayHub, f: RelayFrame): void {
  switch (f.t) {
    case "list":
      onRelayList(
        hub,
        f.chain,
        f.head !== undefined && f.length !== undefined
          ? { head: f.head, length: f.length }
          : undefined,
        f.online,
      );
      return;
    case "envelope":
      onEnvelope(hub, f);
      return;
    case "presence":
      if (f.online) {
        hub.online.add(f.deviceId);
        setSignedOut(hub, f.deviceId, false);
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
      if (f.code === "daily_limit") {
        // Not a connection problem: the next envelopes are refused until midnight UTC.
        hub.dailyLimitUntil = Math.floor(hub.ms() / 86_400_000) * 86_400_000 + 86_400_000;
        hub.detail = DAILY_LIMIT_TEXT;
        return;
      }
      hub.detail = `The relay reported: ${f.message}`;
      hub.lastErrorCode = f.code;
      hub.lastErrorMin = f.minVersion;
      hub.lastErrorMax = f.maxDevices;
      failPendingList(hub, f.message);
      if (f.code === "list_rejected") onJoinRejected(hub, f.reason);
      return;
    default:
      return;
  }
}
