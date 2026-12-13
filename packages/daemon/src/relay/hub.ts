import { hostname } from "node:os";
import { approveOrigin, dataPaths, devicePlatform, relayUrl } from "@conveno/core";
import {
  type ChainEntry,
  type ChainState,
  type DeviceIdentity,
  type DevicePublic,
  generateIdentity,
  publicRecord,
} from "@conveno/crypto";
import {
  type BounceReason,
  type DeviceId,
  type DeviceListConflict,
  type IpcParams,
  type IpcResult,
  type LinkRequest,
  type LinkStatus,
  type Message,
  type MessageId,
  type MessageStatus,
  newDeviceId,
  type RelayFrame,
  type RelayState as RelayStateName,
  type Session,
  type SessionId,
} from "@conveno/protocol";
import type { DaemonLog } from "../log.js";
import type { NotifyInput } from "../notify.js";
import { notify } from "../notify.js";
import { type ConnectionOptions, RelayConnection } from "./connection.js";
import {
  type AccountCalls,
  accountAccessToken,
  accountCalls,
  accountRenewToken,
} from "./hub-account.js";
import { accept, loadChain, type PendingList, reset, revoke } from "./hub-chain.js";
import { type SentMessage, sendRemote, sentStatuses } from "./hub-envelopes.js";
import { evaluate, recheck, start, stop } from "./hub-link.js";
import {
  LINK_TIMES,
  type Linking,
  type LinkTimes,
  linkAnswer,
  linkStart,
  linkStatus,
} from "./hub-pairing.js";
import { type Request, requestAnswer, requests } from "./hub-requests.js";
import {
  type RemoteDevice,
  remoteSessions,
  resolveRemote,
  sessionsChanged,
  type Unreachable,
  unreachable,
} from "./hub-sessions.js";
import { devices, rename, sanitizeName, status } from "./hub-status.js";
import { keep, restoreHolds, type WebSetup, webApproval } from "./hub-web.js";
import { loadIdentity, RelayState } from "./state.js";

export { upgradeText } from "./hub-link.js";
export { remoteSessionName } from "./hub-sessions.js";

/** What the hub needs from the daemon. */
export interface RelayHost {
  /** This device's online sessions. */
  localSessions(): Session[];
  /**
   * Put a message from a remote session into a local mailbox. The hub has already set `from`
   * (the local alias of the sending session), `fromName` (`<device>:<name>`) and `fromCli` from
   * the sending device's verified sessions. Returns why it was refused, if it was.
   */
  deliverLocal(message: Message, toSession: SessionId, hops?: number): BounceReason | undefined;
  /** A daemon-made `system` message to a local session. */
  notify(toSession: SessionId, event: string, detail: string): void;
  /** A new computer's request appeared or changed; the daemon tells its global subscribers. */
  requestChanged?(request: LinkRequest): void;
  /** Whether the Conveno app is connected and would show a request itself. */
  hasSubscriber?(): boolean;
  log: DaemonLog;
}

/** The parts of RelayConnection the hub uses; tests replace it. */
export interface RelayLink {
  start(): void;
  stop(): void;
  send(frame: RelayFrame): boolean;
}

