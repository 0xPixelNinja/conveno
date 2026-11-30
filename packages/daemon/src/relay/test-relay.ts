import { type ChainEntry, isExtension, verifyChain } from "@conveno/crypto";
import type { DeviceId, RelayFrame } from "@conveno/protocol";
import type { ConnectionOptions } from "./connection.js";
import type { RelayLink } from "./hub.js";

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
  /** The stored device list. */
  list?: ChainEntry[];
  /** When set, called for every frame; return a frame to deliver instead, or null to drop it. */
  tamper?: (f: RelayFrame) => RelayFrame | null;
  /** A lying relay: the list it shows each device. Default: the stored one. */
  listFor?: (deviceId: DeviceId) => ChainEntry[] | undefined;

  connect = (o: ConnectionOptions): RelayLink => new FakeLink(this, o);

  private state() {
    return this.list ? verifyChain(this.list) : undefined;
  }

  members(): Set<string> {
    return new Set(this.state()?.members.keys() ?? []);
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

  listFrame(to: DeviceId): RelayFrame {
    const chain = this.listFor ? this.listFor(to) : this.list;
    return { t: "list", v: 1, chain: chain ?? [] };
  }

  private error(to: DeviceId, code: string, message: string): void {
    this.deliver(to, { t: "error", code, message } as RelayFrame);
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
    const before = new Set(stored?.revoked.keys() ?? []);
    this.list = chain as ChainEntry[];
    for (const id of next.revoked.keys()) {
      if (before.has(id)) continue;
      const d = id as DeviceId;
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
      const q = this.queue.get(g.toDevice) ?? [];
      q.push(g);
      this.queue.set(g.toDevice, q);
      this.deliver(g.toDevice, g);
    } else if (g.t === "ack") {
      const q = this.queue.get(from.deviceId) ?? [];
      this.queue.set(
        from.deviceId,
        q.filter((e) => !(e.t === "envelope" && e.id === g.id)),
      );
    } else if (g.t === "list") {
      this.publish(from.deviceId, g.chain);
    } else if (g.t === "pair") {
      if (g.toDevice) this.deliver(g.toDevice, g);
      else for (const d of this.links.keys()) if (d !== from.deviceId) this.deliver(d, g);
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
    setImmediate(() => {
      const did = claim(this.o.token, "did");
      if (did === undefined) return void this.o.events.down("unauthorized", "unauthorized");
      if (did !== this.deviceId)
        return void this.o.events.down("device_mismatch", "device_mismatch");
      if (this.relay.isRevoked(this.deviceId)) {
        return void this.o.events.down("device_revoked", "device_revoked");
      }
      const online = [...this.relay.links.keys()];
      this.relay.links.set(this.deviceId, this);
      this.up = true;
      this.o.events.ready(online);
      for (const d of online) {
        this.relay.deliver(d, { t: "presence", v: 1, deviceId: this.deviceId, online: true });
      }
      this.relay.deliver(this.deviceId, this.relay.listFrame(this.deviceId));
      for (const f of this.relay.queue.get(this.deviceId) ?? [])
        this.relay.deliver(this.deviceId, f);
    });
  }

  stop(): void {
    if (!this.up) return;
    this.up = false;
    this.relay.links.delete(this.deviceId);
    for (const d of this.relay.links.keys()) {
      this.relay.deliver(d, { t: "presence", v: 1, deviceId: this.deviceId, online: false });
    }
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
