import {
  type ChainEntry,
  chainHead,
  type DeviceIdentity,
  generateIdentity,
  isExtension,
  verifyChain,
} from "@conveno/crypto";
import { type DeviceId, meetsMinVersion, newDeviceId, type RelayFrame } from "@conveno/protocol";
import type { ConnectionOptions } from "./connection.js";
import type { RelayLink } from "./hub.js";
import { type IdentityFileOptions, loadIdentity, saveNewIdentity } from "./state.js";

/** The identity at `path`, made and saved first when there is none: what the hub does at start. */
export function loadOrCreateIdentity(path: string, o: IdentityFileOptions = {}): DeviceIdentity {
  const found = loadIdentity(path, o);
  if (found) return found;
  const id = generateIdentity(newDeviceId());
  saveNewIdentity(path, id, o);
  return id;
}

/** A test access token: unsigned, with the claims the relay reads. */
export function testToken(claims: Record<string, unknown>): string {
  return `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2ln`;
}

const claim = (token: string, name: string): unknown => {
  try {
    return (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as never)[
      name
    ];
  } catch {
    return undefined;
  }
};

/**
 * An in-memory stand-in for the relay, with the rules of the Durable Object: it checks the
 * token's `did` against the device, keeps the account's device list and stores only strict
 * extensions of it from an active member, sends the list after `ready` (before the queue) and
 * to everyone when it changes, cuts off and refuses revoked devices, carries envelopes only
 * between members (with an offline queue until acked), and forwards pairing frames. Frames are
 * delivered asynchronously and serialised through JSON, as over a socket. It records every frame
 * it carried so tests can check that no plaintext crossed it.
 */
export class FakeRelay {
  readonly links = new Map<DeviceId, FakeLink>();
  readonly queue = new Map<DeviceId, RelayFrame[]>();
  readonly carried: string[] = [];
  /** Ids of the envelopes devices acknowledged. */
  readonly acked: string[] = [];
  /** The stored device list. */
  list?: ChainEntry[];
  /** When set, called for every frame; return a frame to deliver instead, or null to drop it. */
  tamper?: (f: RelayFrame) => RelayFrame | null;
  /** A lying relay: the list it shows each device. Default: the stored one. */
  listFor?: (deviceId: DeviceId) => ChainEntry[] | undefined;
  /** Devices whose revocation the relay reported to the account service, in order. */
  readonly accountRevoked: DeviceId[] = [];
  /** Like the relay's MIN_CLIENT_VERSION: older clients get `upgrade_required`. */
  minClientVersion?: string;
  /** Devices the relay has let in, which count against the plan's device limit. */
  readonly bound = new Set<DeviceId>();
  /** When each device last connected, as a counter: the most recently used keep a plan's places. */
  readonly used = new Map<DeviceId, number>();
  useCount = 0;
  /** How many of the next list frames the relay answers with an `internal` error and drops. */
  failLists = 0;
  /** An error code every connection attempt is refused with. */
  refuse?: string;
  /** Connection attempts, by device. */
  readonly attempts = new Map<DeviceId, number>();

  connect = (o: ConnectionOptions): RelayLink => new FakeLink(this, o);

  /** Verified lists by head: a list is checked once, not on every frame. */
  private readonly verified = new Map<string, ReturnType<typeof verifyChain>>();

  private verify(chain: ChainEntry[]): ReturnType<typeof verifyChain> {
    const key = chainHead(chain).head;
    let v = this.verified.get(key);
    if (!v) {
      v = verifyChain(chain);
      this.verified.set(key, v);
    }
    return v;
  }

  private state() {
    return this.list ? this.verify(this.list) : undefined;
  }

  members(): Set<string> {
    return new Set(this.state()?.members.keys() ?? []);
  }

  /** A member of the stored list, or any device while there is none. */
  seesAccount(deviceId: DeviceId): boolean {
    const m = this.members();
    return m.size === 0 || m.has(deviceId);
  }

  isRevoked(deviceId: DeviceId): boolean {
    return this.state()?.revoked.has(deviceId) ?? false;
  }

  deliver(to: DeviceId, f: RelayFrame): void {
    const text = JSON.stringify(f);
    this.carried.push(text);
    const link = this.links.get(to);
    if (!link) return;
    setImmediate(() => link.receive(JSON.parse(text) as RelayFrame));
  }

  /** The whole list for a member; for anyone else only its head and length. */
  listFrame(to: DeviceId): RelayFrame {
    const chain = this.listFor ? this.listFor(to) : this.list;
    if (!chain?.length) return { t: "list", v: 1, chain: [] };
    const members = this.verify(chain).members;
    if (members.has(to)) return { t: "list", v: 1, chain };
    const online = [...this.links.keys()].filter((d) => members.has(d)).length;
    return { t: "list", v: 1, chain: [], ...chainHead(chain), online };
  }

  /** The owner's "reset devices": the list and the queues are gone. */
  reset(): void {
    this.list = undefined;
    this.queue.clear();
    for (const d of this.links.keys()) this.deliver(d, this.listFrame(d));
  }

