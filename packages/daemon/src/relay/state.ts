import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join as joinPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restrictToUser } from "@conveno/core";
import {
  type ChainEntry,
  type DeviceIdentity,
  ENVELOPE_MAX_AGE_MS,
  ENVELOPE_MAX_FUTURE_MS,
  parseIdentity,
  type ReplayGuard,
  serializeIdentity,
} from "@conveno/crypto";
import {
  type DeviceId,
  type DeviceListConflict,
  newSessionId,
  type SessionId,
} from "@conveno/protocol";
import { type Migration, migrate, migrationNames } from "../migrate.js";

/**
 * The schema of relay.db. 001 is the schema from before relay.db had migrations, with
 * `IF NOT EXISTS` kept: a relay.db made then already has its tables, so 001 changes nothing there
 * and is only recorded.
 */
export const RELAY_MIGRATIONS: Migration[] = [
  {
    name: "001_initial",
    sql: `
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS seen_ts ON seen (ts);
      -- Messages from another device that arrived before its session list. Stored before the
      -- envelope is acknowledged, so a restart or a flood cannot lose them.
      CREATE TABLE IF NOT EXISTS held (
        id TEXT PRIMARY KEY,
        from_device TEXT NOT NULL,
        payload TEXT NOT NULL,
        since INTEGER NOT NULL
      );
      -- Local ids for sessions on other devices, so they can never collide with local ones.
      CREATE TABLE IF NOT EXISTS alias (
        alias TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        remote_id TEXT NOT NULL,
        UNIQUE (device_id, remote_id)
      );
    `,
  },
  {
    name: "002_linking",
    sql: `
      -- Each Not me or No on a new computer, so a refused one stays muted and a few in an hour mute every new one.
      CREATE TABLE link_refusal (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX link_refusal_device ON link_refusal (device_id, at);
      -- Computers linked from the web, from when this computer first saw them.
      CREATE TABLE web_add (
        device_id TEXT PRIMARY KEY,
        seen_at INTEGER NOT NULL,
        kept INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
];

const restrictIfPresent = (path: string) => {
  if (process.platform !== "win32" && existsSync(path)) chmodSync(path, 0o600);
};

/**
 * Rename, retrying for a few seconds while Windows reports the file busy: a virus scanner often
 * holds a file that was just written (graceful-fs retries renames for the same reason).
 */
function renameRetrying(from: string, to: string): void {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 30 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw e;
      Atomics.wait(wait, 0, 0, Math.min(25 * (attempt + 1), 200));
    }
  }
}

export interface IdentityFileOptions {
  platform?: string;
  /** Restricts a file to the current user. Tests pass a fake. */
  restrict?: (path: string) => void;
  /** Restricts a directory, and what is created in it, to the current user. Tests pass a fake. */
  restrictDir?: (path: string) => void;
}

/**
 * The user-only directory new key files are written in before they are renamed into place, so a
 * key file never exists with the data folder's own, possibly broader, permissions. Made private
 * once; a marker file inside it records that on Windows, where icacls is slow.
 */
function keyStagingDir(path: string, o: IdentityFileOptions, platform: string): string {
  const dir = joinPath(dirname(path), ".key-staging");
  const restrictDir = o.restrictDir ?? ((d: string) => restrictToUser(d, platform, true));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const marker = joinPath(dir, ".acl");
  if (platform !== "win32") {
    restrictDir(dir);
  } else if (!existsSync(marker)) {
    restrictDir(dir);
    writeFileSync(marker, "user-only ACL set\n");
  }
  return dir;
}

/**
 * The identity stored at `path`, or undefined. Upgrades an old Windows key file's ACL once (a
 * marker file `<key>.acl` records it). The relay device id is separate from the session store's,
 * so deleting this file (with relay.db) gives the machine a fresh identity that can be paired
 * again after a revocation.
 */
export function loadIdentity(
  path: string,
  o: IdentityFileOptions = {},
): DeviceIdentity | undefined {
  if (!existsSync(path)) return undefined;
  const platform = o.platform ?? process.platform;
  const restrict = o.restrict ?? ((f: string) => restrictToUser(f, platform));
  const marker = `${path}.acl`;
  const id = parseIdentity(JSON.parse(readFileSync(path, "utf8")));
  if (platform === "win32") {
    // Once: an icacls run on every start would slow the daemon start down.
    if (!existsSync(marker)) {
      restrict(path);
      writeFileSync(marker, "user-only ACL set\n");
    }
  } else {
    restrict(path);
  }
  return id;
}

/**
 * Write a new identity: a temporary file in the user-only staging directory, restricted to the
 * user itself as well, then renamed into place (a rename on one volume keeps the file's ACL).
 */
export function saveNewIdentity(
  path: string,
  id: DeviceIdentity,
  o: IdentityFileOptions = {},
): void {
  const platform = o.platform ?? process.platform;
  const restrict = o.restrict ?? ((f: string) => restrictToUser(f, platform));
  const tmp = joinPath(keyStagingDir(path, o, platform), `${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(serializeIdentity(id))}\n`, { mode: 0o600, flag: "wx" });
    restrict(tmp);
    renameRetrying(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  if (platform === "win32") writeFileSync(`${path}.acl`, "user-only ACL set\n");
}

/** SQLite state of the relay client, in its own file so it never touches the session store. */
export class RelayState implements ReplayGuard {
  private handle?: DatabaseSync;

  /**
   * The file is created only when there is something to keep. Creating it (WAL mode and the
   * schema) costs tens of milliseconds of disk syncs, which a daemon that never uses the relay
   * should not pay at every start.
   */
  constructor(private readonly path: string) {}

  /** The open database, created on first write. */
  private get db(): DatabaseSync {
    return this.handle ?? this.open();
  }

  /** The database for a read: undefined while the file does not exist, which reads as empty. */
  private get reader(): DatabaseSync | undefined {
    return this.handle ?? (existsSync(this.path) ? this.open() : undefined);
  }

  private open(): DatabaseSync {
    const path = this.path;
    const db = new DatabaseSync(path);
    // As the session store: WAL with NORMAL sync stays consistent after a crash, and syncs once per
    // checkpoint instead of once per transaction.
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA busy_timeout = 5000");
    migrate(db, RELAY_MIGRATIONS);
    // The WAL and shared-memory files hold recent pages of the database, so they get the same mode.
    // On Windows the database inherits the per-user data directory's ACL.
    for (const f of [path, `${path}-wal`, `${path}-shm`]) restrictIfPresent(f);
    this.handle = db;
    return db;
  }

  close(): void {
    this.handle?.close();
    this.handle = undefined;
  }

  /** The migrations relay.db has had; none while the file does not exist. */
  migrationNames(): string[] {
    const db = this.reader;
    return db ? migrationNames(db) : [];
  }

  private get(key: string): string | undefined {
    const r = this.reader?.prepare("SELECT value FROM kv WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return r?.value;
  }

  private set(key: string, value: string | undefined): void {
    if (value === undefined) this.reader?.prepare("DELETE FROM kv WHERE key = ?").run(key);
    else
      this.db
        .prepare(
          "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = ?",
        )
        .run(key, value, value);
  }

  /** The device list, or undefined when this device has none yet. Verified by the caller. */
  chain(): ChainEntry[] | undefined {
    const raw = this.get("chain");
    return raw === undefined ? undefined : (JSON.parse(raw) as ChainEntry[]);
  }

  setChain(chain: ChainEntry[] | undefined): void {
    this.set("chain", chain === undefined ? undefined : JSON.stringify(chain));
  }

  /** The login (account and reset counter) this device's list was last known good under. */
  chainSource(): { sub: string; rep: number } | undefined {
    const raw = this.get("chain_source");
    return raw === undefined ? undefined : (JSON.parse(raw) as { sub: string; rep: number });
  }

  setChainSource(source: { sub: string; rep: number } | undefined): void {
    this.set("chain_source", source === undefined ? undefined : JSON.stringify(source));
  }

  /** An unresolved disagreement about the device list, until the owner accepts a head. */
  conflict(): DeviceListConflict | undefined {
    const raw = this.get("conflict");
    return raw === undefined ? undefined : (JSON.parse(raw) as DeviceListConflict);
  }

  setConflict(c: DeviceListConflict | undefined): void {
    this.set("conflict", c === undefined ? undefined : JSON.stringify(c));
  }

  /** Linked computers whose person signed out, until they are heard from again. */
  signedOut(): DeviceId[] {
    const raw = this.get("signed_out");
    return raw === undefined ? [] : (JSON.parse(raw) as DeviceId[]);
  }

  setSignedOut(devices: DeviceId[]): void {
    this.set("signed_out", devices.length === 0 ? undefined : JSON.stringify(devices));
  }

  /* ---- link requests ---- */

  /** Records a refusal of a new computer and returns how many of any came in the last `windowMs`. */
  refuse(device: DeviceId, now: number, windowMs: number): number {
    this.db.prepare("INSERT INTO link_refusal (device_id, at) VALUES (?, ?)").run(device, now);
    this.db.prepare("DELETE FROM link_refusal WHERE at < ?").run(now - windowMs);
    const r = this.db
      .prepare("SELECT COUNT(*) AS n FROM link_refusal WHERE at >= ?")
      .get(now - windowMs) as { n: number };
    return r.n;
  }

  /** Every new computer is ignored until this time (Unix ms), or 0. */
  mutedAllUntil(): number {
    return Number(this.get("link_mute_all") ?? 0);
  }

  muteAll(until: number): void {
    this.set("link_mute_all", String(until));
  }

  /** Was this new computer refused within the last `muteMs`. */
  muted(device: DeviceId, now: number, muteMs: number): boolean {
    const r = this.reader
      ?.prepare("SELECT 1 AS x FROM link_refusal WHERE device_id = ? AND at > ?")
      .get(device, now - muteMs);
    return r !== undefined;
  }

  /* ---- computers linked from the web ---- */

  /** Notes a web add on first sight. True when it was new. */
  noteWebAdd(device: DeviceId, now: number): boolean {
    const r = this.db
      .prepare("INSERT OR IGNORE INTO web_add (device_id, seen_at) VALUES (?, ?)")
      .run(device, now);
    return r.changes > 0;
  }

  /** When this computer first saw the web add, and whether Keep it ended the hold. */
  webAdd(device: DeviceId): { seenAt: number; kept: boolean } | undefined {
    const r = this.reader
      ?.prepare("SELECT seen_at, kept FROM web_add WHERE device_id = ?")
      .get(device) as { seen_at: number; kept: number } | undefined;
    return r ? { seenAt: r.seen_at, kept: r.kept === 1 } : undefined;
  }

  keepWebAdd(device: DeviceId): void {
    this.reader?.prepare("UPDATE web_add SET kept = 1 WHERE device_id = ?").run(device);
  }

  /* ---- held messages ---- */

  hold(id: string, from: DeviceId, payload: unknown, since: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO held (id, from_device, payload, since) VALUES (?, ?, ?, ?)")
      .run(id, from, JSON.stringify(payload), since);
  }

  heldCount(from: DeviceId): number {
    const r = this.reader
      ?.prepare("SELECT COUNT(*) AS n FROM held WHERE from_device = ?")
      .get(from);
    return (r as { n: number } | undefined)?.n ?? 0;
  }

  /** Held messages, oldest first; from one device, or all. */
  held(from?: DeviceId): { id: string; from: DeviceId; payload: unknown; since: number }[] {
    const db = this.reader;
    if (!db) return [];
    const rows = (
      from === undefined
        ? db.prepare("SELECT * FROM held ORDER BY since, id").all()
        : db.prepare("SELECT * FROM held WHERE from_device = ? ORDER BY since, id").all(from)
    ) as { id: string; from_device: string; payload: string; since: number }[];
    return rows.map((r) => ({
      id: r.id,
      from: r.from_device as DeviceId,
      payload: JSON.parse(r.payload) as unknown,
      since: r.since,
    }));
  }

  unhold(id: string): void {
    this.reader?.prepare("DELETE FROM held WHERE id = ?").run(id);
  }

  /* ---- remote session aliases ---- */

  /** The local id for a session on another device, made on first use. */
  alias(device: DeviceId, remote: SessionId): SessionId {
    const row = this.db
      .prepare("SELECT alias FROM alias WHERE device_id = ? AND remote_id = ?")
      .get(device, remote) as { alias: string } | undefined;
    if (row) return row.alias as SessionId;
    const id = newSessionId();
    this.db
      .prepare("INSERT INTO alias (alias, device_id, remote_id) VALUES (?, ?, ?)")
      .run(id, device, remote);
    return id;
  }

  /** The device and remote id behind a local alias. */
  unalias(alias: string): { device: DeviceId; remote: SessionId } | undefined {
    const row = this.reader
      ?.prepare("SELECT device_id, remote_id FROM alias WHERE alias = ?")
      .get(alias) as { device_id: string; remote_id: string } | undefined;
    return row
      ? { device: row.device_id as DeviceId, remote: row.remote_id as SessionId }
      : undefined;
  }

  deviceName(): string | undefined {
    return this.get("device_name");
  }

  setDeviceName(name: string): void {
    this.set("device_name", name);
  }

  /** Run `f` in one SQLite transaction: all of its writes happen, or none. */
  atomically(f: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      f();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /* ---- ReplayGuard ---- */

  has(id: string): boolean {
    return this.reader?.prepare("SELECT 1 AS x FROM seen WHERE id = ?").get(id) !== undefined;
  }

  add(id: string, ts: number): void {
    this.db.prepare("INSERT OR IGNORE INTO seen (id, ts) VALUES (?, ?)").run(id, ts);
  }

  /** Forget ids that are too old to be accepted again anyway. */
  pruneSeen(nowMs: number): void {
    const before = nowMs - ENVELOPE_MAX_AGE_MS - ENVELOPE_MAX_FUTURE_MS;
    this.reader?.prepare("DELETE FROM seen WHERE ts < ?").run(before);
  }
}
