import { hostname } from "node:os";
import { posix, win32 } from "node:path";
import {
  AccountError,
  baseName,
  bindAccountDevice,
  ConvenoError,
  currentAccessToken,
  dataPaths,
  jwtClaim,
  readAccountTokens,
  relayUrl,
  signedInAccountApi,
} from "@conveno/core";
import {
  appendRevoke,
  type ChainEntry,
  type ChainState,
  CryptoError,
  chainHead,
  type DeviceIdentity,
  type DevicePublic,
  decodePairMessage,
  deviceFingerprint,
  encodePairMessage,
  forkPoint,
  generateIdentity,
  headMatches,
  InviterPairing,
  JoinerPairing,
  openEnvelope,
  type PairMessage,
  publicRecord,
  sasMatches,
  sealEnvelope,
  verifyChain,
} from "@conveno/crypto";
import {
  type BounceReason,
  type DeviceId,
  type DeviceInfo,
  type DeviceListConflict,
  type IpcParams,
  type IpcResult,
  type Message,
  type MessageId,
  newDeviceId,
  newMessageId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  type PairStatus,
  type PublishedSession,
  RELAY_CLIENT_NAME,
  RELAY_FRAME_VERSION,
  type RelayEnvelope,
  type RelayFrame,
  RelayPayload,
  type RelayState as RelayStateName,
  RpcErrorCode,
  type Session,
  type SessionId,
  safeParse,
} from "@conveno/protocol";
import type { DaemonLog } from "../log.js";
import { type ConnectionEvents, type ConnectionOptions, RelayConnection } from "./connection.js";
import { loadIdentity, RelayState, relayPaths, saveNewIdentity } from "./state.js";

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
  accessToken?: (refresh: boolean, deviceId: DeviceId) => Promise<string | null>;
  connect?: (o: ConnectionOptions) => RelayLink;
  /** How often sessions are republished, and the check period for login and pairing. */
  publishIntervalMs?: number;
  /** Resend period for pairing messages until the next step arrives. */
  pairResendMs?: number;
  /** How long to wait for the relay to accept a new device list. */
  listTimeoutMs?: number;
  /** This Conveno's version, sent in `hello` so the relay can ask for an update. */
  clientVersion?: string;
}

/** Remote sessions not republished for this many publish periods are dropped. */
const REMOTE_EXPIRY_PERIODS = 3;
const PAIRING_TIMEOUT_MS = 5 * 60_000;
/** Wrong codes the owner may type before the pairing fails. */
const PAIR_CODE_ATTEMPTS = 3;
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

/** Messages that arrive before the sending device's session list wait this long for it. */
const HELD_MESSAGES_PER_DEVICE = 50;
const HELD_MESSAGE_MS = 2 * 60_000;
/** Ids of messages sent to other devices, so only a bounce for one of them is accepted. */
const SENT_MAX = 1_000;
const SENT_MS = 24 * 3_600_000;

/** What the sender shows for each bounce reason. Peers send only the code. */
const BOUNCE_TEXT: Record<BounceReason, string> = {
  session_gone: "the session no longer exists",
  session_offline: "the session is offline",
  mailbox_full: "the session has too many unread messages",
  unknown_sender: "the receiving device did not recognize the sending session",
  not_allowed: "this kind of message is not carried between devices",
};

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

interface Pairing {
  id: string;
  role: "invite" | "join";
  inviter?: InviterPairing;
  joiner?: JoinerPairing;
  state: PairStatus["state"];
  error?: string;
  peerDevice?: DeviceId;
  localConfirmed: boolean;
  /** Sent again every pairResendMs until the next step arrives. */
  resend?: { to?: DeviceId; message: PairMessage };
  /** Kept after `done` so a repeated confirm gets the same answer. */
  welcome?: PairMessage;
  offer?: PairMessage;
  lastReveal?: string;
  createdAt: number;
  /** Wrong codes typed so far. */
  wrongCodes: number;
  /** The inviter is waiting for the relay to accept the new list. */
  finishing?: boolean;
}

interface RemoteDevice {
  deviceName: string;
  sessions: PublishedSession[];
  receivedAt: number;
}

type MessagePayload = Extract<RelayPayload, { type: "message" }>;

interface SentMessage {
  fromSession: SessionId;
  toDevice: DeviceId;
  /** The session id on the other device. */
  toSession: SessionId;
  toName: string;
  at: number;
}

interface PendingList {
  head: string;
  resolve: () => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const NOT_PRO = "The relay is part of Conveno Pro. This account is on the free plan.";

const sanitizeName = (n: string) =>
  n
    .replace(/[^\p{L}\p{N}._ -]/gu, "")
    .trim()
    .slice(0, 64) || "device";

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
  readonly identity: DeviceIdentity;
  /** Where the identity is kept, and whether it is there yet. */
  private readonly identityPath: string;
  private identitySaved: boolean;
  private readonly state: RelayState;
  private readonly now: () => Date;
  private readonly url: string;
  private readonly accessToken: (refresh: boolean, deviceId: DeviceId) => Promise<string | null>;
  private evaluating?: Promise<void>;
  private evaluateAgain = false;
  private readonly connectImpl: (o: ConnectionOptions) => RelayLink;
  private readonly publishMs: number;
  private readonly pairResendMs: number;
  private readonly listTimeoutMs: number;