  private error(to: DeviceId, code: string, message: string, reason?: string): void {
    this.deliver(to, { t: "error", code, message, ...(reason ? { reason } : {}) } as RelayFrame);
  }

  /** The head and online count of a list change for devices outside the list. */
  tellOutsiders(): void {
    for (const d of this.links.keys()) {
      if (!this.members().has(d) && this.list) this.deliver(d, this.listFrame(d));
    }
  }

  private publish(from: DeviceId, chain: unknown[]): void {
    let next: ReturnType<typeof verifyChain>;
    try {
      next = verifyChain(chain);
    } catch {
      return void this.error(from, "list_rejected", "The device list does not verify.");
    }
    const stored = this.state();
    if (this.list && stored) {
      if (!stored.members.has(from)) {
        return void this.error(from, "list_rejected", "Only an active member can change the list.");
      }
      if (!isExtension(this.list, chain as ChainEntry[])) {
        return void this.error(
          from,
          "list_rejected",
          "The device list does not extend the stored one.",
        );
      }
    } else if (!next.members.has(from)) {
      return void this.error(from, "list_rejected", "The first list must include its publisher.");
    }
    this.store(chain as ChainEntry[], next, stored);
  }

  /** A new device asks to be added with an entry a web approval signed. */
  private join(from: FakeLink, entry: Record<string, unknown>): void {
    const stored = this.state();
    const e = entry as unknown as ChainEntry;
    if (
      !this.list ||
      !stored ||
      stored.members.has(from.deviceId) ||
      this.isRevoked(from.deviceId)
    ) {
      return void this.error(from.deviceId, "list_rejected", "Not allowed to join.", "not_allowed");
    }
    if (e.seq !== this.list.length || e.prev !== chainHead(this.list).head) {
      return void this.error(from.deviceId, "list_rejected", "The list moved on.", "stale");
    }
    if (e.device?.deviceId !== from.deviceId) {
      return void this.error(from.deviceId, "list_rejected", "Not allowed to join.", "not_allowed");
    }
    const chain = [...this.list, e];
    let next: ReturnType<typeof verifyChain>;
    try {
      next = verifyChain(chain);
    } catch {
      return void this.error(
        from.deviceId,
        "list_rejected",
        "The entry does not verify.",
        "invalid",
      );
    }
    this.store(chain, next, stored);
  }

  private store(
    chain: ChainEntry[],
    next: ReturnType<typeof verifyChain>,
    stored: ReturnType<typeof verifyChain> | undefined,
  ): void {
    const before = new Set(stored?.revoked.keys() ?? []);
    const wereMembers = stored ? new Set(stored.members.keys()) : undefined;
    this.list = chain;
    for (const id of next.revoked.keys()) {
      if (before.has(id)) continue;
      const d = id as DeviceId;
      this.accountRevoked.push(d);
      this.queue.delete(d);
      for (const [to, q] of this.queue) {
        this.queue.set(
          to,
          q.filter((e) => !(e.t === "envelope" && e.fromDevice === d)),
        );
      }
      const link = this.links.get(d);
      if (link) setImmediate(() => link.kick("device_revoked"));
    }
    for (const d of this.links.keys()) if (!next.revoked.has(d)) this.deliver(d, this.listFrame(d));
    // A device that just joined the list is told who is online.
    if (wereMembers) {
      for (const id of next.members.keys()) {
        const d = id as DeviceId;
        if (wereMembers.has(id) || !this.links.has(d)) continue;
        for (const other of this.links.keys()) {
          if (other !== d) this.deliver(d, { t: "presence", v: 1, deviceId: other, online: true });
        }
      }
    }
  }

  route(from: FakeLink, f: RelayFrame): void {
    const g = this.tamper ? this.tamper(f) : f;
    if (!g) return;
    if (g.t === "envelope") {
      const members = this.members();
      if (
        !members.has(g.fromDevice) ||
        !members.has(g.toDevice) ||
        g.fromDevice !== from.deviceId
      ) {
        return void this.error(
          from.deviceId,
          "not_member",
          "Not an active member of the device list.",
        );
      }
      // An ephemeral envelope goes to a connected recipient only: not queued, never acked.
      if (!g.eph) {
        const q = this.queue.get(g.toDevice) ?? [];
        q.push(g);
        this.queue.set(g.toDevice, q);
      }
      this.deliver(g.toDevice, g);
    } else if (g.t === "ack") {
      this.acked.push(g.id);
      const q = this.queue.get(from.deviceId) ?? [];
      this.queue.set(
        from.deviceId,
        q.filter((e) => !(e.t === "envelope" && e.id === g.id)),
      );
    } else if (g.t === "list") {
      if (this.failLists > 0) {
        this.failLists--;
        return void this.error(from.deviceId, "internal", "The relay could not handle this frame.");
      }
      this.publish(from.deviceId, g.chain);
    } else if (g.t === "join") {
      this.join(from, g.entry);
    } else if (g.t === "pair") {
      if (g.toDevice) return void this.deliver(g.toDevice, g);
      // A broadcast is a pairing candidate looking for an inviter: from a device outside the
      // list, to the list's members (to everyone while there is no list).
      const members = this.members();
      if (members.size && members.has(from.deviceId)) return;
      for (const d of this.links.keys()) {
        if (d === from.deviceId || (members.size && !members.has(d))) continue;
        this.deliver(d, g);
        // Like the relay: a device that asks to link learns which linked computers are connected.
        if (members.has(d))
          this.deliver(from.deviceId, { t: "presence", v: 1, deviceId: d, online: true });
      }
    } else {
      this.error(from.deviceId, "bad_frame", "Unknown frame.");
    }
  }
}

