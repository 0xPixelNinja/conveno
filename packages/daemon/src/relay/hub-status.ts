import { chainHead, deviceFingerprint } from "@conveno/crypto";
import type { DeviceId, DeviceInfo, IpcParams, IpcResult } from "@conveno/protocol";
import type { RelayHub } from "./hub.js";

export async function status(hub: RelayHub): Promise<IpcResult<"relay.status">> {
  // Answer with the outcome of a check in progress (such as the one right after start).
  await hub.evaluating;
  const self = hub.record();
  const out: IpcResult<"relay.status"> = {
    state: hub.connState,
    relayUrl: hub.url,
    device: { deviceId: self.deviceId, name: self.name, fingerprint: deviceFingerprint(self) },
    peers: deviceInfos(hub).filter((d) => !d.self),
  };
  if (hub.detail !== undefined) out.detail = hub.detail;
  if (hub.chain) out.list = chainHead(hub.chain);
  if (hub.conflict) out.conflict = hub.conflict;
  return out;
}

export function deviceInfos(hub: RelayHub): DeviceInfo[] {
  const s = hub.chainState;
  if (!s?.members.has(hub.identity.deviceId)) {
    const self = hub.record();
    return [
      {
        deviceId: self.deviceId,
        name: self.name,
        fingerprint: deviceFingerprint(self),
        self: true,
        online: hub.linkReady,
        sessions: 0,
      },
    ];
  }
  return [...s.members.values()].map((m) => {
    const self = m.deviceId === hub.identity.deviceId;
    return {
      deviceId: m.deviceId,
      name: m.name,
      fingerprint: deviceFingerprint(m),
      self,
      online: self ? hub.linkReady : hub.online.has(m.deviceId),
      sessions: self ? 0 : (hub.remote.get(m.deviceId)?.sessions.length ?? 0),
      addedAt: new Date(m.addedAt).toISOString(),
      addedBy: m.addedBy as DeviceId,
    };
  });
}

export function devices(hub: RelayHub): IpcResult<"devices.list"> {
  const revoked = [...(hub.chainState?.revoked.entries() ?? [])].map(([id, r]) => ({
    deviceId: id as DeviceId,
    name: r.device.name,
    revokedAt: new Date(r.revokedAt).toISOString(),
    revokedBy: r.by as DeviceId,
  }));
  const out: IpcResult<"devices.list"> = { devices: deviceInfos(hub), revoked };
  if (hub.chain) out.list = chainHead(hub.chain);
  if (hub.conflict) out.conflict = hub.conflict;
  return out;
}

export function rename(hub: RelayHub, p: IpcParams<"devices.rename">): IpcResult<"devices.rename"> {
  const name = sanitizeName(p.name);
  hub.state.setDeviceName(name);
  return { name };
}

export const sanitizeName = (n: string) =>
  n
    .replace(/[^\p{L}\p{N}._ -]/gu, "")
    .trim()
    .slice(0, 64) || "device";
