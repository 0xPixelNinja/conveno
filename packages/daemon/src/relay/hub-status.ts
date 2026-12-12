import { ConvenoError } from "@conveno/core";
import { chainHead, deviceFingerprint } from "@conveno/crypto";
import {
  type DeviceId,
  type DeviceInfo,
  type IpcParams,
  type IpcResult,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { linkActive } from "./hub-pairing.js";
import { held } from "./hub-web.js";

export async function status(hub: RelayHub): Promise<IpcResult<"relay.status">> {
  // Answer with the outcome of a check in progress (such as the one right after start).
  await hub.evaluating;
  const self = hub.record();
  const out: IpcResult<"relay.status"> = {
    state: unpaired(hub) ? "unpaired" : hub.connState,
    relayUrl: hub.url,
    device: { deviceId: self.deviceId, name: self.name, fingerprint: deviceFingerprint(self) },
    peers: deviceInfos(hub).filter((d) => !d.self),
  };
  if (hub.detail !== undefined) out.detail = hub.detail;
  if (hub.chain) out.list = chainHead(hub.chain);
  if (hub.conflict) out.conflict = hub.conflict;
  return out;
}

/** Connected, and the relay's list does not include this computer: it can ask to link. */
function unpaired(hub: RelayHub): boolean {
  return (
    hub.connState === "connected" &&
    hub.listReceived &&
    !hub.chainState?.members.has(hub.identity.deviceId)
  );
}

function deviceInfos(hub: RelayHub): DeviceInfo[] {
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
      via: m.via,
      ...(held(hub, m.deviceId as DeviceId) ? { held: true } : {}),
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
  const approvers = [...(hub.chainState?.approvers.values() ?? [])].map((a) => ({
    approverId: a.approverId as DeviceId,
    name: a.name,
    addedAt: new Date(a.addedAt).toISOString(),
    addedBy: a.addedBy as DeviceId,
  }));
  const out: IpcResult<"devices.list"> = { devices: deviceInfos(hub), revoked, approvers };
  if (hub.chain) out.list = chainHead(hub.chain);
  if (hub.conflict) out.conflict = hub.conflict;
  return out;
}

/**
 * Rename this device, only while it is in no device list. Once it is, its name is part of the
 * signed list the other devices check, and the list has no rename entry (only add and revoke, and
 * the relay and every released version accept nothing else), so a later name would show only
 * here. To change it then: remove the device on another one, start over here, rename, pair again.
 */
export function rename(hub: RelayHub, p: IpcParams<"devices.rename">): IpcResult<"devices.rename"> {
  if (hub.chainState?.members.has(hub.identity.deviceId)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "This device is already paired, so its name is part of the signed device list and can't change. To rename it, revoke it on another device, reset it here, rename it and link it again.",
      "name_locked",
    );
  }
  if (linkActive(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "A link is running. Finish or stop it, then rename this device.",
    );
  }
  const name = sanitizeName(p.name);
  hub.state.setDeviceName(name);
  return { name };
}

export const sanitizeName = (n: string) =>
  n
    .replace(/[^\p{L}\p{N}._ -]/gu, "")
    .trim()
    .slice(0, 64) || "device";
