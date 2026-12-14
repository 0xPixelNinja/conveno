import { z } from "zod";
import { DevicePlatform } from "./account-api.js";
import { DeviceId } from "./ids.js";
import { IsoTimestamp } from "./primitives.js";

/** Local IPC methods for the relay and the device list (PROTOCOL.md section 5.4, relay table). */

export const RELAY_STATES = [
  /** Not logged in (no usable `account.json`). */
  "logged_out",
  /** Logged in, but this computer is not in the device list (it can ask to link). */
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
  /** `web`: added by an approval passkey instead of a linked computer. */
  via: z.enum(["computer", "web"]).optional(),
  /** Its person signed out there, and it has not been heard from since. */
  signedOut: z.boolean().optional(),
  /** This computer holds back from it for now (a web add that nobody has kept yet). */
  held: z.boolean().optional(),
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

/** Why a link ends early. The same tokens travel in `abort` pairing messages. */
export const LINK_ABORT_REASONS = [
  "cancelled",
  "declined",
  "mismatch",
  "timeout",
  "removed",
  "busy",
  "failed",
] as const;
export const LinkAbortReason = z.enum(LINK_ABORT_REASONS);
export type LinkAbortReason = z.infer<typeof LinkAbortReason>;

export const LINK_STATES = [
  /** Asking: no old computer has answered yet. */
  "waiting",
  /** Both sides know the number; the person compares it and answers here. */
  "confirm",
  /** Answered here; waiting for the other computer. */
  "waiting_peer",
  "done",
  "failed",
] as const;

/** The new computer's side of a link. */
export const LinkStatus = z.object({
  linkId: z.string().min(1).max(64),
  state: z.enum(LINK_STATES),
  /** The 8-digit number, `1234 5678`, once known. Both computers show the same one. */
  sas: z.string().optional(),
  peer: z.object({ deviceId: DeviceId, name: DeviceName }).optional(),
  /** While `waiting`: how many linked computers are connected right now. */
  online: z.number().int().min(0).optional(),
  /** While `waiting`: the account has web approval set up, so the dashboard can approve too. */
  web: z.boolean().optional(),
  /** While `waiting` with `web`: the six digits the approve page shows too, as `123 456`. */
  webCode: z
    .string()
    .regex(/^\d{3} \d{3}$/)
    .optional(),
  /** With `done`: how this computer got into the list. */
  via: z.enum(["computer", "web"]).optional(),
  error: z.string().max(500).optional(),
  /** While `waiting`: a plain hint, such as the relay being out of reach. */
  notice: z.string().max(500).optional(),
  /** With `failed`: why. `device_limit`: the plan links no more computers. */
  reason: z.enum([...LINK_ABORT_REASONS, "device_limit"]).optional(),
});
export type LinkStatus = z.infer<typeof LinkStatus>;

export const LINK_REQUEST_STATES = [
  "new",
  "checking",
  "confirm",
  "waiting_peer",
  "done",
  "failed",
  /** Another linked computer is already checking this new computer. */
  "taken",
] as const;

/** A new computer's request, as a linked computer sees it. */
export const LinkRequest = z.object({
  requestId: z.string().min(1).max(64),
  deviceId: DeviceId,
  /** The name and system the new computer gave. Unchecked until the number step. */
  name: DeviceName,
  platform: DevicePlatform.optional(),
  since: IsoTimestamp,
  state: z.enum(LINK_REQUEST_STATES),
  sas: z.string().optional(),
  error: z.string().max(500).optional(),
  reason: z.enum([...LINK_ABORT_REASONS, "device_limit"]).optional(),
  /** Several computers were refused lately: the person may want to sign out everywhere. */
  warning: z.boolean().optional(),
});
export type LinkRequest = z.infer<typeof LinkRequest>;

export const LINK_REQUEST_ANSWERS = ["check", "notme", "yes", "no"] as const;

/** An approval passkey in the device list. */
export const ApproverInfo = z.object({
  approverId: DeviceId,
  name: DeviceName,
  addedAt: IsoTimestamp,
  addedBy: DeviceId,
});
export type ApproverInfo = z.infer<typeof ApproverInfo>;

export const WEB_APPROVAL_STATES = [
  /** No approver in the list and no setup running. */
  "off",
  /** At least one approver in the list. */
  "on",
  /** A setup page was opened; waiting for the passkey. */
  "waiting",
  /** The passkey arrived; the person adds or cancels it here. */
  "confirm",
] as const;

export const relayIpcMethods = {
  "relay.status": { params: z.object({}), result: RelayStatusResult },
  /**
   * Read the sign-in again now and connect, instead of at the next periodic check. Sent after a
   * sign-in, a sign-out or a trial start. Answers when the check is done.
   */
  "relay.recheck": { params: z.object({}), result: z.object({}) },
  "devices.list": {
    params: z.object({}),
    result: z.object({
      devices: z.array(DeviceInfo),
      revoked: z.array(RevokedDeviceInfo),
      approvers: z.array(ApproverInfo),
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
     * there is a conflict or the device is revoked. The device is then not in a list and can ask
     * to link again.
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
  "devices.link": {
    /** The new computer starts asking its linked computers to approve it. */
    params: z.object({}),
    result: LinkStatus,
  },
  "devices.linkStatus": {
    params: z.object({ linkId: z.string().min(1).max(64) }),
    result: LinkStatus,
  },
  "devices.linkAnswer": {
    /** Yes or No on the number. `accept: false` also cancels at any step. */
    params: z.object({ linkId: z.string().min(1).max(64), accept: z.boolean() }),
    result: LinkStatus,
  },
  "devices.requests": {
    params: z.object({}),
    result: z.object({ requests: z.array(LinkRequest) }),
  },
  "devices.requestAnswer": {
    /**
     * `check` and `notme` answer the request; `yes` and `no` answer the number once it shows.
     * `no` also stops the link.
     */
    params: z.object({
      requestId: z.string().min(1).max(64),
      answer: z.enum(LINK_REQUEST_ANSWERS),
    }),
    result: LinkRequest,
  },
  "devices.keep": {
    /** Ends the hold on a computer that was linked from the web, here and on the others. */
    params: z.object({ device: DeviceId }),
    result: z.object({ kept: z.literal(true) }),
  },
  "devices.webApproval": {
    /**
     * `start` opens the setup page and returns its `url`; `add` adds the passkey that arrived
     * (`ticket` names the setup); `remove` revokes an approver.
     */
    params: z.object({
      action: z.enum(["status", "start", "add", "remove"]),
      ticket: z.string().min(1).max(200).optional(),
      approverId: DeviceId.optional(),
    }),
    result: z.object({
      state: z.enum(WEB_APPROVAL_STATES),
      url: z.string().optional(),
      /** The running setup, while one runs. `add` sends it back. */
      ticket: z.string().optional(),
      approvers: z.array(ApproverInfo),
    }),
  },
  "devices.revoke": {
    /** A device id or an exact device name. */
    params: z.object({ device: z.string().min(1).max(64) }),
    result: z.object({ revoked: z.object({ deviceId: DeviceId, name: DeviceName }) }),
  },
  "devices.rename": {
    /**
     * This device's display name, as the other devices will see it. In a device list it is a
     * signed `rename` entry the relay has to accept first.
     */
    params: z.object({ name: DeviceName }),
    result: z.object({ name: DeviceName }),
  },
} as const;
