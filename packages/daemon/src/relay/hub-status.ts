import { ConvenoError } from "@conveno/core";
import {
  appendRename,
  type ChainEntry,
  CryptoError,
  chainHead,
  deviceFingerprint,
} from "@conveno/crypto";
import {
  type DeviceId,
  type DeviceInfo,
  type IpcParams,
  type IpcResult,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { publishList } from "./hub-chain.js";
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

/**
 * Connected, and the relay's list does not include this computer: it can ask to link. Not while
 * the relay holds no list (this computer is about to start it) or its own list is on the way.
 */
function unpaired(hub: RelayHub): boolean {
  return (
    hub.connState === "connected" &&
    hub.listReceived &&
    hub.relayHead !== undefined &&
    !hub.pendingList &&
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
      ...(hub.signedOut.has(m.deviceId as DeviceId) ? { signedOut: true } : {}),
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
 * Rename this device. In a device list the name is a signed `rename` entry the relay and every
 * computer check, so it counts once the relay took it; before that it is kept here for the
 * `add` entry.
 */
export async function rename(
  hub: RelayHub,
  p: IpcParams<"devices.rename">,
): Promise<IpcResult<"devices.rename">> {
  const name = sanitizeName(p.name);
  if (hub.chainState?.members.has(hub.identity.deviceId)) {
    if (hub.conflict) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        'The device list has a conflict. Run "conveno devices" to resolve it first.',
        "list_conflict",
      );
    }
    if (hub.deviceName() === name) return { name };
    try {
      await publishList(hub, appendRename(hub.chain as ChainEntry[], hub.identity, name, hub.ms()));
    } catch (e) {
      throw new ConvenoError(
        e instanceof CryptoError ? RpcErrorCode.InvalidParams : RpcErrorCode.Conflict,
        `The relay did not accept the new name: ${(e as Error).message} Nothing was changed.`,
      );
    }
    hub.state.setDeviceName(name);
    return { name };
  }
  if (linkActive(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "A link is running. Finish or stop it, then rename this device.",
    );
  }
  hub.state.setDeviceName(name);
  return { name };
}

export const sanitizeName = (n: string) =>
  n
    .replace(/[^\p{L}\p{N}._ -]/gu, "")
    .trim()
    .slice(0, 64)
    .trim() || "device";
