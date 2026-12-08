import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { MailboxEntry, MailboxState } from "@conveno/core";
import {
  type CliKind,
  type DeliveryTier,
  type DeviceId,
  DeviceId as DeviceIdSchema,
  Message,
  type MessageId,
  newDeviceId,
  OWNER_SESSION_ID,
  type Session,
  type SessionId,
  type SessionStatus,
} from "@conveno/protocol";
import { type Migration, migrate, migrationNames } from "./migrate.js";

/** One row of the `sessions` table, in the shape the daemon works with. */
export interface SessionRow {
  id: SessionId;
  name: string;
  cli: CliKind;
  cliVersion?: string;
  deviceId: DeviceId;
  cwd: string;
  repoRoot?: string;
  repoRemoteUrlHash?: string;
  pid?: number;
  hostPid?: number;
  /** The MCP server's raw ancestor chain, nearest first. */
  hostPids?: number[];
  status: SessionStatus;
  statusText?: string;
  deliveryTier: DeliveryTier;
  spawnedBy?: SessionId;
  spawned: boolean;
  spawnDepth: number;
  /** ISO times of recent automatic turns, oldest first (the wake rate window). */
  autoRuns: string[];
  /** Hops of the turn in progress when Conveno started it; 0 for a turn a person started. */
  turnHops: number;
  /** The CLI's own id for the session (`Session.nativeId`). */
  nativeId?: string;
  /** A desktop app of the CLI (`Session.variant`). */
  variant?: "app";
  /** Missed its heartbeats since then (`Session.awaySince`). */
  awaySince?: string;
  /** Who it reports to (`Session.reportsTo`). */
  reportsTo?: SessionId;
  /** Its spawner held the lead role when it started it: a swap hands it to the new lead. */
  spawnedAsLead?: boolean;
  /** Ended for good (a Codex SessionEnd, an ACP host that exited): never adopted or revived. */
  retiredAt?: string;
  startedAt: string;
  lastSeenAt: string;
}