export interface RelayHubOptions {
  dataDir: string;
  platform?: string;
  host: RelayHost;
  now?: () => Date;
  /** Default: `CONVENO_RELAY_URL`, else wss://relay.conveno.dev/v1/connect. */
  relayUrl?: string;
  /**
   * The account access token. With `refresh` false, the stored one as is, without any network
   * call (for status); with `refresh` true, one renewed if it is about to expire and bound to
   * `deviceId` (its `did` claim), to connect. Default: @conveno/core on `account.json`, which
   * binds the login to this device on first use (`bindAccountDevice`).
   */
  accessToken?: (
    refresh: boolean,
    deviceId: DeviceId,
    minValidMs?: number,
  ) => Promise<string | null>;
  /**
   * Renews the stored access token over the network without binding the login to a device, so a
   * plan bought after the relay refused this device for its device limit shows up. Returns the new token, or
   * null when not logged in; throws `AccountError`. Default: @conveno/core on `account.json`.
   */
  renewToken?: () => Promise<string | null>;
  /** Least time between two such renewals, and between retries after a device limit refusal. Default 5 min. */
  renewIntervalMs?: number;
  connect?: (o: ConnectionOptions) => RelayLink;
  /** Check period for login, pairing and expiry. */
  publishIntervalMs?: number;
  /** How often sessions are republished with no change. Default 10 min. */
  keepAliveIntervalMs?: number;
  /** Changes within this time are sent as one publish. Default 1.5 s. */
  changeDebounceMs?: number;
  /** How long a message from an unlisted session waits for its computer's list. Default 2 min. */
  heldMessageMs?: number;
  /** Time limits of linking and web approval, and how often they are checked. */
  linkTimes?: Partial<LinkTimes>;
  /** The origin passkeys are bound to. Default: `CONVENO_APPROVE_ORIGIN`, else the hosted page. */
  approveOrigin?: string;
  /** The account service calls linking makes. Default: the login in `account.json`. */
  account?: AccountCalls;
  /** Shows a system notification. Default: `notify`. */
  systemNotify?: (n: NotifyInput) => void;
  /** How long to wait for the relay to accept a new device list. */
  listTimeoutMs?: number;
  /** This Conveno's version, sent in `hello` so the relay can ask for an update. */
  clientVersion?: string;
}

/**
 * The relay client inside the daemon. It keeps the device identity and its copy of the signed
 * device list, holds the WebSocket to the relay while this device is paired (or pairing),
 * publishes the local sessions to the other devices, keeps theirs, and carries messages between
 * them.
 *
 * The relay holds the account's device list and only accepts strict extensions of it, so the
 * list is linear. This device adopts a list only from the relay, and only one that extends its
 * own copy; changes it makes (a pairing, a revocation) count only once the relay accepted them.
 * When the relay's list is not an extension of this device's, or another device's envelope
 * carries a list head that does not fit this device's list, the hub records a conflict, warns, and
 * sends nothing until the owner accepts the relay's head (`devices.accept`).
 */
export class RelayHub {
  /** This device's keys. Replaced only by a reset that starts over as a new device. */
  identity: DeviceIdentity;
  /** Where the identity is kept, and whether it is there yet. */
  readonly identityPath: string;
  identitySaved: boolean;
  readonly state: RelayState;
  readonly now: () => Date;
  readonly url: string;
  readonly accessToken: (
    refresh: boolean,
    deviceId: DeviceId,
    minValidMs?: number,
  ) => Promise<string | null>;
  readonly renewToken: () => Promise<string | null>;
  readonly renewMs: number;
  /** When the plan was last looked up on the account server after a device limit refusal. */
  lastRenewAt = Number.NEGATIVE_INFINITY;
  /** When a new computer's request last made this computer renew its token. */
  roomRenewAt = Number.NEGATIVE_INFINITY;
  evaluating?: Promise<void>;
  evaluateAgain = false;
  readonly connectImpl: (o: ConnectionOptions) => RelayLink;
  readonly publishMs: number;
  readonly keepAliveMs: number;
  readonly changeDebounceMs: number;
  readonly heldMessageMs: number;
  /** The last list sent to any peer, to skip publishes when nothing changed. */
  lastPublished?: string;
  readonly times: LinkTimes;
  /** The page web approval passkeys are bound to. Never taken from a server's answer. */
  readonly approveOrigin: string;
  readonly account: AccountCalls;
  readonly systemNotify: (n: NotifyInput) => void;
  readonly listTimeoutMs: number;

