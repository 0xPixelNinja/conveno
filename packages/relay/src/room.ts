import {
  type ChainEntry,
  chainHead,
  DeviceChain,
  isExtension,
  toBase64,
  verifyChain,
  verifyRelayHello,
} from "@conveno/crypto";
import {
  type DeviceId,
  meetsMinVersion,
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
/** The access token's `iat` in Unix ms, also set by the Worker. */
export const ISSUED_HEADER = "X-Conveno-Token-Issued";
/** The access token's relay epoch (`rep`), also set by the Worker; and the reset's new epoch. */
export const EPOCH_HEADER = "X-Conveno-Relay-Epoch";
/** Marks the owner's "reset devices" request, which only the AccountAdmin entrypoint sends. */
export const RESET_PATH = "/reset";
/** Marks the account service's "the account was deleted", sent only by AccountAdmin. */
export const DELETE_PATH = "/delete";
/** Marks the account service's "refuse tokens below this epoch" (a passkey was deleted). */
export const EPOCH_PATH = "/epoch";

/**
 * The account service's internal entrypoint, reached through a service binding (never over the
 * internet): the relay tells it which device ids the stored list revoked, so it ends their logins.
 */
export interface AccountHooks {
  /** `listedAt`: when the relay stored the list that revokes the device (Unix ms). */
  revokeDevices(
    accountId: string,
    reports: { deviceId: string; listedAt: number }[],
  ): Promise<unknown>;
}

interface RoomEnv {
  /** Optional so the relay still runs (and keeps retrying) without the account service. */
  ACCOUNT?: AccountHooks;
  /**
   * The oldest client version the relay lets in (a wrangler var). Unset or empty: every version.
   * A hello below it, or without `client.version`, gets `upgrade_required`.
   */
  MIN_CLIENT_VERSION?: string;
}

/** `exp` is when the connection's access token expires; the connection is closed then. */
/** `epoch`: the relay epoch of the access token the connection was opened with. */
type Attachment =
  | { state: "pending"; nonce: string; since: number; exp: number; did: string; epoch: number }
  | { state: "ready"; deviceId: DeviceId; since: number; exp: number; epoch: number };

/** What the room keeps of the stored device list besides the list itself. */
interface ListState {
  members: string[];
  /** Each member's Ed25519 key from the list, which its hello must prove. */
  keys: Record<string, string>;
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
    private readonly env: RoomEnv,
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
      -- Revoked device ids the account service has not confirmed yet; retried by the alarm.
      CREATE TABLE IF NOT EXISTS account_revoke (device_id TEXT PRIMARY KEY, since INTEGER NOT NULL);
    `);
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request): Promise<Response> {
    if (new URL(req.url).pathname === RESET_PATH && req.method === "POST") {
      const epoch = Number(req.headers.get(EPOCH_HEADER));
      if (!Number.isSafeInteger(epoch) || epoch < 1)
        return new Response("Bad epoch", { status: 400 });
      return Response.json({ resetAt: this.reset(epoch) });
    }
    if (new URL(req.url).pathname === EPOCH_PATH && req.method === "POST") {
      const epoch = Number(req.headers.get(EPOCH_HEADER));
      if (!Number.isSafeInteger(epoch) || epoch < 1) {
        return new Response("Bad epoch", { status: 400 });
      }
      this.raiseEpoch(epoch);
      return new Response(null, { status: 204 });
    }
    if (new URL(req.url).pathname === DELETE_PATH && req.method === "POST") {
      await this.wipe();
      return new Response(null, { status: 204 });
    }
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }
    const exp = Number(req.headers.get(EXPIRY_HEADER));
    const did = req.headers.get(DEVICE_HEADER);
    const account = req.headers.get(ACCOUNT_HEADER);
    if (!account || !did || !Number.isFinite(exp)) {
      return new Response("Forbidden", { status: 403 });
    }
    const refused = (message: string) =>
      Response.json({ error: { code: "unauthorized", message } }, { status: 401 });
    const kv = new Map(
      this.sql
        .exec<{ key: string; value: string }>(
          "SELECT key, value FROM kv WHERE key IN ('deleted', 'epoch', 'reset_at')",
        )
        .toArray()
        .map((r) => [r.key, r.value]),
    );
    // A deleted account stays deleted, even for a token issued before the deletion.
    if (kv.has("deleted")) return refused("The account was deleted.");
    // A login from before the owner reset the devices is over, even while its token lasts. The
    // epoch counts resets and does not depend on any clock; `iat` is checked as well, and has
    // whole seconds, so only a token from a later second than the reset passes.
    const epoch = Number(req.headers.get(EPOCH_HEADER));
    const iat = Number(req.headers.get(ISSUED_HEADER));
    const resetAt = kv.get("reset_at");
    if (
      !(epoch >= Number(kv.get("epoch") ?? 0)) ||
      (resetAt !== undefined && !(iat > Math.floor(Number(resetAt) / 1000) * 1000))
    ) {
      return refused("The account's devices were reset. Sign in again with conveno login.");
    }
    // The account id, for telling the account service about revocations.
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('account', ?) ON CONFLICT (key) DO NOTHING",
      account,
    );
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
      epoch,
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
    await this.tellAccount();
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
    state.keys ??= {};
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
    const refuse = (why: string) => void send(ws, err("list_rejected", why));
    // Cheap checks first: shape, who publishes, and that it extends what is stored. Only the new
    // entries' signatures are verified; the stored prefix was verified when it was stored, and
    // its hashes (which cover the signatures) were just compared.
    const shape = DeviceChain.safeParse(frame.chain);
    if (!shape.success) return void refuse("The device list is malformed.");
    const chain = shape.data;
    const stored = this.list();
    if (stored) {
      if (!stored.members.has(from)) {
        return void refuse("Only an active member of the stored device list can change it.");
      }
      if (!isExtension(stored.chain, chain)) {
        return void refuse("The device list does not extend the one the relay holds.");
      }
    }
    let next: ReturnType<typeof verifyChain>;
    try {
      next = verifyChain(chain, { trustedPrefix: stored?.chain.length ?? 0 });
    } catch {
      return void refuse("The device list does not verify.");
    }
    if (!stored && !next.members.has(from)) {
      return void refuse("The first device list must include the device that publishes it.");
    }
    const keys: Record<string, string> = {};
    for (const [id, m] of next.members) keys[id] = m.signingKey;
    const state: ListState = {
      members: [...next.members.keys()],
      keys,
      revoked: [...next.revoked.keys()],
      ...chainHead(chain),
    };
    const before = new Set(stored?.state.revoked ?? []);
    const newlyRevoked = state.revoked.filter((id) => !before.has(id));
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('list', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(chain),
    );
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('list_state', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(state),
    );
    for (const id of newlyRevoked) {
      this.sql.exec(
        "INSERT INTO account_revoke (device_id, since) VALUES (?, ?) ON CONFLICT DO NOTHING",
        id,
        Date.now(),
      );
    }
    this.listCache = { chain, state, members: new Set(state.members) };
    for (const id of newlyRevoked) this.cutOff(id);
    this.broadcastList();
    // A device that just joined the list learns who is online, which it was not told before.
    if (stored) {
      const online = this.onlineDevices();
      for (const id of state.members) {
        if (stored.members.has(id) || !online.has(id as DeviceId)) continue;
        for (const ws of this.socketsOf(id)) {
          for (const other of online) {
            if (other === id) continue;
            safeSend(
              ws,
              JSON.stringify({
                t: "presence",
                v: RELAY_FRAME_VERSION,
                deviceId: other,
                online: true,
              } satisfies RelayFrame),
            );
          }
        }
      }
    }
    if (newlyRevoked.length) this.ctx.waitUntil(this.tellAccount());
  }

  /**
   * Tell the account service which device ids the list revoked, so it ends their logins and
   * refuses to bind them again. Retried by the alarm until it succeeds.
   */
  private async tellAccount(): Promise<void> {
    const rows = this.sql
      .exec<{ device_id: string; since: number }>("SELECT device_id, since FROM account_revoke")
      .toArray();
    if (!rows.length) return;
    const account = this.sql
      .exec<{ value: string }>("SELECT value FROM kv WHERE key = 'account'")
      .toArray()[0]?.value;
    try {
      if (!account || !this.env.ACCOUNT) throw new Error("no account service");
      await this.env.ACCOUNT.revokeDevices(
        account,
        rows.map((r) => ({ deviceId: r.device_id, listedAt: r.since })),
      );
      for (const r of rows) {
        this.sql.exec(
          "DELETE FROM account_revoke WHERE device_id = ? AND since = ?",
          r.device_id,
          r.since,
        );
      }
    } catch {
      await this.scheduleAlarm(Date.now() + LIMITS.accountRetryMs);
    }
  }

  /**
   * The owner's "reset devices" (from the account service after a fresh sign-in, once it has
   * ended the devices' logins): forget the list, its revocations, the queues and the key
   * bindings, and refuse every access token issued before now. Every connected device gets the
   * empty list, sees that it no longer matches its own, and is disconnected; it comes back only
   * after the owner signs it in again, and joins the account again only by pairing.
   */
  /**
   * The account was deleted: close every connection and keep nothing but a marker that refuses
   * later connections, since a token issued before the deletion stays valid for 15 minutes.
   */
  private async wipe(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(1008, "account deleted");
    for (const table of ["queue", "devices", "kv", "account_revoke"]) {
      this.sql.exec(`DELETE FROM ${table}`);
    }
    this.sql.exec("INSERT INTO kv (key, value) VALUES ('deleted', '1')");
    this.listCache = null;
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * Refuse tokens below `epoch` from now on, and close the connections opened with one. Called
   * on a reset and when the owner deletes a passkey. Never lowers the epoch, so safe to repeat.
   */
  private raiseEpoch(epoch: number): void {
    this.storeEpoch(epoch);
    for (const ws of this.ctx.getWebSockets()) {
      const a = attachment(ws);
      if (a && (a.epoch ?? 0) < epoch) ws.close(1008, "signed out");
    }
  }

  private storeEpoch(epoch: number): void {
    this.sql.exec(
      `INSERT INTO kv (key, value) VALUES ('epoch', ?)
       ON CONFLICT (key) DO UPDATE SET value = max(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER))`,
      String(epoch),
    );
  }

  private reset(epoch: number): number {
    const resetAt = Date.now();
    // Every socket is closed below, after it is sent the empty list.
    this.storeEpoch(epoch);
    // A reset on an account that still exists also lifts a marker left by a deletion that
    // failed part way, so the owner can always recover.
    this.sql.exec("DELETE FROM kv WHERE key IN ('list', 'list_state', 'deleted')");
    this.sql.exec("DELETE FROM queue");
    this.sql.exec("DELETE FROM devices");
    this.sql.exec("DELETE FROM account_revoke");
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('reset_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      String(resetAt),
    );
    this.listCache = null;
    for (const ws of this.ctx.getWebSockets()) {
      const a = attachment(ws);
      if (a?.state === "ready") safeSend(ws, this.listFrame(a.deviceId));
      ws.close(1008, "devices reset");
    }
    return resetAt;
  }

  /** A revoked device: drop what it queued and what waits for it, and close its connections. */
  private cutOff(deviceId: string): void {
    this.sql.exec("DELETE FROM queue WHERE to_device = ? OR from_device = ?", deviceId, deviceId);
    for (const r of this.socketsOf(deviceId)) {
      send(r, err("device_revoked", "The device list revokes this device."));
      r.close(1008, "device revoked");
    }
  }

  /**
   * The list as one device may see it: the whole list for an active member; for any other device
   * only the stored list's head and length, which is what a device being paired needs to check
   * the list its inviter sends it (PROTOCOL.md section 6.4).
   */
  private listFrame(deviceId: string): string {
    const l = this.list();
    if (!l)
      return JSON.stringify({ t: "list", v: RELAY_FRAME_VERSION, chain: [] } satisfies RelayFrame);
    if (l.members.has(deviceId)) {
      return JSON.stringify({
        t: "list",
        v: RELAY_FRAME_VERSION,
        chain: l.chain,
      } satisfies RelayFrame);
    }
    return JSON.stringify({
      t: "list",
      v: RELAY_FRAME_VERSION,
      chain: [],
      head: l.state.head,
      length: l.state.length,
    } satisfies RelayFrame);
  }

  private broadcastList(): void {
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (a?.state === "ready") safeSend(w, this.listFrame(a.deviceId));
    }
  }

  /* ---- frames ---- */

  private hello(ws: WebSocket, att: Attachment & { state: "pending" }, hello: RelayHello): void {
    const min = this.env.MIN_CLIENT_VERSION?.trim();
    if (min && !meetsMinVersion(hello.client?.version, min)) {
      send(ws, {
        t: "error",
        code: "upgrade_required",
        message: `This relay needs Conveno ${min} or newer.`,
        minVersion: min,
      });
      return void ws.close(1008, "upgrade required");
    }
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
    // A device in the stored list must prove the key the list gives it. Only an id outside the
    // list is bound to the first key that proves it.
    const listKey = this.list()?.state.keys[hello.deviceId];
    if (listKey !== undefined && listKey !== hello.signingKey) {
      send(
        ws,
        err("device_key_mismatch", "This device id has a different key in the device list."),
      );
      return void ws.close(1008, "device key mismatch");
    }
    const known = this.sql
      .exec<{ signing_key: string }>(
        "SELECT signing_key FROM devices WHERE device_id = ?",
        hello.deviceId,
      )
      .toArray()[0];
    if (known && known.signing_key !== hello.signingKey && listKey === undefined) {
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
      // For a member the list's key is the binding, whatever was bound before it joined.
      this.sql.exec(
        "UPDATE devices SET last_seen = ?, signing_key = ? WHERE device_id = ?",
        now,
        hello.signingKey,
        hello.deviceId,
      );
    }
    // A device has one connection: a new one replaces the old.
    for (const other of this.socketsOf(hello.deviceId)) other.close(1000, "replaced");
    ws.serializeAttachment({
      state: "ready",
      deviceId: hello.deviceId,
      since: now,
      exp: att.exp,
      epoch: att.epoch ?? 0,
    } satisfies Attachment);
    // Which devices are online is the members' business: a device outside the list learns none.
    const online = this.seesAccount(hello.deviceId)
      ? [...this.onlineDevices()].filter((d) => d !== hello.deviceId)
      : [];
    send(ws, {
      t: "ready",
      v: RELAY_FRAME_VERSION,
      deviceId: hello.deviceId,
      online: online.slice(0, RELAY_MAX_DEVICES),
    });
    // The current list comes before anything queued, so a device always checks envelopes against
    // the latest list.
    safeSend(ws, this.listFrame(hello.deviceId));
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
    // A broadcast is a pairing candidate looking for its inviter: it comes from a device outside
    // the list and goes to the list's members (to every device while there is no list).
    const list = this.list();
    if (list?.members.has(from)) {
      return void send(ws, err("bad_frame", "A member's pairing messages must name a device."));
    }
    for (const other of this.ctx.getWebSockets()) {
      const a = attachment(other);
      if (a?.state !== "ready" || a.deviceId === from) continue;
      if (list && !list.members.has(a.deviceId)) continue;
      safeSend(other, frame);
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

  /**
   * Whether a device may learn about the account's other devices (who is online): an active
   * member of the stored list, or any device while there is no list.
   */
  private seesAccount(deviceId: string): boolean {
    const l = this.list();
    return !l || l.members.has(deviceId);
  }

  /** A presence change, to the devices that may see it. */
  private broadcast(except: string, frame: RelayFrame): void {
    const text = JSON.stringify(frame);
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (a?.state === "ready" && a.deviceId !== except && this.seesAccount(a.deviceId)) {
        safeSend(w, text);
      }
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
