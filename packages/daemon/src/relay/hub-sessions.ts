import { baseName } from "@conveno/core";
import type { DeviceId, PublishedSession, Session, SessionId } from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { member } from "./hub-chain.js";
import { sendPayload } from "./hub-envelopes.js";
import { held } from "./hub-web.js";

/**
 * Remote sessions not republished for this many keep-alive periods are dropped. A computer that
 * goes offline is dropped at once by its presence frame, so this only covers a silent peer.
 */
const REMOTE_EXPIRY_PERIODS = 3;

/** A device name as the first part of a remote session name: `[a-z0-9][a-z0-9._-]{0,23}`. */
const deviceSlug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 24) || "device";

/**
 * How a session on another device is named here: `<device>:<name>`. Local session names cannot
 * contain `:`, so the two never collide, and no remote session can pose as a local one or as a
 * reserved sender such as `conveno`.
 */
export function remoteSessionName(session: string, device: string): string {
  return `${deviceSlug(device)}:${session}`;
}

export interface RemoteDevice {
  deviceName: string;
  sessions: PublishedSession[];
  receivedAt: number;
}

/**
 * Called by the daemon whenever a local session changed. Bursts are coalesced; the list goes out
 * after the debounce, and only if it differs from the last one sent.
 */
export function sessionsChanged(hub: RelayHub): void {
  if (!hub.linkReady || hub.publishTimer) return;
  hub.publishTimer = setTimeout(() => {
    hub.publishTimer = undefined;
    const now = listPayload(hub);
    if (JSON.stringify(now) !== hub.lastPublished) publishAll(hub);
  }, hub.changeDebounceMs);
  hub.publishTimer.unref();
}

/** What peers see of this computer: its name and its published sessions. */
function listPayload(hub: RelayHub): { deviceName: string; sessions: PublishedSession[] } {
  const sessions: PublishedSession[] = hub.o.host
    .localSessions()
    .filter((s) => !s.remote)
    .map((s) => {
      const {
        pid: _p,
        hostPid: _h,
        hostPids: _hs,
        remote: _r,
        deviceName: _d,
        needsYou,
        startedByName: _n,
        waitingForYou: _w,
        ...rest
      } = s;
      // Other devices know this machine by its relay device id. A need never leaves this
      // computer; only the fact that the session waits for the person does.
      return {
        ...rest,
        deviceId: hub.identity.deviceId,
        ...(needsYou && needsYou.length > 0 ? { waiting: true as const } : {}),
      } as PublishedSession;
    });
  return { deviceName: hub.deviceName(), sessions };
}

export function publishTo(hub: RelayHub, deviceId: DeviceId): void {
  if (held(hub, deviceId)) return;
  const list = listPayload(hub);
  hub.lastPublished = JSON.stringify(list);
  hub.publishSeq = Math.max(hub.publishSeq + 1, hub.ms());
  // Ephemeral: the list is sent again on every connect, change and keep-alive.
  sendPayload(hub, deviceId, { type: "sessions", seq: hub.publishSeq, ...list }, true);
}

/** Whether the last list sent to peers has this session. */
export function lastListHas(hub: RelayHub, id: SessionId): boolean {
  if (!hub.lastPublished) return false;
  const l = JSON.parse(hub.lastPublished) as { sessions: PublishedSession[] };
  return l.sessions.some((s) => s.id === id);
}

/** Send the list to every online computer now, in place of the debounced publish. */
export function flushPublish(hub: RelayHub): void {
  if (hub.publishTimer) {
    clearTimeout(hub.publishTimer);
    hub.publishTimer = undefined;
  }
  publishAll(hub);
}

export function publishAll(hub: RelayHub): void {
  if (!hub.listReceived) return;
  for (const d of hub.online) publishTo(hub, d);
}

export function expireRemote(hub: RelayHub): void {
  const cutoff = hub.ms() - REMOTE_EXPIRY_PERIODS * hub.keepAliveMs;
  for (const [id, r] of hub.remote) if (r.receivedAt < cutoff) hub.remote.delete(id);
}

/**
 * Sessions on the other devices, as `session.list` shows them: a local alias id and the name
 * `<device>:<name>`, so none can collide with a local session.
 */
export function remoteSessions(
  hub: RelayHub,
  filter: { cli?: string; repo?: string } = {},
): Session[] {
  const out: Session[] = [];
  for (const [deviceId, r] of hub.remote) {
    if (!member(hub, deviceId)) continue;
    const device = hub.chainState?.members.get(deviceId)?.name ?? r.deviceName;
    const names = new Map(r.sessions.map((s) => [s.id, s.name]));
    for (const s of r.sessions) {
      if (filter.cli && s.cli !== filter.cli) continue;
      const root = s.repo?.root;
      if (filter.repo && root !== filter.repo && baseName(root ?? s.cwd) !== filter.repo) continue;
      const { waiting, ...rest } = s as PublishedSession & { needsYou?: unknown };
      const { needsYou, ...shown } = rest as typeof rest & { needsYou?: unknown };
      const startedByName = s.startedBy ? names.get(s.startedBy) : undefined;
      out.push({
        ...shown,
        id: hub.state.alias(deviceId, s.id),
        name: remoteSessionName(s.name, device),
        deviceId,
        remote: true,
        deviceName: device,
        ...(s.startedBy ? { startedBy: hub.state.alias(deviceId, s.startedBy) } : {}),
        ...(startedByName ? { startedByName: remoteSessionName(startedByName, device) } : {}),
        ...(waiting || (Array.isArray(needsYou) && needsYou.length > 0)
          ? { waitingForYou: true as const }
          : {}),
      } as Session);
    }
  }
  return out;
}

/** A remote session by its local alias id or its full `<device>:<name>`. */
export function resolveRemote(hub: RelayHub, to: string): Session | undefined {
  const all = remoteSessions(hub).filter((s) => s.status !== "offline");
  return all.find((s) => s.id === to) ?? all.find((s) => s.name === to);
}

/** Why a message to `<computer>:<name>` cannot be sent, when that is not just a wrong session name. */
export type Unreachable =
  | { why: "unknown"; prefix: string }
  | { why: "relay_down" | "offline"; computer: string };

/**
 * For a name shaped `<computer>:<name>` that matched no remote session: whether the computer is
 * unknown, known but out of reach because the relay is not connected, or known and offline.
 * Undefined when the computer is online, so the session name is what is wrong.
 */
export function unreachable(hub: RelayHub, to: string): Unreachable | undefined {
  const i = to.indexOf(":");
  if (i <= 0) return undefined;
  const prefix = to.slice(0, i);
  const members = [...(hub.chainState?.members.values() ?? [])].filter(
    (m) => m.deviceId !== hub.identity.deviceId,
  );
  const found = members.find((m) => deviceSlug(m.name) === prefix);
  if (!found) return { why: "unknown", prefix };
  if (!hub.linkReady || !hub.listReceived) return { why: "relay_down", computer: found.name };
  if (!hub.online.has(found.deviceId)) return { why: "offline", computer: found.name };
  return undefined;
}

export const DAILY_LIMIT_TEXT = "Daily message limit reached. Resets at midnight UTC.";

export const relayDownMessage = (computer: string): string =>
  `Can't reach ${computer} right now, so the message wasn't sent. Try again when it's back online.`;