  private chain?: ChainEntry[];
  private chainState?: ChainState;
  /** The list the relay last sent, verified. */
  private relayChain?: ChainEntry[];
  /**
   * Head and length of the relay's list. The relay sends the whole list only to its members; any
   * other device, such as one being paired, gets just this.
   */
  private relayHead?: { head: string; length: number };
  /** The relay's list has arrived since the connection became ready. */
  private listReceived = false;
  private conflict?: DeviceListConflict;
  private pendingList?: PendingList;
  /** The relay refused this device because its list revokes it. */
  private relayRevoked = false;
  /** The relay refused this version of Conveno: what to tell the owner. No retry until restart. */
  private upgradeRequired?: string;
  private readonly sent = new Map<MessageId, SentMessage>();
  private readonly sessionSeq = new Map<DeviceId, number>();
  private publishSeq = 0;
  private link?: RelayLink;
  private linkReady = false;
  private connState: RelayStateName = "logged_out";
  private detail?: string;
  private failures = 0;
  /** The code of the last `error` frame, for the close that usually follows it. */
  private lastErrorCode?: string;
  private lastErrorMin?: string;
  private readonly online = new Set<DeviceId>();
  private readonly remote = new Map<DeviceId, RemoteDevice>();
  private pairing?: Pairing;
  private timers: NodeJS.Timeout[] = [];
  private retryTimer?: NodeJS.Timeout;
  private publishTimer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly o: RelayHubOptions) {
    const platform = o.platform ?? process.platform;
    const join = (platform === "win32" ? win32 : posix).join;
    const paths = relayPaths(join, o.dataDir);
    // A new identity is written to disk (with its ACL, which is slow on Windows) only when the
    // device first pairs or connects; until then an unpaired device needs no key file.
    this.identityPath = paths.identity;
    const stored = loadIdentity(paths.identity);
    this.identity = stored ?? generateIdentity(newDeviceId());
    this.identitySaved = stored !== undefined;
    this.state = new RelayState(paths.database);
    this.now = o.now ?? (() => new Date());
    this.url = o.relayUrl ?? relayUrl();
    const accountFile = dataPaths(platform, o.dataDir).account;
    this.accessToken =
      o.accessToken ??
      (async (refresh, deviceId) => {
        if (!refresh) return (await readAccountTokens(accountFile))?.accessToken ?? null;
        // The server that issued the login, so its refresh token never goes anywhere else.
        const io = { apiBase: signedInAccountApi(accountFile) };
        const token = await currentAccessToken(accountFile, io);
        if (token === null || jwtClaim(token, "did") === deviceId) return token;
        // First use of this login for the relay: bind it to this device for good.
        return bindAccountDevice(accountFile, deviceId, io);
      });
    this.connectImpl = o.connect ?? ((c) => new RelayConnection(c));
    this.publishMs = o.publishIntervalMs ?? 60_000;
    this.pairResendMs = o.pairResendMs ?? 2_000;
    this.listTimeoutMs = o.listTimeoutMs ?? 15_000;
    this.conflict = this.state.conflict();
    this.loadChain(this.state.chain());
    this.state.pruneSeen(this.ms());
  }

  private ms(): number {
    return this.now().getTime();
  }

  private deviceName(): string {
    return this.state.deviceName() ?? sanitizeName(hostname());
  }

  private record(): DevicePublic {
    return publicRecord(this.identity, this.deviceName());
  }

  private loadChain(chain: ChainEntry[] | undefined): void {
    if (!chain) {
      this.chain = undefined;
      this.chainState = undefined;
      return;
    }
    try {
      this.chainState = verifyChain(chain);
      this.chain = chain;
    } catch (e) {
      // A stored list that no longer verifies is not trusted; the device behaves as unpaired.
      this.o.host.log.error("relay: the stored device list does not verify", e);
      this.chain = undefined;
      this.chainState = undefined;
    }
  }

  private setChain(chain: ChainEntry[]): void {
    this.state.setChain(chain);
    this.loadChain(chain);
    for (const id of [...this.remote.keys()]) if (!this.member(id)) this.remote.delete(id);
  }

  /**
   * An active device of the list other than this one. While there is a conflict about the list,
   * none is: nothing is sent and nothing is accepted.
   */
  private member(deviceId: string): DevicePublic | undefined {
    if (deviceId === this.identity.deviceId || this.conflict) return undefined;
    return this.chainState?.members.get(deviceId);
  }

  private isRevoked(): boolean {
    return this.relayRevoked || (this.chainState?.revoked.has(this.identity.deviceId) ?? false);
  }

  private paired(): boolean {
    const s = this.chainState;
    return !!s && s.members.has(this.identity.deviceId) && s.members.size > 1;
  }

  private setConflict(
    kind: DeviceListConflict["kind"],
    detail: string,
    peer?: DeviceListConflict["peer"],
  ): void {
    if (this.conflict) return;
    const c: DeviceListConflict = { kind, detail, at: this.now().toISOString() };
    if (this.chain) c.local = chainHead(this.chain);
    if (this.relayHead) c.relay = this.relayHead;
    if (peer) c.peer = peer;
    this.conflict = c;
    this.state.setConflict(c);
    this.remote.clear();
    this.o.host.log.error(
      "relay: device list conflict, nothing is sent until it is resolved",
      detail,
    );
  }

  /* ---- lifecycle ---- */

  start(): void {
    this.evaluate();
    const t = setInterval(() => {
      this.evaluate();
      if (this.linkReady) this.publishAll();
      this.expireRemote();
      this.expireHeld();
    }, this.publishMs);
    t.unref();
    this.timers.push(t);
    const prune = setInterval(() => this.state.pruneSeen(this.ms()), 3_600_000);
    prune.unref();
    this.timers.push(prune);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.disconnect();
    this.state.close();
  }

  /**
   * Decide whether to be connected, and connect or disconnect. Called often; runs one check at a
   * time and once more if asked meanwhile. The returned promise settles when the check is done.
   */
  evaluate(): Promise<void> {
    if (this.evaluating) {
      this.evaluateAgain = true;
      return this.evaluating;
    }
    this.evaluating = (async () => {
      do {
        this.evaluateAgain = false;
        try {
          await this.evaluateOnce();
        } catch (e) {
          this.o.host.log.error("relay: state check failed", e);
        }
      } while (this.evaluateAgain && !this.stopped);
    })().finally(() => {
      this.evaluating = undefined;
    });
    return this.evaluating;
  }

  private async evaluateOnce(): Promise<void> {
    if (this.stopped) return;
    if (this.isRevoked()) {
      return this.idle("revoked", "This device was removed from the device list.");
    }
    if (this.upgradeRequired) return this.idle("upgrade_required", this.upgradeRequired);
    const want = this.paired() || this.pairingActive();
    const self = this.identity.deviceId;
    if (!want) {
      // No network: the stored token is enough to say why the relay is off.
      const stored = await this.accessToken(false, self);
      if (!stored) return this.idle("logged_out", 'Not logged in. Run "conveno login".');
      if (jwtClaim(stored, "plan") !== "pro") return this.idle("not_pro", NOT_PRO);
      return this.idle("unpaired", 'Pair this device first: "conveno devices pair".');
    }
    let token: string | null;
    try {
      token = await this.accessToken(true, self);
    } catch (e) {
      if (e instanceof AccountError && e.code === "session_expired") {
        return this.idle("logged_out", `${e.message} Run "conveno login" again.`);
      }
      // The account server is unreachable: keep a working connection, else report and retry.
      if (!this.link) {
        this.connState = "disconnected";
        this.detail = "Could not renew the access token. Retrying.";
      }
      return;
    }
    if (this.stopped) return;
    if (!token) return this.idle("logged_out", 'Not logged in. Run "conveno login".');
    if (jwtClaim(token, "plan") !== "pro") return this.idle("not_pro", NOT_PRO);
    if (this.link || this.retryTimer) return;
    this.saveIdentity();
    this.connState = "connecting";
    this.detail = undefined;
    const events: ConnectionEvents = {
      ready: (online) => this.onReady(online),
      frame: (f) => this.onFrame(f),
      down: (detail, code, min) => this.onDown(detail, code, min),
    };
    this.link = this.connectImpl({
      url: this.url,
      identity: this.identity,
      token,
      events,
      ...(this.o.clientVersion
        ? { client: { name: RELAY_CLIENT_NAME, version: this.o.clientVersion } }
        : {}),
      log: (line) => this.o.host.log.note(line),
    });
    this.link.start();
  }

  private saveIdentity(): void {
    if (this.identitySaved) return;
    saveNewIdentity(this.identityPath, this.identity);
    this.identitySaved = true;
  }

  private idle(state: RelayStateName, detail: string): void {
    this.connState = state;
    this.detail = detail;
    this.disconnect();
  }

  private disconnect(): void {
    this.link?.stop();
    this.link = undefined;
    this.linkReady = false;
    this.listReceived = false;
    this.online.clear();
    this.remote.clear();
    this.failPendingList("The relay connection closed.");
  }

  private onReady(online: DeviceId[]): void {
    this.linkReady = true;
    this.listReceived = false;
    this.failures = 0;
    this.connState = "connected";
    this.detail = undefined;
    this.online.clear();
    for (const d of online) this.online.add(d);
    // Sessions go out once the relay's list has arrived and checked out (`onRelayList`).
    this.pairingTick();
  }

  private onDown(detail: string, frameCode?: string, frameMin?: string): void {
    const code = frameCode ?? this.lastErrorCode;
    const min = frameMin ?? this.lastErrorMin;
    this.lastErrorCode = undefined;
    this.lastErrorMin = undefined;
    this.link = undefined;
    this.linkReady = false;
    this.listReceived = false;
    this.online.clear();
    this.remote.clear();
    this.failPendingList("The relay connection closed.");
    if (this.stopped) return;
    if (code === "device_revoked") {
      // The relay's list revokes this device; it will not let it connect again.
      this.relayRevoked = true;
      this.idle("revoked", "The relay says the device list revokes this device.");
      return;
    }
    if (code === "upgrade_required") {
      // Retrying cannot help until Conveno is updated (which restarts the daemon).
      this.upgradeRequired = upgradeText(this.o.clientVersion, min);
      this.o.host.log.note(`relay: refused this version of Conveno (${detail})`);
      this.idle("upgrade_required", this.upgradeRequired);
      return;
    }
    this.connState = "disconnected";
    this.detail = detail;
    this.failures++;
    const backoff =
      code !== undefined && AUTH_CODES.has(code)
        ? MAX_BACKOFF_MS
        : Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.min(this.failures - 1, 6));
    const delay = Math.round(backoff * (0.5 + Math.random() / 2));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.evaluate();
    }, delay);
    this.retryTimer.unref();
  }

  private onFrame(f: RelayFrame): void {
    switch (f.t) {
      case "list":
        this.onRelayList(
          f.chain,
          f.head !== undefined && f.length !== undefined
            ? { head: f.head, length: f.length }
            : undefined,
        );
        return;
      case "envelope":
        this.onEnvelope(f);
        return;
      case "presence":
        if (f.online) {
          this.online.add(f.deviceId);
          if (this.listReceived) this.greet(f.deviceId);
        } else {
          this.online.delete(f.deviceId);
          this.remote.delete(f.deviceId);
        }
        return;
      case "pair":
        this.onPair(f.fromDevice, f.toDevice, f.data);
        return;
      case "error":
        this.detail = `The relay reported: ${f.message}`;
        this.lastErrorCode = f.code;
        this.lastErrorMin = f.minVersion;
        if (f.code === "list_rejected") this.failPendingList(f.message);
        return;
      default:
        return;
    }
  }

  /* ---- the device list ---- */

  /**
   * The relay's list, after `ready` and whenever it changes. Adopted when it extends this
   * device's list; anything else is a conflict. `headOnly` is what a device that is not a member
   * of the relay's list gets instead of the list.
   */
  private onRelayList(raw: unknown[], headOnly?: { head: string; length: number }): void {
    let relay: ChainEntry[] | undefined;
    if (raw.length > 0) {
      try {
        verifyChain(raw);
        relay = raw as ChainEntry[];
      } catch {
        this.setConflict("not_prefix", "The relay sent a device list that does not verify.");
      }
    }
    this.relayChain = relay;
    this.relayHead = relay ? chainHead(relay) : headOnly;
    if (!relay && headOnly && this.chain && !this.conflict) {
      this.setConflict(
        "not_prefix",
        "The relay holds a device list that does not include this device.",
      );
    }
    const pending = this.pendingList;
    if (relay && pending && chainHead(relay).head === pending.head) {
      // Our own change, accepted.
      this.setChain(relay);
      this.pendingList = undefined;
      clearTimeout(pending.timer);
      pending.resolve();
    } else if (this.chain && !this.conflict && !headOnly) {
      const at = relay ? forkPoint(this.chain, relay) : 0;
      if (!relay || at >= 0 || relay.length < this.chain.length) {
        this.setConflict(
          "not_prefix",
          relay
            ? "The relay holds a device list that this device's list is not part of."
            : "The relay holds no device list, but this device has one.",
        );
      } else if (relay.length > this.chain.length) {
        this.setChain(relay);
      }
    }
    if (this.isRevoked()) {
      this.evaluate();
      return;
    }
    const first = !this.listReceived;
    this.listReceived = true;
    if (first) for (const d of this.online) this.greet(d);
  }

  /**
   * Ask the relay to store a new version of the list. Resolves once the relay accepted it (and
   * this device adopted it); rejects when the relay refuses it, does not answer, or the
   * connection drops.
   */
  private publishList(chain: ChainEntry[]): Promise<void> {
    if (!this.link || !this.linkReady || !this.listReceived) {
      return Promise.reject(new Error("The relay is not connected."));
    }
    if (this.pendingList) {
      return Promise.reject(new Error("Another device list change is waiting for the relay."));
    }
    const { head } = chainHead(chain);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => this.failPendingList("The relay did not answer."),
        this.listTimeoutMs,
      );
      timer.unref();
      this.pendingList = { head, resolve, reject, timer };
      this.link?.send({ t: "list", v: RELAY_FRAME_VERSION, chain });
    });
  }

  private failPendingList(why: string): void {
    const p = this.pendingList;
    if (!p) return;
    this.pendingList = undefined;
    clearTimeout(p.timer);
    p.reject(new Error(why));
  }

  /** A device came online: send it our sessions. */
  private greet(deviceId: DeviceId): void {
    if (!this.member(deviceId)) return;
    this.publishTo(deviceId);
  }

  /* ---- envelopes ---- */

  private sendPayload(to: DeviceId, payload: RelayPayload): boolean {
    const recipient = this.member(to);
    if (!recipient || !this.chain || !this.link || !this.linkReady || !this.listReceived) {
      return false;
    }
    const env = sealEnvelope({
      sender: this.identity,
      recipient,
      id: newMessageId(),
      plaintext: new TextEncoder().encode(JSON.stringify(payload)),
      ts: this.ms(),
      list: chainHead(this.chain),
    });
    return this.link.send(env);
  }

  /**
   * An envelope from another device. It is acknowledged to the relay only after it was handled:
   * a message is in a local mailbox, or stored in relay.db to wait for its sender's session list.
   */
  private onEnvelope(env: RelayEnvelope): void {
    let pt: Uint8Array;
    try {
      pt = openEnvelope(env, {
        self: this.identity,
        sender: (d) => this.member(d),
        replay: this.state,
        now: this.ms(),
        // Recorded below, in the same relay.db transaction as what the envelope leads to.
        record: false,
      });
    } catch {
      // Unknown sender, bad signature, replay, stale: none of these can ever succeed.
      this.ack(env);
      return;
    }
    // The sender signed the head of its list. If it does not fit ours, the relay showed the two
    // devices different lists.
    if (this.chain && !headMatches(this.chain, env.head, env.len)) {
      const name = this.chainState?.members.get(env.fromDevice)?.name ?? "another device";
      this.setConflict(
        "split_view",
        `${name} holds a device list (length ${env.len}) that does not match this device's.`,
        { deviceId: env.fromDevice, name, head: env.head, length: env.len },
      );
      this.state.add(env.id, env.ts);
      this.ack(env);
      return;
    }
    try {
      const json: unknown = JSON.parse(new TextDecoder().decode(pt));
      const r = safeParse(RelayPayload, json);
      // A held message and the seen id are written together. A message delivered to a mailbox
      // lands in conveno.db first; if the daemon stops before the id is recorded, the relay sends
      // the envelope again and the mailbox drops the repeat by message id.
      this.state.atomically(() => {
        if (r.ok) this.onPayload(env.fromDevice, r.value, env.id);
        this.state.add(env.id, env.ts);
      });
    } catch (e) {
      this.o.host.log.error("relay: an envelope could not be handled", e);
    }
    this.ack(env);
  }

  private ack(env: RelayEnvelope): void {
    this.link?.send({ t: "ack", id: env.id });
  }

  private onPayload(from: DeviceId, p: RelayPayload, envelopeId: string): void {
    switch (p.type) {
      case "sessions": {
        // Envelopes can arrive out of order (a queued one after a live one): keep the newest.
        const last = this.sessionSeq.get(from);
        if (last !== undefined && p.seq <= last) return;
        this.sessionSeq.set(from, p.seq);
        this.remote.set(from, {
          deviceName: p.deviceName,
          sessions: p.sessions.map((s) => ({ ...s, deviceId: from })),
          receivedAt: this.ms(),
        });
        for (const h of this.state.held(from)) {
          this.state.unhold(h.id);
          const r = safeParse(RelayPayload, h.payload);
          if (r.ok && r.value.type === "message") this.onMessage(from, r.value, h.id, h.since);
        }
        return;
      }
      case "message":
        this.onMessage(from, p, envelopeId);
        return;
      case "bounce": {
        // Only for a message this device sent to that device and session; the text is ours.
        const sent = this.sent.get(p.messageId);
        if (
          !sent ||
          sent.toDevice !== from ||
          sent.toSession !== p.toSession ||
          sent.fromSession !== p.fromSession
        ) {
          return;
        }
        this.sent.delete(p.messageId);
        const device = this.chainState?.members.get(from)?.name ?? "another device";
        this.o.host.notify(
          sent.fromSession,
          "message.bounced",
          `Message ${p.messageId} to session "${sent.toName}" on ${device} was not delivered: ${BOUNCE_TEXT[p.reason]}.`,
        );
        return;
      }
    }
  }

  /**
   * A message from a session on another device. It is delivered only when `from` is one of the
   * sessions that device publishes, and it is shown with a local alias id and the name
   * `<device>:<session>`, with the device name from the signed list, whatever the sender put in
   * the message. One that arrives before the device's session list is stored durably and waits.
   */
  private onMessage(from: DeviceId, p: MessagePayload, id: string, since = this.ms()): void {
    const r = this.remote.get(from);
    if (!r) {
      if (this.state.heldCount(from) >= HELD_MESSAGES_PER_DEVICE) {
        this.bounce(from, p, "unknown_sender");
        return;
      }
      this.state.hold(id, from, p, since);
      return;
    }
    // The owner (the user, typing on a paired device) is the same person on every paired device.
    // The envelope is signed by a device in the verified device list (openEnvelope), so a device
    // outside the pairing cannot reach this point.
    const isOwner = p.message.from === OWNER_SESSION_ID;
    const sender = isOwner ? undefined : r.sessions.find((s) => s.id === p.message.from);
    if (!isOwner && !sender) {
      this.bounce(from, p, "unknown_sender");
      return;
    }
    if (p.message.kind === "system") {
      this.bounce(from, p, "not_allowed");
      return;
    }
    const device = this.chainState?.members.get(from)?.name ?? r.deviceName;
    const { fromCli: _c, ...rest } = p.message;
    const message = (
      sender
        ? {
            ...p.message,
            from: this.state.alias(from, sender.id),
            to: p.toSession,
            fromName: remoteSessionName(sender.name, device),
            fromCli: sender.cli,
          }
        : { ...rest, from: OWNER_SESSION_ID, to: p.toSession, fromName: OWNER_ALIAS }
    ) as Message;
    const reason = this.o.host.deliverLocal(message, p.toSession, p.hops ?? 0);
    if (reason !== undefined) this.bounce(from, p, reason);
  }

  private bounce(to: DeviceId, p: MessagePayload, reason: BounceReason): void {
    this.sendPayload(to, {
      type: "bounce",
      messageId: p.message.id,
      toSession: p.toSession,
      fromSession: p.message.from,
      reason,
    });
  }

  private expireHeld(): void {
    const now = this.ms();
    for (const h of this.state.held()) {
      if (now - h.since <= HELD_MESSAGE_MS) continue;
      this.state.unhold(h.id);
      const r = safeParse(RelayPayload, h.payload);
      if (r.ok && r.value.type === "message") this.bounce(h.from, r.value, "unknown_sender");
    }
    for (const [id, m] of this.sent) if (now - m.at > SENT_MS) this.sent.delete(id);
  }

  /* ---- sessions ---- */

  /** Called by the daemon whenever a local session changed. Publishes shortly after. */
  sessionsChanged(): void {
    if (!this.linkReady || this.publishTimer) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      this.publishAll();
    }, 300);
    this.publishTimer.unref();
  }

  private publishTo(deviceId: DeviceId): void {
    const sessions: PublishedSession[] = this.o.host
      .localSessions()
      .filter((s) => !s.remote)
      .map((s) => {
        const { pid: _p, hostPid: _h, hostPids: _hs, remote: _r, deviceName: _d, ...rest } = s;
        // Other devices know this machine by its relay device id.
        return { ...rest, deviceId: this.identity.deviceId } as PublishedSession;
      });
    this.publishSeq = Math.max(this.publishSeq + 1, this.ms());
    this.sendPayload(deviceId, {
      type: "sessions",
      deviceName: this.deviceName(),
      seq: this.publishSeq,
      sessions,
    });
  }

  private publishAll(): void {
    if (!this.listReceived) return;
    for (const d of this.online) this.publishTo(d);
  }

  private expireRemote(): void {
    const cutoff = this.ms() - REMOTE_EXPIRY_PERIODS * this.publishMs;
    for (const [id, r] of this.remote) if (r.receivedAt < cutoff) this.remote.delete(id);
  }

  /**
   * Sessions on the other devices, as `session.list` shows them: a local alias id and the name
   * `<device>:<name>`, so none can collide with a local session.
   */
  remoteSessions(filter: { cli?: string; repo?: string } = {}): Session[] {
    const out: Session[] = [];
    for (const [deviceId, r] of this.remote) {
      if (!this.member(deviceId)) continue;
      const device = this.chainState?.members.get(deviceId)?.name ?? r.deviceName;
      for (const s of r.sessions) {
        if (filter.cli && s.cli !== filter.cli) continue;
        const root = s.repo?.root;
        if (filter.repo && root !== filter.repo && baseName(root ?? s.cwd) !== filter.repo)
          continue;
        out.push({
          ...s,
          id: this.state.alias(deviceId, s.id),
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
  resolveRemote(to: string): Session | undefined {
    const all = this.remoteSessions().filter((s) => s.status !== "offline");
    return all.find((s) => s.id === to) ?? all.find((s) => s.name === to);
  }

  /** Send a message to a session on another device. Throws when that cannot be done now. */
  sendRemote(target: Session, message: Message, hops = 0): void {
    if (this.conflict) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        'The device list has a conflict, so nothing is sent to other devices. Run "conveno devices".',
      );
    }
    const real = this.state.unalias(target.id);
    if (!real) throw new ConvenoError(RpcErrorCode.NotFound, `No session "${target.name}".`);
    const ok = this.sendPayload(real.device, {
      type: "message",
      toSession: real.remote,
      message,
      ...(hops > 0 ? { hops } : {}),
    });
    if (!ok) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `Session "${target.name}" is on ${target.deviceName ?? "another device"}, and the relay is not connected. Run "conveno relay status".`,
      );
    }
    this.sent.set(message.id, {
      fromSession: message.from,
      toDevice: real.device,
      toSession: real.remote,
      toName: target.name,
      at: this.ms(),
    });
    if (this.sent.size > SENT_MAX) {
      const oldest = this.sent.keys().next().value;
      if (oldest !== undefined) this.sent.delete(oldest);
    }
  }

  /* ---- IPC ---- */

  async status(): Promise<IpcResult<"relay.status">> {
    // Answer with the outcome of a check in progress (such as the one right after start).
    await this.evaluating;
    const self = this.record();
    const out: IpcResult<"relay.status"> = {
      state: this.connState,
      relayUrl: this.url,
      device: { deviceId: self.deviceId, name: self.name, fingerprint: deviceFingerprint(self) },
      peers: this.deviceInfos().filter((d) => !d.self),
    };
    if (this.detail !== undefined) out.detail = this.detail;
    if (this.chain) out.list = chainHead(this.chain);
    if (this.conflict) out.conflict = this.conflict;
    return out;
  }

  private deviceInfos(): DeviceInfo[] {
    const s = this.chainState;
    if (!s?.members.has(this.identity.deviceId)) {
      const self = this.record();
      return [
        {
          deviceId: self.deviceId,
          name: self.name,
          fingerprint: deviceFingerprint(self),
          self: true,
          online: this.linkReady,
          sessions: 0,
        },
      ];
    }
    return [...s.members.values()].map((m) => {
      const self = m.deviceId === this.identity.deviceId;
      return {
        deviceId: m.deviceId,
        name: m.name,
        fingerprint: deviceFingerprint(m),
        self,
        online: self ? this.linkReady : this.online.has(m.deviceId),
        sessions: self ? 0 : (this.remote.get(m.deviceId)?.sessions.length ?? 0),
        addedAt: new Date(m.addedAt).toISOString(),
        addedBy: m.addedBy as DeviceId,
      };
    });
  }

  devices(): IpcResult<"devices.list"> {
    const revoked = [...(this.chainState?.revoked.entries() ?? [])].map(([id, r]) => ({
      deviceId: id as DeviceId,
      name: r.device.name,
      revokedAt: new Date(r.revokedAt).toISOString(),
      revokedBy: r.by as DeviceId,
    }));
    const out: IpcResult<"devices.list"> = { devices: this.deviceInfos(), revoked };
    if (this.chain) out.list = chainHead(this.chain);
    if (this.conflict) out.conflict = this.conflict;
    return out;
  }

  /**
   * Recover from a conflict: adopt the relay's list, but only if its head is the one the owner
   * read on a device that is a member of it.
   */
  accept(p: IpcParams<"devices.accept">): IpcResult<"devices.accept"> {
    if (!this.conflict) {
      throw new ConvenoError(RpcErrorCode.Conflict, "The device list has no conflict.");
    }
    const relay = this.relayChain;
    if (!relay?.length) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        this.relayHead
          ? 'The relay\'s device list does not include this device. Run "conveno devices reset", then pair it again.'
          : 'The relay holds no device list (the devices were reset). Run "conveno devices reset", then pair again.',
      );
    }
    const head = chainHead(relay);
    if (head.head !== p.head) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        `The relay's device list has head ${head.head.slice(0, 16)}, not ${p.head.slice(0, 16)}. Nothing was changed.`,
      );
    }
    this.conflict = undefined;
    this.state.setConflict(undefined);
    this.setChain(relay);
    const member = this.chainState?.members.has(this.identity.deviceId) ?? false;
    if (this.linkReady && this.listReceived) for (const d of this.online) this.greet(d);
    this.evaluate();
    return { list: head, member };
  }

  rename(p: IpcParams<"devices.rename">): IpcResult<"devices.rename"> {
    const name = sanitizeName(p.name);
    this.state.setDeviceName(name);
    return { name };
  }

  /**
   * Revoke a device: append the revocation, and once the relay has accepted it (which also cuts
   * the device off at the relay), tell the account service to end the device's sessions.
   */
  async revoke(p: IpcParams<"devices.revoke">): Promise<IpcResult<"devices.revoke">> {
    if (this.conflict) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        'The device list has a conflict. Run "conveno devices" to resolve it first.',
      );
    }
    const s = this.chainState;
    if (!this.chain || !s?.members.has(this.identity.deviceId)) {
      throw new ConvenoError(RpcErrorCode.NotFound, "This device has no device list yet.");
    }
    const byId = s.members.get(p.device);
    const byName = [...s.members.values()].filter((m) => m.name === p.device);
    if (!byId && byName.length > 1) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        `Several devices are named "${p.device}". Revoke by device id instead.`,
      );
    }
    const target = byId ?? byName[0];
    if (!target) {
      throw new ConvenoError(
        RpcErrorCode.NotFound,
        `No active device "${p.device}". Run "conveno devices" to list them.`,
      );
    }
    let next: ChainEntry[];
    try {
      next = appendRevoke(this.chain, this.identity, target.deviceId, this.ms());
    } catch (e) {
      throw new ConvenoError(RpcErrorCode.InvalidParams, (e as Error).message);
    }
    try {
      await this.publishList(next);
    } catch (e) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        `The relay did not accept the revocation: ${(e as Error).message} Nothing was changed.`,
      );
    }
    // The relay now refuses the device, and tells the account service to end its logins.
    this.remote.delete(target.deviceId);
    return { revoked: { deviceId: target.deviceId, name: target.name } };
  }

  /**
   * Forget this device's copy of the list after the owner reset the account's devices, or when
   * the relay's list no longer includes it. The device is then unpaired and can pair again.
   */
  reset(): IpcResult<"devices.reset"> {
    if (!this.conflict && !this.isRevoked()) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        "The device list has no conflict and this device is not revoked, so there is nothing to reset.",
      );
    }
    this.conflict = undefined;
    this.state.setConflict(undefined);
    this.state.setChain(undefined);
    this.loadChain(undefined);
    this.relayRevoked = false;
    this.remote.clear();
    this.disconnect();
    this.evaluate();
    return { reset: true };
  }

  /* ---- pairing ---- */

  private pairingActive(): boolean {
    const p = this.pairing;
    return !!p && p.state !== "done" && p.state !== "failed";
  }

  async pairStart(p: IpcParams<"devices.pair">): Promise<PairStatus> {
    if (this.isRevoked()) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        "This device was removed from the device list.",
      );
    }
    if (p.role === "join" && this.paired()) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        'This device is already paired. Run "conveno devices pair" here to add another device instead.',
      );
    }
    if (this.conflict) {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        'The device list has a conflict. Run "conveno devices" and resolve it first.',
      );
    }
    if (
      p.role === "invite" &&
      this.chainState &&
      !this.chainState.members.has(this.identity.deviceId)
    ) {
      throw new ConvenoError(RpcErrorCode.Conflict, "This device is not in its own device list.");
    }
    if (this.pairingActive()) this.failPairing("Replaced by a new pairing.");
    this.saveIdentity();
    const record = this.record();
    const pairing: Pairing = {
      id: newMessageId(),
      role: p.role,
      state: "waiting",
      localConfirmed: false,
      createdAt: this.ms(),
      wrongCodes: 0,
    };
    if (p.role === "join") {
      pairing.joiner = new JoinerPairing(this.identity, record);
      pairing.resend = { message: pairing.joiner.commit() };
    } else {
      pairing.inviter = new InviterPairing(this.identity, record);
    }
    this.pairing = pairing;
    await this.evaluate();
    if (this.connState === "logged_out" || this.connState === "not_pro") {
      const detail = this.detail ?? "Cannot pair now.";
      this.failPairing(detail, false);
      throw new ConvenoError(RpcErrorCode.PermissionRequired, detail);
    }
    const tick = setInterval(() => this.pairingTick(), this.pairResendMs);
    tick.unref();
    this.timers.push(tick);
    this.pairingTick();
    return this.pairStatus({ pairingId: pairing.id });
  }

  private pairingTick(): void {
    const p = this.pairing;
    if (!p || !this.pairingActive()) return;
    if (this.ms() - p.createdAt > PAIRING_TIMEOUT_MS) {
      this.failPairing("Pairing timed out. Start it again on both devices.");
      return;
    }
    if (p.resend) this.sendPair(p.resend.message, p.resend.to);
  }

  private sendPair(m: PairMessage, to?: DeviceId): void {
    if (!this.link || !this.linkReady) return;
    this.link.send({
      t: "pair",
      v: RELAY_FRAME_VERSION,
      fromDevice: this.identity.deviceId,
      ...(to ? { toDevice: to } : {}),
      data: encodePairMessage(m),
    });
  }

  private failPairing(error: string, notify = true): void {
    const p = this.pairing;
    if (!p) return;
    const pairingId = p.joiner?.pairingId ?? p.inviter?.pairingId;
    if (notify && p.peerDevice && pairingId) {
      this.sendPair({ type: "abort", pairingId, reason: error.slice(0, 200) }, p.peerDevice);
    }
    p.state = "failed";
    p.error = error;
    p.resend = undefined;
    this.evaluate();
  }

  private onPair(from: DeviceId, to: DeviceId | undefined, data: string): void {
    const p = this.pairing;
    if (!p) return;
    if (to !== undefined && to !== this.identity.deviceId) return;
    let m: PairMessage;
    try {
      m = decodePairMessage(data);
    } catch {
      return;
    }
    if (m.type === "abort") {
      if (from === p.peerDevice && p.state !== "done")
        this.failPairing(`The other device stopped: ${m.reason}`, false);
      return;
    }
    try {
      if (p.inviter) this.onPairAsInviter(p, p.inviter, from, m);
      else if (p.joiner) this.onPairAsJoiner(p, p.joiner, from, m);
    } catch (e) {
      if (p.state === "done") return;
      this.failPairing(e instanceof CryptoError ? e.message : "Pairing failed.");
    }
  }

  private onPairAsInviter(p: Pairing, inv: InviterPairing, from: DeviceId, m: PairMessage): void {
    if (m.type === "commit") {
      // A candidate is a device that is connected now and not in the list, active or revoked.
      const known =
        this.chainState?.members.has(from) || this.chainState?.revoked.has(from) || false;
      if (known || !this.online.has(from)) return;
      if (inv.pairingId === undefined && p.state === "waiting") {
        p.offer = inv.onCommit(m);
        p.peerDevice = from;
        this.sendPair(p.offer, from);
      } else if (m.pairingId === inv.pairingId && from === p.peerDevice && p.offer) {
        this.sendPair(p.offer, from);
      }
      return;
    }
    if (from !== p.peerDevice || m.pairingId !== inv.pairingId) return;
    if (m.type === "reveal") {
      const key = JSON.stringify(m);
      if (p.lastReveal === key) return;
      inv.onReveal(m);
      p.lastReveal = key;
      if (p.state === "waiting") p.state = "confirm";
    } else if (m.type === "confirm") {
      if (p.state === "done" && p.welcome) {
        this.sendPair(p.welcome, from);
        return;
      }
      if (inv.joinerHasConfirmed) return;
      inv.onConfirm(m);
      if (p.localConfirmed) void this.finishInvite(p, inv);
    }
  }

  private onPairAsJoiner(p: Pairing, j: JoinerPairing, from: DeviceId, m: PairMessage): void {
    if (m.pairingId !== j.pairingId) return;
    if (m.type === "offer") {
      if (p.peerDevice !== undefined) return;
      const reveal = j.onOffer(m);
      p.peerDevice = from;
      p.state = "confirm";
      p.resend = { to: from, message: reveal };
      this.sendPair(reveal, from);
    } else if (m.type === "welcome" && from === p.peerDevice && p.localConfirmed) {
      if (p.state === "done") return;
      const { chain } = j.onWelcome(m);
      // The inviter sends the welcome only after the relay accepted the list, and the relay sends
      // the list to every connection before it forwards the welcome. Take the relay's version, and
      // only if the welcome's list is part of it.
      const relay = this.relayChain;
      const { head, length } = chainHead(chain);
      let adopt: ChainEntry[] | undefined;
      if (relay) {
        if (headMatches(relay, head, length)) adopt = relay;
      } else if (this.relayHead?.head === head && this.relayHead.length === length) {
        adopt = chain;
      }
      if (!adopt) {
        this.failPairing("The relay does not hold the device list the other device sent.");
        return;
      }
      if (!verifyChain(adopt).members.has(this.identity.deviceId)) {
        this.failPairing("The relay's device list does not include this device.");
        return;
      }
      this.setChain(adopt);
      p.state = "done";
      p.resend = undefined;
      this.evaluate();
      for (const d of this.online) this.greet(d);
    }
  }

  /**
   * Both owners typed the right codes: add the joiner to the list, and once the relay has
   * accepted the new list, send the joiner its welcome.
   */
  private async finishInvite(p: Pairing, inv: InviterPairing): Promise<void> {
    if (p.finishing || p.state === "done") return;
    p.finishing = true;
    p.state = "waiting_peer";
    try {
      const { chain, message } = inv.welcome(this.chain, this.ms());
      await this.publishList(chain);
      p.welcome = message;
      p.state = "done";
      p.resend = undefined;
      if (p.peerDevice) this.sendPair(message, p.peerDevice);
      if (p.peerDevice && this.online.has(p.peerDevice)) this.publishTo(p.peerDevice);
      this.evaluate();
    } catch (e) {
      this.failPairing(
        e instanceof CryptoError
          ? e.message
          : `The relay did not accept the new device list: ${(e as Error).message}`,
      );
    } finally {
      p.finishing = false;
    }
  }

  pairStatus(q: IpcParams<"devices.pairStatus">): PairStatus {
    const p = this.pairing;
    if (!p || p.id !== q.pairingId) {
      throw new ConvenoError(RpcErrorCode.NotFound, "No pairing with that id. Start one again.");
    }
    const flow = p.inviter ?? p.joiner;
    const out: PairStatus = { pairingId: p.id, role: p.role, state: p.state };
    const sas = flow?.sas;
    if (sas !== undefined && p.state !== "failed") out.sas = sas;
    const peer = flow?.peer;
    if (peer) {
      out.peer = { deviceId: peer.deviceId, name: peer.name, fingerprint: deviceFingerprint(peer) };
    }
    if (p.error !== undefined) out.error = p.error;
    if (p.state === "waiting" && this.connState !== "connected") {
      out.error = this.detail ?? "Connecting to the relay.";
    }
    return out;
  }

  pairConfirm(q: IpcParams<"devices.pairConfirm">): PairStatus {
    const p = this.pairing;
    if (!p || p.id !== q.pairingId) {
      throw new ConvenoError(RpcErrorCode.NotFound, "No pairing with that id. Start one again.");
    }
    if (p.state !== "confirm") {
      throw new ConvenoError(
        RpcErrorCode.Conflict,
        `The pairing is "${p.state}", not waiting for a confirmation.`,
      );
    }
    if (!q.accept) {
      this.failPairing("The owner stopped the pairing.");
      return this.pairStatus(q);
    }
    // The owner typed the code the other device shows; it must be the one this transcript gives.
    const expected = (p.inviter ?? p.joiner)?.peerSas;
    if (!expected || q.code === undefined || !sasMatches(expected, q.code)) {
      p.wrongCodes++;
      if (p.wrongCodes >= PAIR_CODE_ATTEMPTS) {
        this.failPairing(
          "The code did not match the other device's. Someone may be in between: do not retry on this network until you know why.",
        );
        return this.pairStatus(q);
      }
      const left = PAIR_CODE_ATTEMPTS - p.wrongCodes;
      return {
        ...this.pairStatus(q),
        error: `That is not the code the other device shows. ${left} ${left === 1 ? "try" : "tries"} left.`,
      };
    }
    p.localConfirmed = true;
    if (p.inviter) {
      if (p.inviter.joinerHasConfirmed) void this.finishInvite(p, p.inviter);
      else p.state = "waiting_peer";
    } else if (p.joiner && p.peerDevice) {
      const confirm = p.joiner.confirm();
      p.state = "waiting_peer";
      p.resend = { to: p.peerDevice, message: confirm };
      this.sendPair(confirm, p.peerDevice);
    }
    return this.pairStatus(q);
  }
}
