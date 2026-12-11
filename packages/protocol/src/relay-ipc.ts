import { z } from "zod";
import { DeviceId } from "./ids.js";
import { IsoTimestamp } from "./primitives.js";

/** Local IPC methods for the relay and the device list (PROTOCOL.md section 5.4, relay table). */

export const RELAY_STATES = [
  /** Not logged in (no usable `account.json`). */
  "logged_out",
  /** Logged in, but this device is not paired with another one and no pairing runs. */
  "unpaired",
  "connecting",
  "connected",
  /** The last attempt failed; the daemon retries with backoff. `detail` says why. */
  "disconnected",
  /** The relay will not take this device: the account's plan links no more computers. */
  "device_limit",
  /** This device was revoked from the device list. */
  "revoked",
  /** The relay refuses this version of Conveno; the daemon stops trying until it is updated. */
  "upgrade_required",
] as const;
export const RelayState = z.enum(RELAY_STATES);
export type RelayState = z.infer<typeof RelayState>;

const DeviceName = z.string().min(1).max(64);
const Fingerprint = z.string().min(1).max(64);

export const DeviceInfo = z.object({
  deviceId: DeviceId,
  name: DeviceName,
  /** First 16 bytes of SHA-256 over the device's public keys, hex in groups of four. */
  fingerprint: Fingerprint,
  self: z.boolean(),
  online: z.boolean(),
  /** Sessions this device currently publishes (0 for this device's own entry). */
  sessions: z.number().int().min(0),
  addedAt: IsoTimestamp.optional(),
  addedBy: DeviceId.optional(),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;

export const RevokedDeviceInfo = z.object({
  deviceId: DeviceId,
  name: DeviceName,
  revokedAt: IsoTimestamp,
  revokedBy: DeviceId,
});

const Hash = z.string().regex(/^[0-9a-f]{64}$/);

/** A device list's head: hex SHA-256 of its last entry, and its length. */
export const DeviceListInfo = z.object({
  head: Hash,
  length: z.number().int().min(1),
});

export const LIST_CONFLICT_KINDS = [
  /** The relay holds a list that this device's list is not a prefix of. */
  "not_prefix",
  /** Another device signed an envelope with a list head that does not match this device's list. */
  "split_view",
] as const;

/**
 * This device and the relay (or another device) disagree about the device list. Nothing is sent
 * until the owner checks the relay's head on a device that is a member of it and accepts it here
 * (`devices.accept`).
 */
export const DeviceListConflict = z.object({
  kind: z.enum(LIST_CONFLICT_KINDS),
  detail: z.string().max(500),
  /** This device's list. */
  local: DeviceListInfo.optional(),
  /** The list the relay holds, when known. */
  relay: DeviceListInfo.optional(),
  /** For `split_view`: the device whose envelope carried another head, and that head. */
  peer: z
    .object({ deviceId: DeviceId, name: DeviceName, head: Hash, length: z.number().int() })
    .optional(),
  at: IsoTimestamp,
});
export type DeviceListConflict = z.infer<typeof DeviceListConflict>;

const RelayStatusResult = z.object({
  state: RelayState,
  /** Plain-language reason for `disconnected`, `logged_out` and similar states. */
  detail: z.string().max(500).optional(),
  relayUrl: z.string(),
  device: z.object({ deviceId: DeviceId, name: DeviceName, fingerprint: Fingerprint }),
  /** The other active devices of the signed device list. */
  peers: z.array(DeviceInfo),
  list: DeviceListInfo.optional(),
  conflict: DeviceListConflict.optional(),
});

export const PAIR_ROLES = ["invite", "join"] as const;
export const PAIR_STATES = [
  /** Waiting for the other device. */
  "waiting",
  /** Both codes are known; the owner types the other device's code here. */
  "confirm",
  /** Confirmed here; waiting for the other device's confirmation. */
  "waiting_peer",
  "done",
  "failed",
] as const;

const PairStatus = z.object({
  pairingId: z.string().min(1).max(64),
  role: z.enum(PAIR_ROLES),
  state: z.enum(PAIR_STATES),
  /**
   * The code this device shows, `1234 5678`, once known. The owner types it on the other device;
   * each device shows a different code.
   */
  sas: z.string().optional(),
  peer: z.object({ deviceId: DeviceId, name: DeviceName, fingerprint: Fingerprint }).optional(),
  error: z.string().max(500).optional(),
  /** With `failed`: the relay turned this computer away because the plan links no more. */
  reason: z.literal("device_limit").optional(),
  /**
   * While nobody has answered (`waiting`): a plain hint, such as both computers choosing Add, the
   * relay being out of reach, or what to do on the other computer after a while.
   */
  notice: z.string().max(500).optional(),
});
export type PairStatus = z.infer<typeof PairStatus>;

export const relayIpcMethods = {
  "relay.status": { params: z.object({}), result: RelayStatusResult },
  "devices.list": {
    params: z.object({}),
    result: z.object({
      devices: z.array(DeviceInfo),
      revoked: z.array(RevokedDeviceInfo),
      list: DeviceListInfo.optional(),
      conflict: DeviceListConflict.optional(),
    }),
  },
  "devices.accept": {
    /**
     * The relay's head as the owner read it on a device that is a member of that list. Clears a
     * conflict by adopting the relay's list, if its head is this one.
     */
    params: z.object({ head: Hash }),
    result: z.object({ list: DeviceListInfo, member: z.boolean() }),
  },
  "devices.reset": {
    /**
     * Forget this device's copy of the device list, after the owner reset the account's devices
     * or when the relay's list no longer includes this device, or after it was revoked. Only while
     * there is a conflict or the device is revoked. The device is then unpaired and can be paired
     * again.
     */
    params: z.object({}),
    result: z.object({
      reset: z.literal(true),
      /**
       * True when the device started over under a new id and keys (it was revoked, or its id may
       * be in the relay's list). Its login is bound to the old id, so the owner signs in again.
       */
      newIdentity: z.boolean().optional(),
    }),
  },
  "devices.pair": {
    params: z.object({ role: z.enum(PAIR_ROLES) }),
    result: PairStatus,
  },
  "devices.pairStatus": {
    params: z.object({ pairingId: z.string().min(1).max(64) }),
    result: PairStatus,
  },
  "devices.pairConfirm": {
    params: z.object({
      pairingId: z.string().min(1).max(64),
      accept: z.boolean(),
      /**
       * With `accept`: the code the other device shows, as the owner typed it. `accept` false
       * stops the pairing at any step (except while the inviter stores the new list).
       */
      code: z.string().max(32).optional(),
    }),
    result: PairStatus,
  },
  "devices.revoke": {
    /** A device id or an exact device name. */
    params: z.object({ device: z.string().min(1).max(64) }),
    result: z.object({ revoked: z.object({ deviceId: DeviceId, name: DeviceName }) }),
  },
  "devices.rename": {
    /**
     * This device's display name, as the other devices will see it. Only before this device is in
     * a device list: the name is part of the signed list, which has no rename entry, so a name
     * changed later would show nowhere else (reason `name_locked`).
     */
    params: z.object({ name: DeviceName }),
    result: z.object({ name: DeviceName }),
  },
} as const;
