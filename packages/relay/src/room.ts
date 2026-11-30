import {
  type ChainEntry,
  chainHead,
  isExtension,
  toBase64,
  verifyChain,
  verifyRelayHello,
} from "@conveno/crypto";
import {
  type DeviceId,
  parseRelayFrame,
  RELAY_FRAME_VERSION,
  RELAY_MAX_DEVICES,
  type RelayEnvelope,
  type RelayErrorCode,
  type RelayFrame,
  type RelayHello,
  type RelayList,
  type RelayPair,
} from "@conveno/protocol";
import { LIMITS, TokenBucket } from "./limits.js";

/** Header the Worker sets after verifying the access token. Never taken from a client. */
export const ACCOUNT_HEADER = "X-Conveno-Account";
/** The access token's `did` claim, also set by the Worker. */
export const DEVICE_HEADER = "X-Conveno-Device";
/** The access token's `exp` in Unix ms, also set by the Worker. */
export const EXPIRY_HEADER = "X-Conveno-Token-Expires";

/** `exp` is when the connection's access token expires; the connection is closed then. */
type Attachment =
  | { state: "pending"; nonce: string; since: number; exp: number; did: string }
  | { state: "ready"; deviceId: DeviceId; since: number; exp: number };

/** What the room keeps of the stored device list besides the list itself. */
interface ListState {
  members: string[];
  revoked: string[];
  head: string;
  length: number;
}

/**
 * One Durable Object per account. It holds the account's device WebSockets (with the WebSocket
 * Hibernation API, so idle connections cost nothing), binds each device id to the first Ed25519
 * key that proved it, keeps the account's signed device list, and routes envelopes between the
 * list's members with an offline queue.
 *
 * The device list is linear: the room stores one version and accepts a new one only if it
 * verifies and strictly extends the stored one (the first version pins the genesis device). Two
 * conflicting versions can therefore never both be published. Revocation is enforced here: a
 * device the stored list revokes is disconnected, its queue is dropped, and it cannot connect
 * again, and the Worker only lets a token in for the device id its account session is bound to.
 *
 * What it stores: the device list (public keys and signatures), device ids with their public
 * signing key and last-seen time, and queued envelopes (opaque ciphertext with sender, recipient,
 * size and enqueue time) until they are acknowledged or expire. It stores no IP addresses and
 * logs nothing.
 *
 * https://developers.cloudflare.com/durable-objects/best-practices/websockets/
 */
export class AccountRoom implements DurableObject {
  private readonly sql: SqlStorage;
  private readonly buckets = new Map<string, TokenBucket>();
  private listCache?: { chain: ChainEntry[]; state: ListState; members: Set<string> } | null;

