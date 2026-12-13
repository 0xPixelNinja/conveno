import {
  ChainEntry,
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
  type RelayJoin,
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
/**
 * How many devices the account may link, from the access token's `mdv` claim or its plan; also
 * set by the Worker.
 */
export const MAX_DEVICES_HEADER = "X-Conveno-Max-Devices";
/** The access token's `plan` (`free` or `pro`), also set by the Worker. */
export const PLAN_HEADER = "X-Conveno-Plan";
/** Room paths only the AccountAdmin entrypoint calls. */
export const RESET_PATH = "/reset";
export const DELETE_PATH = "/delete";
export const EPOCH_PATH = "/epoch";

/**
 * What the relay calls on the account service, through the optional `ACCOUNT` service binding:
 * what a stored list changed, so the service can end logins and show who is linked. Each call is
 * retried until it succeeds.
 */
export interface AccountHooks {
  /** `listedAt`: when the relay stored the list that revokes the device (Unix ms). */
  revokeDevices(
    accountId: string,
    reports: { deviceId: string; listedAt: number }[],
  ): Promise<unknown>;
  /** Devices a stored list added; `listedAt` is when the relay stored it (Unix ms). */
  addDevices(
    accountId: string,
    reports: { deviceId: string; listedAt: number; via: "computer" | "web" }[],
  ): Promise<unknown>;
  /** Approval passkeys a stored list registered (`active`) or revoked. */
  approvers(
    accountId: string,
    reports: { approverId: string; credentialId: string; active: boolean }[],
  ): Promise<unknown>;
}

interface RoomEnv {
  /** Without it, revocations are enforced here only and not reported. */
  ACCOUNT?: AccountHooks;
  /**
   * The oldest client version the relay lets in. Unset or empty: every version. A hello below
   * it, or without `client.version`, gets `upgrade_required`.
   */
  MIN_CLIENT_VERSION?: string;
}

/** `exp` is when the connection's access token expires; the connection is closed then. */
/** `epoch`: the relay epoch of the access token the connection was opened with. */
type Attachment =
  | {
      state: "pending";
      nonce: string;
      since: number;
      exp: number;
      did: string;
      epoch: number;
      /** The token's device limit. Absent on a connection from before the limit existed. */
      max?: number;
      /** Envelopes the account may send per UTC day, from its plan. */
      cap?: number;
    }
  | {
      state: "ready";
      deviceId: DeviceId;
      since: number;
      exp: number;
      epoch: number;
      max?: number;
      cap?: number;
      /** When a device outside the list last sent a pairing broadcast (Unix ms). */
      commit?: number;
    };

/** What the room keeps of the stored device list besides the list itself. */
interface ListState {
  members: string[];
  /** Each member's Ed25519 key from the list, which its hello must prove. */
  keys: Record<string, string>;
  revoked: string[];
  /** Active approval passkey ids. */
  approvers?: string[];
  head: string;
  length: number;
}

/**
 * One Durable Object per account. It holds the devices' hibernatable WebSockets, binds each
 * device id to a key, keeps the signed device list and routes envelopes between its members,
 * queueing them for offline devices.
 *
 * The list is linear: a new version is stored only if it verifies and strictly extends the
 * stored one, so two conflicting versions can never both be published. A device the list
 * revokes is disconnected, loses its queue and cannot connect again.
 *
 * It stores public keys, signatures, device ids, last-seen times and queued ciphertext. No IP
 * addresses, no logs.
 */
export class AccountRoom implements DurableObject {
  private readonly sql: SqlStorage;
  private readonly buckets = new Map<string, TokenBucket>();
  private daily?: { day: string; n: number };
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
      -- Revoked device ids not yet reported to the account service.
      CREATE TABLE IF NOT EXISTS account_revoke (device_id TEXT PRIMARY KEY, since INTEGER NOT NULL);
      -- Added devices and approver changes, likewise.
      CREATE TABLE IF NOT EXISTS account_add (
        device_id TEXT PRIMARY KEY, since INTEGER NOT NULL, via TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_approver (
        approver_id TEXT PRIMARY KEY, credential_id TEXT NOT NULL, active INTEGER NOT NULL
      );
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
    // Tokens from before a reset are refused: by epoch, and by `iat` (whole seconds) as well. A token from the reset's own second is fine.
    const epoch = Number(req.headers.get(EPOCH_HEADER));
    const iat = Number(req.headers.get(ISSUED_HEADER));
    const resetAt = kv.get("reset_at");
    if (
      !(epoch >= Number(kv.get("epoch") ?? 0)) ||
      (resetAt !== undefined && !(iat >= Math.floor(Number(resetAt) / 1000) * 1000))
    ) {
      return refused("The account's devices were reset. Sign in again with conveno login.");
    }
    // A plain request gets the same checks, so a client whose upgrade failed learns why.
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return Response.json(
        { error: { code: "upgrade_required", message: "Connect with a WebSocket upgrade." } },
        { status: 426 },
      );
    }
    // Kept for revocation reports.
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('account', ?) ON CONFLICT (key) DO NOTHING",
      account,
    );
    const pending = this.ctx.getWebSockets().filter((w) => attachment(w)?.state === "pending");
    if (pending.length >= LIMITS.maxPendingConnections) {
      return new Response("Too many connections.", { status: 429 });
    }
    const limit = Number(req.headers.get(MAX_DEVICES_HEADER));
    const max =
      Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, LIMITS.maxDevices) : undefined;
    const plan = req.headers.get(PLAN_HEADER);
    const cap =
      plan === "free"
        ? LIMITS.freeDailyEnvelopes
        : plan === "pro"
          ? LIMITS.proDailyEnvelopes
          : undefined;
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
      ...(max !== undefined ? { max } : {}),
      ...(cap !== undefined ? { cap } : {}),
    } satisfies Attachment);
    send(server, { t: "challenge", v: RELAY_FRAME_VERSION, nonce });
    await this.scheduleAlarm(Math.min(Date.now() + LIMITS.helloTimeoutMs, exp + 1_000));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    try {
      await this.handleMessage(ws, raw);
    } catch {
      send(ws, err("internal", "The relay could not handle this frame."));
    }
  }

  private async handleMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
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
        return this.envelope(ws, att, frame, raw.length);
      case "ack":
        this.sql.exec("DELETE FROM queue WHERE id = ? AND to_device = ?", frame.id, att.deviceId);
        return;
      case "pair":
        return this.pair(ws, att, frame);
      case "list":
        return this.publish(ws, att.deviceId, frame);
      case "join":
        return this.join(ws, att.deviceId, frame);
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
    const refuse = (why: string, reason: ListReject) =>
      void send(ws, { ...err("list_rejected", why), reason });
    // Cheap checks first: shape, who publishes, and that it extends what is stored. Only the new
    // entries' signatures are verified; the stored prefix was verified when it was stored, and
    // its hashes (which cover the signatures) were just compared.
    const shape = DeviceChain.safeParse(frame.chain);
    if (!shape.success) return void refuse("The device list is malformed.", "invalid");
    const chain = shape.data;
    const stored = this.list();
    if (stored) {
      if (!stored.members.has(from)) {
        return void refuse(
          "Only an active member of the stored device list can change it.",
          "not_allowed",
        );
      }
      if (!isExtension(stored.chain, chain)) {
        return void refuse("The device list does not extend the one the relay holds.", "stale");
      }
    }
    let next: ReturnType<typeof verifyChain>;
    try {
      next = verifyChain(chain, { trustedPrefix: stored?.chain.length ?? 0 });
    } catch {
      return void refuse("The device list does not verify.", "invalid");
    }
    if (!stored && !next.members.has(from)) {
      return void refuse(
        "The first device list must include the device that publishes it.",
        "not_allowed",
      );
    }
    this.store(ws, chain, stored, next);
  }

  /**
   * A device outside the list asks to be added with a web add. The entry must be the next one of
   * the stored list, add the sender under the key its id is bound to, and verify with its approver.
   */
  private join(ws: WebSocket, from: DeviceId, frame: RelayJoin): void {
    const refuse = (why: string, reason: ListReject) =>
      void send(ws, { ...err("list_rejected", why), reason });
    const stored = this.list();
    if (!stored || stored.members.has(from) || stored.state.revoked.includes(from)) {
      return void refuse("This device cannot join the device list.", "not_allowed");
    }
    const shape = ChainEntry.safeParse(frame.entry);
    if (!shape.success || shape.data.op !== "add" || !shape.data.web || !shape.data.device) {
      return void refuse("The entry is not a web add.", "invalid");
    }
    const entry = shape.data;
    const bound = this.sql
      .exec<{ signing_key: string }>("SELECT signing_key FROM devices WHERE device_id = ?", from)
      .toArray()[0]?.signing_key;
    if (entry.device?.deviceId !== from || entry.device.signingKey !== bound) {
      return void refuse("The entry adds another device or key.", "not_allowed");
    }
    if (entry.seq !== stored.state.length || entry.prev !== stored.state.head) {
      return void refuse("The device list moved on. Build the entry again.", "stale");
    }
    const chain = [...stored.chain, entry];
    let next: ReturnType<typeof verifyChain>;
    try {
      next = verifyChain(chain, { trustedPrefix: stored.chain.length });
    } catch {
      return void refuse("The entry does not verify.", "invalid");
    }
    this.store(ws, chain, stored, next);
  }

  /** Store a verified list that extends the stored one, tell everyone and report the change. */
  private store(
    ws: WebSocket,
    chain: ChainEntry[],
    stored: ReturnType<AccountRoom["list"]>,
    next: ReturnType<typeof verifyChain>,
  ): void {
    // A list may always shrink. It may grow only up to what the plan links.
    const max = attachment(ws)?.max ?? LIMITS.maxDevices;
    if (next.members.size > max && next.members.size > (stored?.members.size ?? 0)) {
      return void send(ws, {
        t: "error",
        code: "device_limit",
        message: `This account can link ${max} ${max === 1 ? "computer" : "computers"}.`,
        maxDevices: max,
      });
    }
    const keys: Record<string, string> = {};
    for (const [id, m] of next.members) keys[id] = m.signingKey;
    const activeApprovers = [...next.approvers.keys()];
    const state: ListState = {
      members: [...next.members.keys()],
      keys,
      revoked: [...next.revoked.keys()],
      approvers: activeApprovers,
      ...chainHead(chain),
    };
    const before = new Set(stored?.state.revoked ?? []);
    const newlyRevoked = state.revoked.filter((id) => !before.has(id));
    const added = state.members.filter((id) => !stored?.members.has(id));
    const hadApprovers = new Set(stored?.state.approvers ?? []);
    const approverChanges = [
      ...activeApprovers
        .filter((id) => !hadApprovers.has(id))
        .map((id) => ({
          approverId: id,
          credentialId: next.approvers.get(id)?.credentialId ?? "",
          active: 1,
        })),
      ...[...next.revokedApprovers]
        .filter(([id]) => hadApprovers.has(id))
        .map(([id, r]) => ({ approverId: id, credentialId: r.approver.credentialId, active: 0 })),
    ];
    const now = Date.now();
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('list', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(chain),
    );
    this.sql.exec(
      "INSERT INTO kv (key, value) VALUES ('list_state', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(state),
    );
    if (this.env.ACCOUNT) {
      for (const id of newlyRevoked) {
        this.sql.exec(
          "INSERT INTO account_revoke (device_id, since) VALUES (?, ?) ON CONFLICT DO NOTHING",
          id,
          now,
        );
      }
      for (const id of added) {
        this.sql.exec(
          "INSERT INTO account_add (device_id, since, via) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
          id,
          now,
          next.members.get(id)?.via ?? "computer",
        );
      }
      for (const a of approverChanges) {
        this.sql.exec(
          `INSERT INTO account_approver (approver_id, credential_id, active) VALUES (?, ?, ?)
           ON CONFLICT (approver_id) DO UPDATE SET active = excluded.active`,
          a.approverId,
          a.credentialId,
          a.active,
        );
      }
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
    if (newlyRevoked.length || added.length || approverChanges.length) {
      this.ctx.waitUntil(this.tellAccount());
    }
  }

  /** Report list changes to the account service. Retried by the alarm until each succeeds. */
  private async tellAccount(): Promise<void> {
    if (!this.env.ACCOUNT) {
      // Rows left from when a binding was configured would otherwise be retried forever.
      for (const t of ACCOUNT_TABLES) this.sql.exec(`DELETE FROM ${t}`);
      return;
    }
    const hooks = this.env.ACCOUNT;
    const account = this.sql
      .exec<{ value: string }>("SELECT value FROM kv WHERE key = 'account'")
      .toArray()[0]?.value;
    const revoked = this.sql
      .exec<{ device_id: string; since: number }>("SELECT device_id, since FROM account_revoke")
      .toArray();
    const adds = this.sql
      .exec<{ device_id: string; since: number; via: "computer" | "web" }>(
        "SELECT device_id, since, via FROM account_add",
      )
      .toArray();
    const approvers = this.sql
      .exec<{ approver_id: string; credential_id: string; active: number }>(
        "SELECT approver_id, credential_id, active FROM account_approver",
      )
      .toArray();
    let failed = false;
    const report = async (
      rows: unknown[],
      call: (id: string) => Promise<unknown>,
      done: () => void,
    ) => {
      if (!rows.length) return;
      try {
        if (!account) throw new Error("no account id yet");
        await call(account);
        done();
      } catch {
        failed = true;
      }
    };
    await report(
      revoked,
      (id) =>
        hooks.revokeDevices(
          id,
          revoked.map((r) => ({ deviceId: r.device_id, listedAt: r.since })),
        ),
      () => {
        for (const r of revoked) {
          this.sql.exec(
            "DELETE FROM account_revoke WHERE device_id = ? AND since = ?",
            r.device_id,
            r.since,
          );
        }
      },
    );
    await report(
      adds,
      (id) =>
        hooks.addDevices(
          id,
          adds.map((r) => ({ deviceId: r.device_id, listedAt: r.since, via: r.via })),
        ),
      () => {
        for (const r of adds) {
          this.sql.exec(
            "DELETE FROM account_add WHERE device_id = ? AND since = ?",
            r.device_id,
            r.since,
          );
        }
      },
    );
    await report(
      approvers,
      (id) =>
        hooks.approvers(
          id,
          approvers.map((r) => ({
            approverId: r.approver_id,
            credentialId: r.credential_id,
            active: r.active === 1,
          })),
        ),
      () => {
        for (const r of approvers) {
          this.sql.exec(
            "DELETE FROM account_approver WHERE approver_id = ? AND active = ?",
            r.approver_id,
            r.active,
          );
        }
      },
    );
    if (failed) await this.scheduleAlarm(Date.now() + LIMITS.accountRetryMs);
  }

  /**
   * The account was deleted: close every connection and keep only a marker that refuses later
   * ones, since tokens issued before the deletion are still valid until they expire.
   */
  private async wipe(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(1008, "account deleted");
    for (const table of ["queue", "devices", "kv", ...ACCOUNT_TABLES]) {
      this.sql.exec(`DELETE FROM ${table}`);
    }
    this.sql.exec("INSERT INTO kv (key, value) VALUES ('deleted', '1')");
    this.listCache = null;
    await this.ctx.storage.deleteAlarm();
  }

  /** Refuse tokens below `epoch` and close connections opened with one. Never lowers it. */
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

  /**
   * Reset devices: forget the list, revocations, queues and key bindings, and refuse older
   * tokens. Connected devices get the empty list and are disconnected; each must sign in and
   * pair again.
   */
  private reset(epoch: number): number {
    const resetAt = Date.now();
    // Every socket is closed below, after it is sent the empty list.
    this.storeEpoch(epoch);
    // Also lifts the marker of a deletion that stopped part way, so the owner can recover.
    this.sql.exec("DELETE FROM kv WHERE key IN ('list', 'list_state', 'deleted')");
    this.sql.exec("DELETE FROM queue");
    this.sql.exec("DELETE FROM devices");
    for (const t of ACCOUNT_TABLES) this.sql.exec(`DELETE FROM ${t}`);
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
  private listFrame(deviceId: string, leaving?: WebSocket): string {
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
      online: this.onlineMemberCount(leaving),
    } satisfies RelayFrame);
  }

  /** Members connected, not counting `leaving` (a socket that is closing). */
  private onlineMemberCount(leaving?: WebSocket): number {
    const ids = new Set<string>();
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (w !== leaving && a?.state === "ready" && this.isMember(a.deviceId)) ids.add(a.deviceId);
    }
    return ids.size;
  }

  /** Tell the devices outside the list how many members are connected now. */
  private tellOutsiders(leaving?: WebSocket): void {
    if (!this.list()) return;
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (a?.state === "ready" && !this.isMember(a.deviceId)) {
        safeSend(w, this.listFrame(a.deviceId, leaving));
      }
    }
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
    if (known && this.isPaused(hello.deviceId, att.max ?? LIMITS.maxDevices, now)) {
      // The plan links fewer computers than this account has (Pro ended): only the most recently
      // used ones connect. Nothing is deleted, and the others return when the limit allows.
      const max = att.max ?? LIMITS.maxDevices;
      send(ws, {
        t: "error",
        code: "device_limit",
        message: `This account can link ${max} ${max === 1 ? "computer" : "computers"}, and this one is paused. Remove a computer or subscribe to bring it back.`,
        maxDevices: max,
      });
      return void ws.close(1008, "device limit");
    }
    if (!known) {
      // A new device takes a place: idle ones give theirs up (and their queues) first.
      this.pruneIdle(now);
      const max = att.max ?? LIMITS.maxDevices;
      if (this.activeDeviceCount(now) >= max) {
        if (max < LIMITS.maxDevices) {
          send(ws, {
            t: "error",
            code: "device_limit",
            message: `This account can link ${max} ${max === 1 ? "computer" : "computers"}.`,
            maxDevices: max,
          });
          return void ws.close(1008, "device limit");
        }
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
    // A device has one connection: a new one replaces the old. The old ones are closed only after
    // the new one has its `ready`, so a client that switches connections before its token runs
    // out has the new connection before it loses the old one.
    const replaced = this.socketsOf(hello.deviceId);
    ws.serializeAttachment({
      state: "ready",
      deviceId: hello.deviceId,
      since: now,
      exp: att.exp,
      epoch: att.epoch ?? 0,
      ...(att.max !== undefined ? { max: att.max } : {}),
      ...(att.cap !== undefined ? { cap: att.cap } : {}),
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
    for (const other of replaced) other.close(1000, "replaced");
    if (!replaced.length && this.isMember(hello.deviceId)) this.tellOutsiders();
  }

  /**
   * Bound devices that take a place: not revoked and seen within `deviceIdleMs`. Idle bindings
   * stay (with their key) but do not count.
   */
  /**
   * True when more computers are active than `max` and this one is not among the `max` most
   * recently connected. Ties go to the earlier-linked computer, then the lower id, so the choice
   * is the same every time.
   */
  private isPaused(deviceId: string, max: number, now: number): boolean {
    const rows = this.sql
      .exec<{ device_id: string; first_seen: number; last_seen: number }>(
        "SELECT device_id, first_seen, last_seen FROM devices",
      )
      .toArray()
      .filter(
        (r) =>
          !this.isRevoked(r.device_id) && (r.device_id === deviceId || this.takesPlace(r, now)),
      );
    if (rows.length <= max) return false;
    rows.sort(
      (x, y) =>
        y.last_seen - x.last_seen ||
        x.first_seen - y.first_seen ||
        (x.device_id < y.device_id ? -1 : 1),
    );
    return !rows.slice(0, max).some((r) => r.device_id === deviceId);
  }

  /** A listed device takes a place while seen within `deviceIdleMs`; an unlisted one for a day. */
  private takesPlace(r: { device_id: string; last_seen: number }, now: number): boolean {
    const idle = this.isMember(r.device_id) ? LIMITS.deviceIdleMs : LIMITS.unlinkedIdleMs;
    return r.last_seen >= now - idle;
  }

  private activeDeviceCount(now: number): number {
    const rows = this.sql
      .exec<{ device_id: string; last_seen: number }>(
        "SELECT device_id, last_seen FROM devices WHERE last_seen >= ?",
        now - LIMITS.deviceIdleMs,
      )
      .toArray();
    return rows.filter((r) => !this.isRevoked(r.device_id) && this.takesPlace(r, now)).length;
  }

  /**
   * Count one envelope against the account's day, in memory with the count saved to the one
   * `kv` row every few envelopes (so a room evicted meanwhile may forget a few). False: the
   * free plan's cap for the UTC day is used up.
   */
  private takeDaily(now: number, cap: number): boolean {
    const day = new Date(now).toISOString().slice(0, 10);
    if (!this.daily) {
      const v = this.sql
        .exec<{ value: string }>("SELECT value FROM kv WHERE key = 'daily'")
        .toArray()[0]?.value;
      const [d, n] = (v ?? "").split(":");
      this.daily = { day: d ?? day, n: Number(n) || 0 };
    }
    if (this.daily.day !== day) this.daily = { day, n: 0 };
    if (this.daily.n >= cap) return false;
    this.daily.n++;
    if (this.daily.n % LIMITS.dailyCountSaveEvery === 0 || this.daily.n >= cap) {
      this.sql.exec(
        "INSERT INTO kv (key, value) VALUES ('daily', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        `${day}:${this.daily.n}`,
      );
    }
    return true;
  }

  private envelope(
    ws: WebSocket,
    att: Extract<Attachment, { state: "ready" }>,
    env: RelayEnvelope,
    size: number,
  ): void {
    const from = att.deviceId;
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
    if (env.eph) {
      // Live only: an offline recipient gets nothing, and nothing is stored or counted.
      const frame = JSON.stringify(env);
      for (const r of this.socketsOf(env.toDevice)) safeSend(r, frame);
      return;
    }
    if (att.cap !== undefined && !this.takeDaily(Date.now(), att.cap)) {
      return void send(
        ws,
        err("daily_limit", "Daily message limit reached. Resets at midnight UTC."),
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
    // Online recipients get it before it is stored: a storage write holds back everything sent
    // after it until the write is durable. The copy in the queue stays until the recipient acks
    // it (and is sent again on its next connection if it never does), so nothing is lost. A
    // sender's repeat of an id is sent again; the recipient drops it as a replay.
    for (const r of this.socketsOf(env.toDevice)) safeSend(r, frame);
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
    void this.scheduleAlarm(now + LIMITS.queueTtlMs + 1_000);
  }

  private pair(ws: WebSocket, att: Extract<Attachment, { state: "ready" }>, p: RelayPair): void {
    const from = att.deviceId;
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
    // A broadcast is the new computer's commit: it may now see which members are connected.
    if (!list) return;
    const now = Date.now();
    const fresh = !this.isCommitting(att, now);
    ws.serializeAttachment({ ...att, commit: now } satisfies Attachment);
    if (!fresh) return;
    for (const id of this.onlineDevices()) {
      if (!list.members.has(id)) continue;
      send(ws, { t: "presence", v: RELAY_FRAME_VERSION, deviceId: id as DeviceId, online: true });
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

  /**
   * A presence change, to the members and, for a member, to the devices outside the list that
   * sent a pairing broadcast within `commitWindowMs`.
   */
  private broadcast(except: string, frame: RelayFrame & { t: "presence" }): void {
    const text = JSON.stringify(frame);
    const now = Date.now();
    for (const w of this.ctx.getWebSockets()) {
      const a = attachment(w);
      if (a?.state !== "ready" || a.deviceId === except) continue;
      if (
        this.seesAccount(a.deviceId) ||
        (this.isCommitting(a, now) && this.isMember(frame.deviceId))
      ) {
        safeSend(w, text);
      }
    }
  }

  private isCommitting(a: Extract<Attachment, { state: "ready" }>, now: number): boolean {
    return a.commit !== undefined && now - a.commit <= LIMITS.commitWindowMs;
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
    if (this.isMember(a.deviceId)) this.tellOutsiders(ws);
  }

  private async scheduleAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }
}

const ACCOUNT_TABLES = ["account_revoke", "account_add", "account_approver"] as const;

/** `list_rejected` reason tokens. */
type ListReject = "stale" | "invalid" | "not_allowed";

function attachment(ws: WebSocket): Attachment | null {
  return ws.deserializeAttachment() as Attachment | null;
}

function err(code: RelayErrorCode, message: string): Extract<RelayFrame, { t: "error" }> {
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