class FakeLink implements RelayLink {
  readonly deviceId: DeviceId;
  private up = false;

  constructor(
    private readonly relay: FakeRelay,
    private readonly o: ConnectionOptions,
  ) {
    this.deviceId = o.identity.deviceId;
  }

  start(): void {
    this.relay.attempts.set(this.deviceId, (this.relay.attempts.get(this.deviceId) ?? 0) + 1);
    setImmediate(() => {
      const min = this.relay.minClientVersion;
      if (min && !meetsMinVersion(this.o.client?.version, min)) {
        return void this.o.events.down(
          `This relay needs Conveno ${min} or newer.`,
          "upgrade_required",
          min,
        );
      }
      if (this.relay.refuse) return void this.o.events.down(this.relay.refuse, this.relay.refuse);
      const did = claim(this.o.token, "did");
      if (did === undefined) return void this.o.events.down("unauthorized", "unauthorized");
      if (did !== this.deviceId)
        return void this.o.events.down("device_mismatch", "device_mismatch");
      if (this.relay.isRevoked(this.deviceId)) {
        return void this.o.events.down("device_revoked", "device_revoked");
      }
      // Like the relay: a new device past the plan's limit (`mdv`, else 2 for free, 64 for pro).
      const mdv = claim(this.o.token, "mdv");
      const max = typeof mdv === "number" ? mdv : claim(this.o.token, "plan") === "pro" ? 64 : 2;
      if (!this.relay.bound.has(this.deviceId)) {
        const active = [...this.relay.bound].filter((d) => !this.relay.isRevoked(d)).length;
        if (active >= max && max < 64) {
          return void this.o.events.down("device limit", "device_limit", undefined, max);
        }
        this.relay.bound.add(this.deviceId);
      } else {
        // Over the limit (Pro ended): only the `max` most recently used connect; ties go to the
        // earlier-linked.
        const active = [...this.relay.bound].filter((d) => !this.relay.isRevoked(d));
        const order = active
          .map((d, i) => ({ d, i }))
          .sort(
            (x, y) =>
              (this.relay.used.get(y.d) ?? 0) - (this.relay.used.get(x.d) ?? 0) || x.i - y.i,
          )
          .map((x) => x.d);
        if (active.length > max && !order.slice(0, max).includes(this.deviceId)) {
          return void this.o.events.down("device limit", "device_limit", undefined, max);
        }
      }
      this.relay.used.set(this.deviceId, ++this.relay.useCount);
      const online = [...this.relay.links.keys()];
      this.relay.links.set(this.deviceId, this);
      this.up = true;
      // Like the relay: who is online is told only to members, or to all while there is no list.
      this.o.events.ready(this.relay.seesAccount(this.deviceId) ? online : []);
      for (const d of online) {
        if (!this.relay.seesAccount(d)) continue;
        this.relay.deliver(d, { t: "presence", v: 1, deviceId: this.deviceId, online: true });
      }
      this.relay.deliver(this.deviceId, this.relay.listFrame(this.deviceId));
      this.relay.tellOutsiders();
      for (const f of this.relay.queue.get(this.deviceId) ?? [])
        this.relay.deliver(this.deviceId, f);
    });
  }

  stop(): void {
    if (!this.up) return;
    this.up = false;
    // A newer connection of the same device (a token rotation) has replaced this one.
    if (this.relay.links.get(this.deviceId) !== this) return;
    this.relay.links.delete(this.deviceId);
    for (const d of this.relay.links.keys()) {
      if (!this.relay.seesAccount(d)) continue;
      this.relay.deliver(d, { t: "presence", v: 1, deviceId: this.deviceId, online: false });
    }
    this.relay.tellOutsiders();
  }

  send(frame: RelayFrame): boolean {
    if (!this.up) return false;
    this.relay.route(this, JSON.parse(JSON.stringify(frame)) as RelayFrame);
    return true;
  }

  /** The relay closes this connection with an error frame. */
  kick(code: string): void {
    if (!this.up) return;
    this.o.events.frame({ t: "error", code, message: code } as RelayFrame);
    this.stop();
    this.o.events.down(code);
  }

  receive(f: RelayFrame): void {
    if (this.up) this.o.events.frame(f);
  }
}