  chain?: ChainEntry[];
  chainState?: ChainState;
  /** The list the relay last sent, verified. */
  relayChain?: ChainEntry[];
  /**
   * Head and length of the relay's list. The relay sends the whole list only to its members; any
   * other device, such as one being paired, gets just this.
   */
  relayHead?: { head: string; length: number };
  /** While this device is not in the list: how many linked computers are connected. */
  relayOnline?: number;
  /** The relay's list has arrived since the connection became ready. */
  listReceived = false;
  conflict?: DeviceListConflict;
  pendingList?: PendingList;
  /** The relay refused this device because its list revokes it. */
  relayRevoked = false;
  /** The relay refused this version of Conveno: what to tell the owner. No retry until restart. */
  upgradeRequired?: string;
  readonly sent = new Map<MessageId, SentMessage>();
  readonly sessionSeq = new Map<DeviceId, number>();
  publishSeq = 0;
  link?: RelayLink;
  linkReady = false;
  /** The access token `link` connected with. */
  linkToken?: string;
  /** A second connection with a fresher token, opened before `link`'s token runs out. */
  nextLink?: RelayLink;
  /** `link` was closed by the relay while `nextLink` was connecting (it replaces older sockets). */
  linkReplaced = false;
  rotateTimer?: NodeJS.Timeout;
  connState: RelayStateName = "logged_out";
  detail?: string;
  failures = 0;
  /** The code of the last `error` frame, for the close that usually follows it. */
  lastErrorCode?: string;
  lastErrorMin?: string;
  lastErrorMax?: number;
  /** Unix ms until which the relay refuses this account's envelopes (free plan, daily cap). */
  dailyLimitUntil = 0;
  /** The relay refused this device for the plan's device limit, and it has not connected since. */
  deviceLimit = false;
  /** The relay refused the login: renew with the account server before the next connect. */
  loginRefused = false;
  /** What the owner is told about the plan's limit, while `deviceLimit` holds. */
  limitText = "";
  readonly online = new Set<DeviceId>();
  readonly remote = new Map<DeviceId, RemoteDevice>();
  /** This computer asking to join. */
  linking?: Linking;
  /** New computers asking this one, by request id. */
  readonly inbox = new Map<string, Request>();
  /** A web approval setup in progress. */
  webSetup?: WebSetup;
  /** Computers linked from the web that this computer holds back from. */
  readonly holding = new Set<DeviceId>();
  /** Linked computers whose person signed out, until they are heard from again. */
  readonly signedOut = new Set<DeviceId>();
  /** Runs while a link, a request or a setup waits. */
  tick?: NodeJS.Timeout;
  timers: NodeJS.Timeout[] = [];
  retryTimer?: NodeJS.Timeout;
  publishTimer?: NodeJS.Timeout;
  stopped = false;

  constructor(readonly o: RelayHubOptions) {
    const platform = o.platform ?? process.platform;
    const paths = dataPaths(platform, o.dataDir);
    // A new identity is written to disk (with its ACL, which is slow on Windows) only when the
    // device first pairs or connects; until then an unpaired device needs no key file.
    this.identityPath = paths.relayIdentity;
    const stored = loadIdentity(paths.relayIdentity);
    this.identity = stored ?? generateIdentity(newDeviceId());
    this.identitySaved = stored !== undefined;
    this.state = new RelayState(paths.relayDatabase);
    this.now = o.now ?? (() => new Date());
    this.url = o.relayUrl ?? relayUrl();
    const accountFile = paths.account;
    const details = () => {
      const p = devicePlatform(platform);
      return {
        // The name in the signed device list wins once this device is in one.
        name: this.chainState?.members.get(this.identity.deviceId)?.name ?? this.deviceName(),
        ...(p ? { platform: p } : {}),
      };
    };
    this.account = o.account ?? accountCalls(accountFile);
    this.systemNotify = o.systemNotify ?? notify;
    this.accessToken = o.accessToken ?? accountAccessToken(accountFile, details);
    this.renewToken = o.renewToken ?? accountRenewToken(accountFile, details);
    this.renewMs = o.renewIntervalMs ?? 5 * 60_000;
    this.connectImpl = o.connect ?? ((c) => new RelayConnection(c));
    this.publishMs = o.publishIntervalMs ?? 60_000;
    this.keepAliveMs = o.keepAliveIntervalMs ?? 600_000;
    this.changeDebounceMs = o.changeDebounceMs ?? 1_500;
    this.heldMessageMs = o.heldMessageMs ?? 2 * 60_000;
    this.times = { ...LINK_TIMES, ...o.linkTimes };
    this.approveOrigin = o.approveOrigin ?? approveOrigin();
    this.listTimeoutMs = o.listTimeoutMs ?? 15_000;
    this.conflict = this.state.conflict();
    for (const d of this.state.signedOut()) this.signedOut.add(d);
    loadChain(this, this.state.chain());
    restoreHolds(this);
    this.state.pruneSeen(this.ms());
  }

