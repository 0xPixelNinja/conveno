import { baseName } from "@conveno/core";
import type { DeviceId, PublishedSession, Session } from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { member } from "./hub-chain.js";
import { sendPayload } from "./hub-envelopes.js";

/** Remote sessions not republished for this many publish periods are dropped. */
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

/** Called by the daemon whenever a local session changed. Publishes shortly after. */
export function sessionsChanged(hub: RelayHub): void {
  if (!hub.linkReady || hub.publishTimer) return;
  hub.publishTimer = setTimeout(() => {
    hub.publishTimer = undefined;
    publishAll(hub);
  }, 300);
  hub.publishTimer.unref();
}

export function publishTo(hub: RelayHub, deviceId: DeviceId): void {
  const sessions: PublishedSession[] = hub.o.host
    .localSessions()
    .filter((s) => !s.remote)
    .map((s) => {
      const { pid: _p, hostPid: _h, hostPids: _hs, remote: _r, deviceName: _d, ...rest } = s;
      // Other devices know this machine by its relay device id.
      return { ...rest, deviceId: hub.identity.deviceId } as PublishedSession;
    });
  hub.publishSeq = Math.max(hub.publishSeq + 1, hub.ms());
  sendPayload(hub, deviceId, {
    type: "sessions",
    deviceName: hub.deviceName(),
    seq: hub.publishSeq,
    sessions,
  });
}

export function publishAll(hub: RelayHub): void {
  if (!hub.listReceived) return;
  for (const d of hub.online) publishTo(hub, d);
}

export function expireRemote(hub: RelayHub): void {
  const cutoff = hub.ms() - REMOTE_EXPIRY_PERIODS * hub.publishMs;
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
    for (const s of r.sessions) {
      if (filter.cli && s.cli !== filter.cli) continue;
      const root = s.repo?.root;
      if (filter.repo && root !== filter.repo && baseName(root ?? s.cwd) !== filter.repo) continue;
      out.push({
        ...s,
        id: hub.state.alias(deviceId, s.id),
        name: remoteSessionName(s.name, device),
        deviceId,
        remote: true,
        deviceName: device,
      });
    }
  }
  return out;
}

/** A remote session by its local alias id or its full `<device>:<name>`. */
export function resolveRemote(hub: RelayHub, to: string): Session | undefined {
  const all = remoteSessions(hub).filter((s) => s.status !== "offline");
  return all.find((s) => s.id === to) ?? all.find((s) => s.name === to);
}