export const MIGRATIONS: Migration[] = [
  {
    name: "001_initial",
    sql: `
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cli TEXT NOT NULL,
        cli_version TEXT,
        device_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        repo_root TEXT,
        repo_remote_hash TEXT,
        pid INTEGER,
        host_pid INTEGER,
        status TEXT NOT NULL,
        status_text TEXT,
        delivery_tier TEXT NOT NULL,
        spawned_by TEXT,
        spawn_depth INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX sessions_host_pid ON sessions (host_pid);
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
      CREATE TABLE mailbox (
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        state TEXT NOT NULL,
        queued_at TEXT NOT NULL,
        delivered_at TEXT,
        read_at TEXT,
        acked_at TEXT,
        PRIMARY KEY (session_id, message_id)
      );
      CREATE INDEX mailbox_state ON mailbox (session_id, state);
      CREATE TABLE orchestrator (
        slot INTEGER PRIMARY KEY CHECK (slot = 1),
        session_id TEXT
      );
      INSERT INTO orchestrator (slot, session_id) VALUES (1, NULL);
    `,
  },
  {
    // The raw ancestor chain of the MCP server, next to the exact host pid (JSON array, nearest first).
    name: "002_host_pids",
    sql: `
      ALTER TABLE sessions ADD COLUMN host_pids TEXT;
      UPDATE sessions SET host_pids = '[' || host_pid || ']' WHERE host_pid IS NOT NULL;
    `,
  },
  {
    // Started by conveno spawn or spawn_session (spawned_by only names an agent requester).
    name: "003_spawned",
    sql: `
      ALTER TABLE sessions ADD COLUMN spawned INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Auto mode and its limit. `auto_runs` is a JSON array of ISO times; `hops` counts
    // the automatic turns behind a queued message.
    name: "004_auto_mode",
    sql: `
      ALTER TABLE sessions ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sessions ADD COLUMN auto_explicit INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sessions ADD COLUMN auto_paused_at TEXT;
      ALTER TABLE sessions ADD COLUMN auto_paused_by TEXT;
      ALTER TABLE sessions ADD COLUMN auto_limit INTEGER;
      ALTER TABLE sessions ADD COLUMN auto_orch_resumed_at TEXT;
      ALTER TABLE sessions ADD COLUMN auto_runs TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE sessions ADD COLUMN turn_hops INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE mailbox ADD COLUMN hops INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // What `peek` needs: the CLI's own session id and transcript file (from hooks), and the owner's switch.
    name: "005_peek_metadata",
    sql: `
      ALTER TABLE sessions ADD COLUMN cli_session_id TEXT;
      ALTER TABLE sessions ADD COLUMN transcript_path TEXT;
      ALTER TABLE sessions ADD COLUMN peekable INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    // Tickets, the owner's mailbox, the manual auto-mode switch and peek are gone. Drop what only
    // they used.
    name: "006_cleanup",
    sql: `
      DROP TABLE IF EXISTS tickets;
      DROP TABLE IF EXISTS permission_relay;
      DELETE FROM mailbox WHERE session_id = '${OWNER_SESSION_ID}';
      DELETE FROM messages WHERE id NOT IN (SELECT message_id FROM mailbox);
      ALTER TABLE sessions DROP COLUMN auto;
      ALTER TABLE sessions DROP COLUMN auto_explicit;
      ALTER TABLE sessions DROP COLUMN auto_paused_at;
      ALTER TABLE sessions DROP COLUMN auto_paused_by;
      ALTER TABLE sessions DROP COLUMN auto_limit;
      ALTER TABLE sessions DROP COLUMN auto_orch_resumed_at;
      ALTER TABLE sessions DROP COLUMN peekable;
      ALTER TABLE sessions DROP COLUMN cli_session_id;
      ALTER TABLE sessions DROP COLUMN transcript_path;
    `,
  },
  {
    // The CLI's own session id (Codex's thread id), set by its hooks.
    name: "007_native_id",
    sql: `
      ALTER TABLE sessions ADD COLUMN native_id TEXT;
      CREATE INDEX sessions_native_id ON sessions (native_id);
    `,
  },
  {
    // The Antigravity desktop app registers as its own kind of session.
    name: "008_variant",
    sql: "ALTER TABLE sessions ADD COLUMN variant TEXT;",
  },
  {
    // What the recipient's tool reported after taking a message: held, refused or unknown.
    name: "009_delivery_outcome",
    sql: `
      ALTER TABLE mailbox ADD COLUMN outcome TEXT;
      ALTER TABLE mailbox ADD COLUMN outcome_at TEXT;
      ALTER TABLE mailbox ADD COLUMN outcome_detail TEXT;
    `,
  },
  {
    // A stable identity and a durable lead: away instead of offline, who a helper reports to, a
    // retired mark that survives a restart, the lead's epoch, aliases for merged ids, and the
    // person's open questions and done watches, which used to live in memory only.
    name: "010_lead_identity",
    sql: `
      ALTER TABLE sessions ADD COLUMN away_since TEXT;
      ALTER TABLE sessions ADD COLUMN reports_to TEXT;
      ALTER TABLE sessions ADD COLUMN spawned_as_lead INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sessions ADD COLUMN retired_at TEXT;
      UPDATE sessions SET reports_to = spawned_by WHERE spawned_by IS NOT NULL;
      ALTER TABLE orchestrator ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orchestrator ADD COLUMN assigned_at TEXT;
      ALTER TABLE orchestrator ADD COLUMN assigned_via TEXT;
      CREATE TABLE session_alias (
        old_id TEXT PRIMARY KEY,
        new_id TEXT NOT NULL,
        until TEXT NOT NULL
      );
      CREATE TABLE needs (
        session_id TEXT NOT NULL,
        need_id TEXT NOT NULL,
        ord INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (session_id, need_id)
      );
      CREATE TABLE done_watch (
        target TEXT NOT NULL,
        watcher TEXT NOT NULL,
        PRIMARY KEY (target, watcher)
      );
    `,
  },
  {
    // The tasks a lead gave its helpers stay open across a restart, so a result that comes after
    // one still reaches the lead.
    name: "011_open_tasks",
    sql: `
      CREATE TABLE open_tasks (
        session_id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
    `,
  },
];

type Row = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

function pidList(v: unknown): number[] | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const list: unknown = JSON.parse(v);
    if (!Array.isArray(list)) return undefined;
    const pids = list.filter((p): p is number => Number.isInteger(p) && p > 0);
    return pids.length > 0 ? pids : undefined;
  } catch {
    return undefined;
  }
}

function isoList(v: unknown): string[] {
  if (typeof v !== "string") return [];
  try {
    const list: unknown = JSON.parse(v);
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function toSessionRow(r: Row): SessionRow {
  const row: SessionRow = {
    id: r.id as SessionId,
    name: r.name as string,
    cli: r.cli as CliKind,
    deviceId: r.device_id as DeviceId,
    cwd: r.cwd as string,
    status: r.status as SessionStatus,
    deliveryTier: r.delivery_tier as DeliveryTier,
    spawned: r.spawned === 1,
    spawnDepth: r.spawn_depth as number,
    autoRuns: isoList(r.auto_runs),
    turnHops: num(r.turn_hops) ?? 0,
    startedAt: r.started_at as string,
    lastSeenAt: r.last_seen_at as string,
  };
  const cliVersion = str(r.cli_version);
  if (cliVersion !== undefined) row.cliVersion = cliVersion;
  const repoRoot = str(r.repo_root);
  if (repoRoot !== undefined) row.repoRoot = repoRoot;
  const hash = str(r.repo_remote_hash);
  if (hash !== undefined) row.repoRemoteUrlHash = hash;
  const pid = num(r.pid);
  if (pid !== undefined) row.pid = pid;
  const hostPid = num(r.host_pid);
  if (hostPid !== undefined) row.hostPid = hostPid;
  const hostPids = pidList(r.host_pids);
  if (hostPids !== undefined) row.hostPids = hostPids;
  const statusText = str(r.status_text);
  if (statusText !== undefined) row.statusText = statusText;
  const spawnedBy = str(r.spawned_by);
  if (spawnedBy !== undefined) row.spawnedBy = spawnedBy as SessionId;
  const nativeId = str(r.native_id);
  if (nativeId !== undefined) row.nativeId = nativeId;
  if (r.variant === "app") row.variant = "app";
  const away = str(r.away_since);
  if (away !== undefined) row.awaySince = away;
  const reportsTo = str(r.reports_to);
  if (reportsTo !== undefined) row.reportsTo = reportsTo as SessionId;
  if (r.spawned_as_lead === 1) row.spawnedAsLead = true;
  const retired = str(r.retired_at);
  if (retired !== undefined) row.retiredAt = retired;
  return row;
}

/** Wire-format session for a stored row. */
export function toSession(row: SessionRow, isOrchestrator: boolean, unreadCount?: number): Session {
  const s: Session = {
    id: row.id,
    name: row.name,
    cli: row.cli,
    deviceId: row.deviceId,
    cwd: row.cwd,
    status: row.status,
    isOrchestrator,
    deliveryTier: row.deliveryTier,
    spawned: row.spawned,
    spawnDepth: row.spawnDepth,
    startedAt: row.startedAt,
    lastSeenAt: row.lastSeenAt,
  };
  if (unreadCount !== undefined) s.unreadCount = unreadCount;
  if (row.cliVersion !== undefined) s.cliVersion = row.cliVersion;
  if (row.repoRoot !== undefined) {
    s.repo =
      row.repoRemoteUrlHash !== undefined
        ? { root: row.repoRoot, remoteUrlHash: row.repoRemoteUrlHash }
        : { root: row.repoRoot };
  }
  if (row.pid !== undefined) s.pid = row.pid;
  if (row.hostPid !== undefined) s.hostPid = row.hostPid;
  if (row.hostPids !== undefined) s.hostPids = row.hostPids;
  if (row.statusText !== undefined) s.statusText = row.statusText;
  if (row.spawnedBy !== undefined) s.spawnedBy = row.spawnedBy;
  if (row.nativeId !== undefined) s.nativeId = row.nativeId;
  if (row.variant !== undefined) s.variant = row.variant;
  if (row.awaySince !== undefined && row.status !== "offline") s.awaySince = row.awaySince;
  if (row.reportsTo !== undefined) s.reportsTo = row.reportsTo;
  return s;
}

function toEntry(r: Row): MailboxEntry {
  const message = Message.parse(JSON.parse(r.json as string));
  const entry: MailboxEntry = {
    message,
    state: r.state as MailboxState,
    queuedAt: r.queued_at as string,
  };
  const d = str(r.delivered_at);
  const rd = str(r.read_at);
  const a = str(r.acked_at);
  if (d) entry.deliveredAt = d;
  if (rd) entry.readAt = rd;
  if (a) entry.ackedAt = a;
  const hops = num(r.hops);
  if (hops !== undefined && hops > 0) entry.hops = hops;
  const outcome = str(r.outcome);
  if (
    outcome === "delivered" ||
    outcome === "held" ||
    outcome === "refused" ||
    outcome === "unknown"
  ) {
    entry.outcome = outcome;
    const oa = str(r.outcome_at);
    const od = str(r.outcome_detail);
    if (oa) entry.outcomeAt = oa;
    if (od) entry.outcomeDetail = od;
  }
  return entry;
}

/** SQLite persistence. All methods are synchronous; callers group writes with `tx`. */
export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    migrate(this.db, MIGRATIONS);
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: SQLInputValue[]): void {
    this.db.prepare(sql).run(...params);
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  close(): void {
    this.db.close();
  }

  migrationNames(): string[] {
    return migrationNames(this.db);
  }

  /** The device id of this machine, generated on first start. */
  deviceId(): DeviceId {
    const r = this.all("SELECT value FROM meta WHERE key = 'device_id'")[0];
    if (r) return DeviceIdSchema.parse(r.value);
    const id = newDeviceId();
    this.run("INSERT INTO meta (key, value) VALUES ('device_id', ?)", id);
    return id;
  }

  /** A value kept in the meta table, or undefined. */
  meta(key: string): string | undefined {
    const r = this.all("SELECT value FROM meta WHERE key = ?", key)[0];
    return r ? String(r.value) : undefined;
  }

  setMeta(key: string, value: string): void {
    this.run(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  /* ---- sessions ---- */

  insertSession(s: SessionRow): void {
    this.run(
      `INSERT INTO sessions (id, name, cli, cli_version, device_id, cwd, repo_root, repo_remote_hash,
        pid, host_pid, host_pids, status, status_text, delivery_tier, spawned_by, spawned, spawn_depth,
        auto_runs, turn_hops, started_at, last_seen_at, variant, reports_to, spawned_as_lead, native_id)
       VALUES (?, ?, ?,?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      s.id,
      s.name,
      s.cli,
      s.cliVersion ?? null,
      s.deviceId,
      s.cwd,
      s.repoRoot ?? null,
      s.repoRemoteUrlHash ?? null,
      s.pid ?? null,
      s.hostPid ?? null,
      s.hostPids ? JSON.stringify(s.hostPids) : null,
      s.status,
      s.statusText ?? null,
      s.deliveryTier,
      s.spawnedBy ?? null,
      s.spawned ? 1 : 0,
      s.spawnDepth,
      JSON.stringify(s.autoRuns),
      s.turnHops,
      s.startedAt,
      s.lastSeenAt,
      s.variant ?? null,
      s.reportsTo ?? null,
      s.spawnedAsLead ? 1 : 0,
      s.nativeId ?? null,
    );
  }

  getSession(id: string): SessionRow | undefined {
    const r = this.all("SELECT * FROM sessions WHERE id = ?", id)[0];
    return r ? toSessionRow(r) : undefined;
  }

  /** Every session, oldest first (ids are monotonic ULIDs). */
  allSessions(): SessionRow[] {
    return this.all("SELECT * FROM sessions ORDER BY started_at, id").map(toSessionRow);
  }

  updateSession(
    id: string,
    fields: {
      name?: string;
      status?: SessionStatus;
      statusText?: string | null;
      lastSeenAt?: string;
      autoRuns?: string[];
      turnHops?: number;
      /** `null` clears it. */
      nativeId?: string | null;
      pid?: number;
      cwd?: string;
      /** The repo moves with the folder: a new root, or `null` for none. Its remote hash is cleared. */
      repoRoot?: string | null;
      variant?: "app";
      /** `null` clears these. */
      awaySince?: string | null;
      reportsTo?: string | null;
      retiredAt?: string | null;
      hostPid?: number | null;
      hostPids?: number[] | null;
      cliVersion?: string;
    },
  ): void {
    const sets: string[] = [];
    const vals: SQLInputValue[] = [];
    if (fields.awaySince !== undefined) {
      sets.push("away_since = ?");
      vals.push(fields.awaySince);
    }
    if (fields.reportsTo !== undefined) {
      sets.push("reports_to = ?");
      vals.push(fields.reportsTo);
    }
    if (fields.retiredAt !== undefined) {
      sets.push("retired_at = ?");
      vals.push(fields.retiredAt);
    }
    if (fields.hostPid !== undefined) {
      sets.push("host_pid = ?");
      vals.push(fields.hostPid);
    }
    if (fields.hostPids !== undefined) {
      sets.push("host_pids = ?");
      vals.push(fields.hostPids === null ? null : JSON.stringify(fields.hostPids));
    }
    if (fields.cliVersion !== undefined) {
      sets.push("cli_version = ?");
      vals.push(fields.cliVersion);
    }
    if (fields.cwd !== undefined) {
      sets.push("cwd = ?");
      vals.push(fields.cwd);
    }
    if (fields.repoRoot !== undefined) {
      sets.push("repo_root = ?", "repo_remote_hash = NULL");
      vals.push(fields.repoRoot);
    }
    if (fields.variant !== undefined) {
      sets.push("variant = ?");
      vals.push(fields.variant);
    }
    if (fields.pid !== undefined) {
      sets.push("pid = ?");
      vals.push(fields.pid);
    }
    if (fields.nativeId !== undefined) {
      sets.push("native_id = ?");
      vals.push(fields.nativeId);
    }
    if (fields.turnHops !== undefined) {
      sets.push("turn_hops = ?");
      vals.push(fields.turnHops);
    }
    if (fields.autoRuns !== undefined) {
      sets.push("auto_runs = ?");
      vals.push(JSON.stringify(fields.autoRuns));
    }
    if (fields.name !== undefined) {
      sets.push("name = ?");
      vals.push(fields.name);
    }
    if (fields.status !== undefined) {
      sets.push("status = ?");
      vals.push(fields.status);
    }
    if (fields.statusText !== undefined) {
      sets.push("status_text = ?");
      vals.push(fields.statusText);
    }
    if (fields.lastSeenAt !== undefined) {
      sets.push("last_seen_at = ?");
      vals.push(fields.lastSeenAt);
    }
    if (sets.length === 0) return;
    this.run(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`, ...vals, id);
  }

  /* ---- orchestrator ---- */

  holder(): SessionId | null {
    const r = this.all("SELECT session_id FROM orchestrator WHERE slot = 1")[0];
    return (str(r?.session_id) as SessionId | undefined) ?? null;
  }

  /** Change the holder. A real change bumps the epoch and records when and how. */
  setHolder(id: SessionId | null, via = "unknown", at = new Date().toISOString()): void {
    if (this.holder() === id) return;
    this.run(
      "UPDATE orchestrator SET session_id = ?, epoch = epoch + 1, assigned_at = ?, assigned_via = ? WHERE slot = 1",
      id,
      at,
      via,
    );
  }

  /** Grows with every change of holder. */
  leadEpoch(): number {
    const r = this.all("SELECT epoch FROM orchestrator WHERE slot = 1")[0];
    return num(r?.epoch) ?? 0;
  }

  /* ---- aliases ---- */

  /** Messages and references to `oldId` reach `newId` until `until`. */
  setAlias(oldId: string, newId: string, until: string): void {
    this.run(
      "INSERT INTO session_alias (old_id, new_id, until) VALUES (?, ?, ?) ON CONFLICT(old_id) DO UPDATE SET new_id = excluded.new_id, until = excluded.until",
      oldId,
      newId,
      until,
    );
    // Aliases that pointed at the old id now point at the new one.
    this.run("UPDATE session_alias SET new_id = ? WHERE new_id = ?", newId, oldId);
  }

  aliasOf(oldId: string): SessionId | undefined {
    const r = this.all("SELECT new_id FROM session_alias WHERE old_id = ?", oldId)[0];
    return str(r?.new_id) as SessionId | undefined;
  }

  pruneAliases(now: string): void {
    this.run("DELETE FROM session_alias WHERE until <= ?", now);
  }

  /* ---- needs and done watches (restored after a restart) ---- */

  saveNeeds(sessionId: string, needs: readonly unknown[]): void {
    this.run("DELETE FROM needs WHERE session_id = ?", sessionId);
    needs.forEach((n, i) => {
      this.run(
        "INSERT INTO needs (session_id, need_id, ord, json) VALUES (?, ?, ?, ?)",
        sessionId,
        String((n as { id: string }).id),
        i,
        JSON.stringify(n),
      );
    });
  }

  allNeeds(): { sessionId: string; json: string }[] {
    return this.all("SELECT session_id, json FROM needs ORDER BY session_id, ord").map((r) => ({
      sessionId: r.session_id as string,
      json: r.json as string,
    }));
  }

  saveWatch(target: string, watcher: string, on: boolean): void {
    if (on) {
      this.run("INSERT OR IGNORE INTO done_watch (target, watcher) VALUES (?, ?)", target, watcher);
    } else {
      this.run("DELETE FROM done_watch WHERE target = ? AND watcher = ?", target, watcher);
    }
  }

  allWatches(): { target: string; watcher: string }[] {
    return this.all("SELECT target, watcher FROM done_watch").map((r) => ({
      target: r.target as string,
      watcher: r.watcher as string,
    }));
  }

  /** Keep the open tasks of one helper (JSON). An empty list removes them. */
  saveTasks(sessionId: string, json: string | undefined): void {
    if (json === undefined) this.run("DELETE FROM open_tasks WHERE session_id = ?", sessionId);
    else
      this.run(
        "INSERT INTO open_tasks (session_id, json) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET json = excluded.json",
        sessionId,
        json,
      );
  }

  allTasks(): { sessionId: string; json: string }[] {
    return this.all("SELECT session_id, json FROM open_tasks").map((r) => ({
      sessionId: r.session_id as string,
      json: r.json as string,
    }));
  }

  /* ---- messages and mailbox ---- */

  /** `hops`: automatic turns behind the message (the wake limit counts them). */
  insertMessage(message: Message, recipient: SessionId, at: string, hops = 0): void {
    this.run("INSERT INTO messages (id, json) VALUES (?, ?)", message.id, JSON.stringify(message));
    this.run(
      "INSERT INTO mailbox (session_id, message_id, state, queued_at, hops) VALUES (?, ?, 'queued', ?, ?)",
      recipient,
      message.id,
      at,
      hops,
    );
  }

  /** Messages queued for a session that no one has been shown yet. */
  unreadCount(sessionId: SessionId): number {
    const r = this.all(
      "SELECT COUNT(*) AS n FROM mailbox WHERE session_id = ? AND state = 'queued'",
      sessionId,
    )[0];
    return (num(r?.n) ?? 0) as number;
  }

  hasMessage(id: string): boolean {
    return this.all("SELECT 1 AS x FROM messages WHERE id = ?", id).length > 0;
  }

  /**
   * How many messages `from` sent `to` at or after `since` (ISO), other than results the daemon
   * posted for it and daemon notices.
   */
  sentSince(from: string, to: string, since: string): number {
    const r = this.all(
      `SELECT COUNT(*) AS n FROM mailbox b JOIN messages m ON m.id = b.message_id
       WHERE b.session_id = ? AND json_extract(m.json, '$.from') = ?
         AND json_extract(m.json, '$.kind') != 'system'
         AND json_extract(m.json, '$.result') IS NULL AND b.queued_at >= ?`,
      to,
      from,
      since,
    )[0];
    return (num(r?.n) ?? 0) as number;
  }

  /** Move every mailbox entry of `from` to `to`. An entry `to` already has stays as it is. */
  moveMailbox(from: string, to: string): void {
    this.run("UPDATE OR IGNORE mailbox SET session_id = ? WHERE session_id = ?", to, from);
  }

  /** The person typed to this session: what it still holds from a stopped chain starts over. */
  resetQueuedHops(id: string): void {
    this.run(
      "UPDATE mailbox SET hops = 0 WHERE session_id = ? AND state = 'queued' AND hops > 0",
      id,
    );
  }

  /** Move some unread entries of `from` to `to`, keeping their order and hops. */
  moveEntries(from: string, to: string, ids: readonly string[]): void {
    for (const id of ids) {
      this.run(
        "UPDATE OR IGNORE mailbox SET session_id = ? WHERE session_id = ? AND message_id = ?",
        to,
        from,
        id,
      );
    }
  }

  /** Remove a session, its mailbox, and any message no mailbox refers to any more. */
  deleteSession(id: string): void {
    this.run("DELETE FROM needs WHERE session_id = ?", id);
    this.run("DELETE FROM done_watch WHERE target = ? OR watcher = ?", id, id);
    this.run("DELETE FROM open_tasks WHERE session_id = ?", id);
    this.run("DELETE FROM mailbox WHERE session_id = ?", id);
    this.run("DELETE FROM messages WHERE id NOT IN (SELECT message_id FROM mailbox)");
    this.run("DELETE FROM sessions WHERE id = ?", id);
  }

  /**
   * The newest `limit` messages from one session to another, newest first, with who got each.
   * Never system messages, nor ones to or from the owner.
   */
  recentMessages(limit: number): { message: Message; recipient: SessionId }[] {
    return this.all(
      `SELECT m.json, b.session_id FROM mailbox b JOIN messages m ON m.id = b.message_id
       WHERE b.session_id != ? AND json_extract(m.json, '$.kind') != 'system'
         AND json_extract(m.json, '$.from') != ?
       ORDER BY b.queued_at DESC, b.rowid DESC LIMIT ?`,
      OWNER_SESSION_ID,
      OWNER_SESSION_ID,
      limit,
    ).map((r) => ({
      message: Message.parse(JSON.parse(r.json as string)),
      recipient: r.session_id as SessionId,
    }));
  }

  /** Who last sent `sessionId` a message: a session, never the owner or the daemon. */
  lastSenderTo(sessionId: string, daemonId: string): SessionId | undefined {
    const r = this.all(
      `SELECT json_extract(m.json, '$.from') AS sender FROM mailbox b
       JOIN messages m ON m.id = b.message_id
       WHERE b.session_id = ? AND json_extract(m.json, '$.kind') != 'system'
         AND json_extract(m.json, '$.from') NOT IN (?, ?, ?)
       ORDER BY b.queued_at DESC, b.rowid DESC LIMIT 1`,
      sessionId,
      OWNER_SESSION_ID,
      daemonId,
      sessionId,
    )[0];
    return typeof r?.sender === "string" ? (r.sender as SessionId) : undefined;
  }

  /**
   * Mailbox entries of the given messages wherever they went, with their recipient. For
   * `message.status`.
   */
  entriesOf(ids: readonly MessageId[]): { recipient: SessionId; entry: MailboxEntry }[] {
    if (ids.length === 0) return [];
    return this.all(
      `SELECT m.json, b.session_id, b.state, b.queued_at, b.delivered_at, b.read_at, b.acked_at,
         b.hops, b.outcome, b.outcome_at, b.outcome_detail
       FROM mailbox b JOIN messages m ON m.id = b.message_id
       WHERE b.message_id IN (${ids.map(() => "?").join(",")})`,
      ...ids,
    ).map((r) => ({ recipient: r.session_id as SessionId, entry: toEntry(r) }));
  }

  /** Mailbox entries of one session, optionally limited to the given states or message ids. */
  entries(
    sessionId: SessionId,
    filter: { states?: MailboxState[]; ids?: readonly MessageId[] } = {},
  ): MailboxEntry[] {
    let sql = `SELECT m.json, b.state, b.queued_at, b.delivered_at, b.read_at, b.acked_at, b.hops,
         b.outcome, b.outcome_at, b.outcome_detail
       FROM mailbox b JOIN messages m ON m.id = b.message_id WHERE b.session_id = ?`;
    const params: SQLInputValue[] = [sessionId];
    if (filter.states) {
      sql += ` AND b.state IN (${filter.states.map(() => "?").join(",")})`;
      params.push(...filter.states);
    }
    if (filter.ids) {
      sql += ` AND b.message_id IN (${filter.ids.map(() => "?").join(",")})`;
      params.push(...filter.ids);
    }
    return this.all(sql, ...params).map(toEntry);
  }

  saveEntry(sessionId: SessionId, e: MailboxEntry): void {
    this.run(
      `UPDATE mailbox SET state = ?, delivered_at = ?, read_at = ?, acked_at = ?,
         outcome = ?, outcome_at = ?, outcome_detail = ?
       WHERE session_id = ? AND message_id = ?`,
      e.state,
      e.deliveredAt ?? null,
      e.readAt ?? null,
      e.ackedAt ?? null,
      e.outcome ?? null,
      e.outcomeAt ?? null,
      e.outcomeDetail ?? null,
      sessionId,
      e.message.id,
    );
  }
}