  ms(): number {
    return this.now().getTime();
  }

  deviceName(): string {
    return (
      this.chainState?.members.get(this.identity.deviceId)?.name ??
      this.state.deviceName() ??
      sanitizeName(hostname())
    );
  }

  record(): DevicePublic {
    return publicRecord(this.identity, this.deviceName());
  }

  start(): void {
    start(this);
  }

  stop(): void {
    stop(this);
  }

  /**
   * Decide whether to be connected, and connect or disconnect. Called often; runs one check at a
   * time and once more if asked meanwhile. The returned promise settles when the check is done.
   */
  evaluate(): Promise<void> {
    return evaluate(this);
  }

  /** Called by the daemon whenever a local session changed. Publishes shortly after. */
  sessionsChanged(): void {
    sessionsChanged(this);
  }

  /**
   * Sessions on the other devices, as `session.list` shows them: a local alias id and the name
   * `<device>:<name>`, so none can collide with a local session.
   */
  remoteSessions(filter: { cli?: string; repo?: string } = {}): Session[] {
    return remoteSessions(this, filter);
  }

  /** A remote session by its local alias id or its full `<device>:<name>`. */
  resolveRemote(to: string): Session | undefined {
    return resolveRemote(this, to);
  }

  /** Why a `<computer>:<name>` that matched no remote session cannot be reached, if it can't. */
  unreachable(to: string): Unreachable | undefined {
    return unreachable(this, to);
  }

  /** How far messages `from` sent to other devices got. */
  sentStatuses(from: SessionId, ids: readonly MessageId[]): MessageStatus[] {
    return sentStatuses(this, from, ids);
  }

  /** Send a message to a session on another device. Throws when that cannot be done now. */
  sendRemote(target: Session, message: Message, hops = 0): void {
    sendRemote(this, target, message, hops);
  }

  async status(): Promise<IpcResult<"relay.status">> {
    return status(this);
  }

  /** The sign-in may have changed: look now, and try again at once if the plan's limit held it. */
  async recheck(): Promise<IpcResult<"relay.recheck">> {
    return recheck(this);
  }

  devices(): IpcResult<"devices.list"> {
    return devices(this);
  }

  /**
   * Recover from a conflict: adopt the relay's list, but only if its head is the one the owner
   * read on a device that is a member of it.
   */
  accept(p: IpcParams<"devices.accept">): IpcResult<"devices.accept"> {
    return accept(this, p);
  }

  async rename(p: IpcParams<"devices.rename">): Promise<IpcResult<"devices.rename">> {
    return rename(this, p);
  }

  /**
   * Revoke a device: append the revocation, and once the relay has accepted it (which also cuts
   * the device off at the relay), tell the account service to end the device's sessions.
   */
  async revoke(p: IpcParams<"devices.revoke">): Promise<IpcResult<"devices.revoke">> {
    return revoke(this, p);
  }

  /**
   * Forget this device's copy of the list after the owner reset the account's devices, when the
   * relay's list no longer includes it, or after it was revoked. The device is then unpaired and
   * can pair again, under a new identity unless its id is known to be free in the relay's list.
   */
  reset(): IpcResult<"devices.reset"> {
    return reset(this);
  }

  /** This computer starts asking its linked computers to approve it. */
  async linkStart(): Promise<LinkStatus> {
    return linkStart(this);
  }

  linkStatus(q: IpcParams<"devices.linkStatus">): LinkStatus {
    return linkStatus(this, q);
  }

  linkAnswer(q: IpcParams<"devices.linkAnswer">): LinkStatus {
    return linkAnswer(this, q);
  }

  requests(): IpcResult<"devices.requests"> {
    return requests(this);
  }

  async requestAnswer(
    p: IpcParams<"devices.requestAnswer">,
  ): Promise<IpcResult<"devices.requestAnswer">> {
    return requestAnswer(this, p);
  }

  /** Ends the hold on a computer linked from the web, here and on the other computers. */
  keep(p: IpcParams<"devices.keep">): IpcResult<"devices.keep"> {
    return keep(this, p);
  }

  async webApproval(
    p: IpcParams<"devices.webApproval">,
  ): Promise<IpcResult<"devices.webApproval">> {
    return webApproval(this, p);
  }
}