  constructor(
    private readonly ctx: DurableObjectState,
    _env: unknown,
  ) {
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        signing_key TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS queue (
        id TEXT PRIMARY KEY,
        to_device TEXT NOT NULL,
        from_device TEXT NOT NULL,
        size INTEGER NOT NULL,
        enqueued_at INTEGER NOT NULL,
        frame TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS queue_to ON queue (to_device, enqueued_at);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }
    const exp = Number(req.headers.get(EXPIRY_HEADER));
    const did = req.headers.get(DEVICE_HEADER);
    if (!req.headers.get(ACCOUNT_HEADER) || !did || !Number.isFinite(exp)) {
      return new Response("Forbidden", { status: 403 });
    }
    const pending = this.ctx.getWebSockets().filter((w) => attachment(w)?.state === "pending");
    if (pending.length >= LIMITS.maxPendingConnections) {
      return new Response("Too many connections.", { status: 429 });
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    const nonce = toBase64(crypto.getRandomValues(new Uint8Array(32)));
    server.serializeAttachment({
      state: "pending",
      nonce,
      since: Date.now(),
      exp,
      did,
    } satisfies Attachment);
    send(server, { t: "challenge", v: RELAY_FRAME_VERSION, nonce });
    await this.scheduleAlarm(Math.min(Date.now() + LIMITS.helloTimeoutMs, exp + 1_000));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const att = attachment(ws);
    if (!att) return void ws.close(1011, "lost state");
    if (typeof raw !== "string") return this.reject(ws, att, "bad_frame", "Frames are JSON text.");
    if (raw.length > LIMITS.maxFrameChars) {
      return this.reject(ws, att, "too_large", "The frame is too large.");
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return this.reject(ws, att, "bad_frame", "The frame is not valid JSON.");
    }
    const parsed = parseRelayFrame(json);
    if (!parsed.ok)
      return this.reject(ws, att, "bad_frame", "The frame does not match the protocol.");
    const frame = parsed.value;
    if (Date.now() >= att.exp) return this.expire(ws);

    if (att.state === "pending") {
      if (frame.t !== "hello") return this.reject(ws, att, "not_ready", "Send hello first.");
      return this.hello(ws, att, frame);
    }
    if (!this.bucket(att.deviceId).take(Date.now())) {
      return void send(ws, err("rate_limited", "Too many frames. Slow down."));
    }
    switch (frame.t) {
      case "envelope":
        return this.envelope(ws, att.deviceId, frame, raw.length);
      case "ack":
        this.sql.exec("DELETE FROM queue WHERE id = ? AND to_device = ?", frame.id, att.deviceId);
        return;
      case "pair":
        return this.pair(ws, att.deviceId, frame);
      case "list":
        return this.publish(ws, att.deviceId, frame);
      default:
        return void send(ws, err("bad_frame", `A device cannot send "${frame.t}" frames.`));
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.departed(ws);
    // Complete the closing handshake (needed before the web_socket_auto_reply_to_close flag).
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "closed");
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.departed(ws);
  }

  /**
   * Expire queued envelopes, drop the queues of idle devices, close connections that never said
   * hello, and close connections whose access token expired (the device reconnects with a fresh
   * one, so a plan change or a revoked login takes effect within the token lifetime).
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    this.sql.exec("DELETE FROM queue WHERE enqueued_at < ?", now - LIMITS.queueTtlMs);
    this.pruneIdle(now);
    let nextExp = Number.POSITIVE_INFINITY;
    for (const ws of this.ctx.getWebSockets()) {
      const a = attachment(ws);
      if (!a) continue;
      if (now >= a.exp) {
        this.expire(ws);
        continue;
      }
      if (a.state === "pending" && now - a.since >= LIMITS.helloTimeoutMs) {
        ws.close(1008, "hello timeout");
        continue;
      }
      nextExp = Math.min(nextExp, a.state === "pending" ? a.since + LIMITS.helloTimeoutMs : a.exp);
    }
    if (Number.isFinite(nextExp)) await this.scheduleAlarm(nextExp + 1_000);
    const oldest = this.sql
      .exec<{ t: number | null }>("SELECT MIN(enqueued_at) AS t FROM queue")
      .one().t;
    if (oldest !== null) await this.scheduleAlarm(oldest + LIMITS.queueTtlMs + 1_000);
  }

  /* ---- the device list ---- */

  private list(): { chain: ChainEntry[]; state: ListState; members: Set<string> } | null {
    if (this.listCache !== undefined) return this.listCache;
    const rows = this.sql
      .exec<{ key: string; value: string }>(
        "SELECT key, value FROM kv WHERE key IN ('list', 'list_state')",
      )
      .toArray();
    const raw = rows.find((r) => r.key === "list")?.value;
    const st = rows.find((r) => r.key === "list_state")?.value;
    if (!raw || !st) {
      this.listCache = null;
      return null;
    }
    const state = JSON.parse(st) as ListState;
    this.listCache = {
      chain: JSON.parse(raw) as ChainEntry[],
      state,
      members: new Set(state.members),
    };
    return this.listCache;
  }

  private isMember(deviceId: string): boolean {
    return this.list()?.members.has(deviceId) ?? false;
  }

  private isRevoked(deviceId: string): boolean {
    return this.list()?.state.revoked.includes(deviceId) ?? false;
  }

  /**
   * A device publishes a new version of the list. It is stored only if it verifies, strictly
   * extends the stored version, and comes from an active member (of the stored version, or of the
   * first version). Everyone connected then gets it; devices it revokes are cut off.
   */
  private publish(ws: WebSocket, from: DeviceId, frame: RelayList): void {
    const refuse = (why: string) => send(ws, err("list_rejected", why));
    let next: ReturnType<typeof verifyChain>;
    try {
      next = verifyChain(frame.chain);
    } catch {
      return void refuse("The device list does not verify.");
    }
    const chain = frame.chain as ChainEntry[];
    const stored = this.list();
    if (stored) {
      if (!stored.members.has(from)) {
        return void refuse("Only an active member of the stored device list can change it.");
      }
      if (!isExtension(stored.chain, chain)) {
        return void refuse("The device list does not extend the one the relay holds.");
      }
    } else if (!next.members.has(from)) {
      return void refuse("The first device list must include the device that publishes it.");
    }
    const state: ListState = {
      members: [...next.members.keys()],
      revoked: [...next.revoked.keys()],
      ...chainHead(chain),
    };
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('list', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(chain),
    );
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('list_state', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(state),
    );
    const before = new Set(stored?.state.revoked ?? []);
    this.listCache = { chain, state, members: new Set(state.members) };
    for (const id of state.revoked) if (!before.has(id)) this.cutOff(id);
    this.broadcastList();
  }

  /** A revoked device: drop what it queued and what waits for it, and close its connections. */
  private cutOff(deviceId: string): void {
    this.sql.exec("DELETE FROM queue WHERE to_device = ? OR from_device = ?", deviceId, deviceId);
    for (const r of this.socketsOf(deviceId)) {
      send(r, err("device_revoked", "The device list revokes this device."));
      r.close(1008, "device revoked");
    }
  }

  private listFrame(): string {
    return JSON.stringify({
      t: "list",
      v: RELAY_FRAME_VERSION,
      chain: this.list()?.chain ?? [],
    } satisfies RelayFrame);
  }

  private broadcastList(): void {
    const text = this.listFrame();
    for (const w of this.ctx.getWebSockets()) {
      if (attachment(w)?.state === "ready") safeSend(w, text);
    }
  }

  /* ---- frames ---- */

  private hello(ws: WebSocket, att: Attachment & { state: "pending" }, hello: RelayHello): void {
    if (!verifyRelayHello(hello, att.nonce)) {
      send(ws, err("bad_hello", "The hello signature is not valid."));
      return void ws.close(1008, "bad hello");
    }
    if (hello.deviceId !== att.did) {
      send(ws, err("device_mismatch", "This login belongs to another device id."));
      return void ws.close(1008, "device mismatch");
    }
    if (this.isRevoked(hello.deviceId)) {
      send(ws, err("device_revoked", "The device list revokes this device."));
      return void ws.close(1008, "device revoked");
    }
    const now = Date.now();
    const known = this.sql
      .exec<{ signing_key: string }>(
        "SELECT signing_key FROM devices WHERE device_id = ?",
        hello.deviceId,
      )
      .toArray()[0];
    if (known && known.signing_key !== hello.signingKey) {
      send(ws, err("device_key_mismatch", "This device id is bound to a different key."));
      return void ws.close(1008, "device key mismatch");
    }
    if (!known) {
      // A new device takes a place: idle ones give theirs up (and their queues) first.
      this.pruneIdle(now);
      if (this.activeDeviceCount(now) >= LIMITS.maxDevices) {
        send(
          ws,
          err("too_many_devices", `An account can connect at most ${LIMITS.maxDevices} devices.`),
        );
        return void ws.close(1008, "too many devices");
      }
      this.sql.exec(
        "INSERT INTO devices (device_id, signing_key, first_seen, last_seen) VALUES (?, ?, ?, ?)",
        hello.deviceId,
        hello.signingKey,
        now,
        now,
      );
    } else {
      this.sql.exec("UPDATE devices SET last_seen = ? WHERE device_id = ?", now, hello.deviceId);
    }
    // A device has one connection: a new one replaces the old.
    for (const other of this.socketsOf(hello.deviceId)) other.close(1000, "replaced");
    ws.serializeAttachment({
      state: "ready",
      deviceId: hello.deviceId,
      since: now,
      exp: att.exp,
    } satisfies Attachment);
    const online = [...this.onlineDevices()].filter((d) => d !== hello.deviceId);
    send(ws, {
      t: "ready",
      v: RELAY_FRAME_VERSION,
      deviceId: hello.deviceId,
      online: online.slice(0, RELAY_MAX_DEVICES),
    });
    // The current list comes before anything queued, so a device always checks envelopes against
    // the latest list.
    safeSend(ws, this.listFrame());
    this.broadcast(hello.deviceId, {
      t: "presence",
      v: RELAY_FRAME_VERSION,
      deviceId: hello.deviceId,
      online: true,
    });
    this.flush(ws, hello.deviceId);
  }

  /**
   * Bound devices that take a place: not revoked and seen within `deviceIdleMs`. Idle bindings
   * stay (with their key) but do not count.
   */
  private activeDeviceCount(now: number): number {
    const rows = this.sql
      .exec<{ device_id: string }>(
        "SELECT device_id FROM devices WHERE last_seen >= ?",
        now - LIMITS.deviceIdleMs,
      )
      .toArray();
    return rows.filter((r) => !this.isRevoked(r.device_id)).length;
  }

  private envelope(ws: WebSocket, from: string, env: RelayEnvelope, size: number): void {
    if (env.fromDevice !== from) {
      return void send(ws, err("wrong_sender", "fromDevice must be this connection's device."));
    }
    if (env.toDevice === from) return void send(ws, err("unknown_device", "Cannot send to self."));
    if (!this.isMember(from) || !this.isMember(env.toDevice)) {
      return void send(
        ws,
        err("not_member", "Sender and recipient must be active members of the device list."),
      );
    }
    const q = this.sql
      .exec<{ n: number; bytes: number | null }>(
        "SELECT COUNT(*) AS n, SUM(size) AS bytes FROM queue WHERE to_device = ?",
        env.toDevice,
      )
      .one();
    if (q.n >= LIMITS.queueMaxEnvelopes || (q.bytes ?? 0) + size > LIMITS.queueMaxBytes) {
      return void send(ws, err("queue_full", "The recipient's offline queue is full."));
    }
    const mine = this.sql
      .exec<{ n: number; bytes: number | null }>(
        "SELECT COUNT(*) AS n, SUM(size) AS bytes FROM queue WHERE to_device = ? AND from_device = ?",
        env.toDevice,
        from,
      )
      .one();
    if (
      mine.n >= LIMITS.queueMaxEnvelopesPerSender ||
      (mine.bytes ?? 0) + size > LIMITS.queueMaxBytesPerSender
    ) {
      return void send(
        ws,
        err("queue_full", "Too many envelopes from this device are waiting for that device."),
      );
    }
    const frame = JSON.stringify(env);
    const now = Date.now();
    const inserted = this.sql.exec(
      `INSERT INTO queue (id, to_device, from_device, size, enqueued_at, frame)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      env.id,
      env.toDevice,
      from,
      size,
      now,
      frame,
    ).rowsWritten;
    if (!inserted) return;
    for (const r of this.socketsOf(env.toDevice)) safeSend(r, frame);
    void this.scheduleAlarm(now + LIMITS.queueTtlMs + 1_000);
  }

  private pair(ws: WebSocket, from: string, p: RelayPair): void {
    if (p.fromDevice !== from) {
      return void send(ws, err("wrong_sender", "fromDevice must be this connection's device."));
    }
    const frame = JSON.stringify(p);
    if (p.toDevice !== undefined) {
      for (const r of this.socketsOf(p.toDevice)) safeSend(r, frame);
      return;
    }
    for (const other of this.ctx.getWebSockets()) {
      const a = attachment(other);
      if (a?.state === "ready" && a.deviceId !== from) safeSend(other, frame);
    }
  }

  /** Drop the queues of devices not connected for `deviceIdleMs`. Their bindings stay. */
  private pruneIdle(now: number): void {
    const online = this.onlineDevices();
    const idle = this.sql
      .exec<{ device_id: string }>(
        "SELECT device_id FROM devices WHERE last_seen < ?",
        now - LIMITS.deviceIdleMs,
      )
      .toArray();
    for (const d of idle) {
      if (online.has(d.device_id as DeviceId)) continue;
      this.sql.exec("DELETE FROM queue WHERE to_device = ?", d.device_id);
    }
  }

  /* ---- helpers ---- */

  private expire(ws: WebSocket): void {
    send(ws, err("token_expired", "The access token expired. Reconnect with a fresh one."));
    ws.close(4001, "token expired");
  }

  private reject(ws: WebSocket, att: Attachment, code: RelayErrorCode, message: string): void {
    send(ws, err(code, message));
    // Before hello, any mistake ends the connection.
    if (att.state === "pending") ws.close(1008, code);
  }

  private bucket(deviceId: string): TokenBucket {
    let b = this.buckets.get(deviceId);
    if (!b) {
      b = new TokenBucket(LIMITS.rateBurst, LIMITS.ratePerSecond, Date.now());
      this.buckets.set(deviceId, b);
    }
    return b;
  }

  private socketsOf(deviceId: string): WebSocket[] {
    return this.ctx.getWebSockets().filter((w) => {
      const a = attachment(w);
      return a?.state === "ready" && a.deviceId === deviceId;
    });
  }

  private onlineDevices(): Set<DeviceId> {
    const out = new Set<DeviceId>();
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (a?.state === "ready") out.add(a.deviceId);
    }
    return out;
  }

  private broadcast(except: string, frame: RelayFrame): void {
    const text = JSON.stringify(frame);
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (a?.state === "ready" && a.deviceId !== except) safeSend(w, text);
    }
  }

  /** Send everything queued for a device that just connected, oldest first. */
  private flush(ws: WebSocket, deviceId: string): void {
    const cutoff = Date.now() - LIMITS.queueTtlMs;
    const rows = this.sql
      .exec<{ frame: string }>(
        "SELECT frame FROM queue WHERE to_device = ? AND enqueued_at >= ? ORDER BY enqueued_at, id",
        deviceId,
        cutoff,
      )
      .toArray();
    for (const r of rows) safeSend(ws, r.frame);
  }

  private departed(ws: WebSocket): void {
    const a = attachment(ws);
    if (a?.state !== "ready") return;
    // Still connected through a newer socket: no presence change.
    if (this.socketsOf(a.deviceId).some((w) => w !== ws)) return;
    this.sql.exec("UPDATE devices SET last_seen = ? WHERE device_id = ?", Date.now(), a.deviceId);
    this.broadcast(a.deviceId, {
      t: "presence",
      v: RELAY_FRAME_VERSION,
      deviceId: a.deviceId,
      online: false,
    });
  }

  private async scheduleAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }
}

function attachment(ws: WebSocket): Attachment | null {
  return ws.deserializeAttachment() as Attachment | null;
}

function err(code: RelayErrorCode, message: string): RelayFrame {
  return { t: "error", code, message };
}

function send(ws: WebSocket, frame: RelayFrame): void {
  safeSend(ws, JSON.stringify(frame));
}

function safeSend(ws: WebSocket, text: string): void {
  try {
    ws.send(text);
  } catch {
    // Closed meanwhile; the close handler cleans up.
  }
}
