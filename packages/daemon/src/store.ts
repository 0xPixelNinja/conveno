import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { MailboxEntry, MailboxState } from "@conveno/core";
import {
  type AutoPauseReason,
  type CliKind,
  type DeliveryTier,
  type DeviceId,
  DeviceId as DeviceIdSchema,
  Message,
  type MessageId,
  newDeviceId,
  type Session,
  type SessionId,
  type SessionStatus,
} from "@conveno/protocol";
import { TICKET_MIGRATION, TicketStore } from "./tickets-store.js";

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
  /** The CLI's own session id, reported by a hook. */
  cliSessionId?: string;
  /** The CLI's transcript file, reported by a hook. */
  transcriptPath?: string;
  /** False when the owner turned peek off. Absent means on. */
  peekable?: boolean;
  status: SessionStatus;
  statusText?: string;
  deliveryTier: DeliveryTier;
  spawnedBy?: SessionId;
  spawned: boolean;
  spawnDepth: number;
  /** Auto mode on. */
  auto: boolean;
  /** The owner set `auto` with `conveno auto`; a task from the orchestrator does not change it then. */
  autoExplicit: boolean;
  /** Set while auto mode is paused, with the reason. */
  autoPausedAt?: string;
  autoPausedBy?: AutoPauseReason;
  /** This session's own auto-mode limit. */
  autoLimit?: number;
  /** When the orchestrator last resumed this session's auto mode (it may once per window). */
  autoOrchResumedAt?: string;
  /** ISO times of recent automatic turns, oldest first (the limit's window). */
  autoRuns: string[];
  /** Hops of the turn in progress when Conveno started it; 0 for a turn a person started. */
  turnHops: number;
  startedAt: string;
  lastSeenAt: string;
}

export const MIGRATIONS: { name: string; sql: string }[] = [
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
  TICKET_MIGRATION,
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
    auto: r.auto === 1,
    autoExplicit: r.auto_explicit === 1,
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
  const cliSessionId = str(r.cli_session_id);
  if (cliSessionId !== undefined) row.cliSessionId = cliSessionId;
  const transcriptPath = str(r.transcript_path);
  if (transcriptPath !== undefined) row.transcriptPath = transcriptPath;
  if (r.peekable === 0) row.peekable = false;
  const statusText = str(r.status_text);
  if (statusText !== undefined) row.statusText = statusText;
  const spawnedBy = str(r.spawned_by);
  if (spawnedBy !== undefined) row.spawnedBy = spawnedBy as SessionId;
  const pausedAt = str(r.auto_paused_at);
  if (pausedAt !== undefined) row.autoPausedAt = pausedAt;
  const pausedBy = str(r.auto_paused_by);
  if (pausedBy === "limit") row.autoPausedBy = pausedBy;
  const limit = num(r.auto_limit);
  if (limit !== undefined) row.autoLimit = limit;
  const orchResumedAt = str(r.auto_orch_resumed_at);
  if (orchResumedAt !== undefined) row.autoOrchResumedAt = orchResumedAt;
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
    auto: row.auto,
    startedAt: row.startedAt,
    lastSeenAt: row.lastSeenAt,
  };
  if (row.autoPausedAt !== undefined) s.autoPausedAt = row.autoPausedAt;
  if (row.autoPausedBy !== undefined) s.autoPausedBy = row.autoPausedBy;
  if (row.autoLimit !== undefined) s.autoLimit = row.autoLimit;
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
  // Shown only when off, so a session list stays as it was for sessions nobody switched.
  if (row.peekable === false) s.peekable = false;
  if (row.spawnedBy !== undefined) s.spawnedBy = row.spawnedBy;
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
  return entry;
}

/** SQLite persistence. All methods are synchronous; callers group writes with `tx`. */
export class Store {
  readonly db: DatabaseSync;
  readonly tickets: TicketStore;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.migrate();
    this.tickets = new TicketStore(this.db);
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: SQLInputValue[]): void {
    this.db.prepare(sql).run(...params);
  }

  private migrate(): void {
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const done = new Set(this.all("SELECT name FROM migrations").map((r) => r.name as string));
    for (const m of MIGRATIONS) {
      if (done.has(m.name)) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.run(
          "INSERT INTO migrations (name, applied_at) VALUES (?, ?)",
          m.name,
          new Date().toISOString(),
        );
      });
    }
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
    return this.all("SELECT name FROM migrations ORDER BY name").map((r) => r.name as string);
  }

  /** The device id of this machine, generated on first start. */
  deviceId(): DeviceId {
    const r = this.all("SELECT value FROM meta WHERE key = 'device_id'")[0];
    if (r) return DeviceIdSchema.parse(r.value);
    const id = newDeviceId();
    this.run("INSERT INTO meta (key, value) VALUES ('device_id', ?)", id);
    return id;
  }

  /* ---- sessions ---- */

  insertSession(s: SessionRow): void {
    this.run(
      `INSERT INTO sessions (id, name, cli, cli_version, device_id, cwd, repo_root, repo_remote_hash,
        pid, host_pid, host_pids, status, status_text, delivery_tier, spawned_by, spawned, spawn_depth,
        auto, auto_explicit, auto_paused_at, auto_paused_by, auto_limit, auto_runs, turn_hops,
        started_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      s.auto ? 1 : 0,
      s.autoExplicit ? 1 : 0,
      s.autoPausedAt ?? null,
      s.autoPausedBy ?? null,
      s.autoLimit ?? null,
      JSON.stringify(s.autoRuns),
      s.turnHops,
      s.startedAt,
      s.lastSeenAt,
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
      auto?: boolean;
      autoExplicit?: boolean;
      /** `null` clears the pause (set both). */
      autoPausedAt?: string | null;
      autoPausedBy?: AutoPauseReason | null;
      autoLimit?: number | null;
      autoOrchResumedAt?: string;
      autoRuns?: string[];
      turnHops?: number;
      cliSessionId?: string | null;
      transcriptPath?: string | null;
      peekable?: boolean;
    },
  ): void {
    const sets: string[] = [];
    const vals: SQLInputValue[] = [];
    if (fields.auto !== undefined) {
      sets.push("auto = ?");
      vals.push(fields.auto ? 1 : 0);
    }
    if (fields.autoExplicit !== undefined) {
      sets.push("auto_explicit = ?");
      vals.push(fields.autoExplicit ? 1 : 0);
    }
    if (fields.autoPausedAt !== undefined) {
      sets.push("auto_paused_at = ?");
      vals.push(fields.autoPausedAt);
    }
    if (fields.autoPausedBy !== undefined) {
      sets.push("auto_paused_by = ?");
      vals.push(fields.autoPausedBy);
    }
    if (fields.autoLimit !== undefined) {
      sets.push("auto_limit = ?");
      vals.push(fields.autoLimit);
    }
    if (fields.autoOrchResumedAt !== undefined) {
      sets.push("auto_orch_resumed_at = ?");
      vals.push(fields.autoOrchResumedAt);
    }
    if (fields.turnHops !== undefined) {
      sets.push("turn_hops = ?");
      vals.push(fields.turnHops);
    }
    if (fields.autoRuns !== undefined) {
      sets.push("auto_runs = ?");
      vals.push(JSON.stringify(fields.autoRuns));
    }
    if (fields.cliSessionId !== undefined) {
      sets.push("cli_session_id = ?");
      vals.push(fields.cliSessionId);
    }
    if (fields.transcriptPath !== undefined) {
      sets.push("transcript_path = ?");
      vals.push(fields.transcriptPath);
    }
    if (fields.peekable !== undefined) {
      sets.push("peekable = ?");
      vals.push(fields.peekable ? 1 : 0);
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

  setHolder(id: SessionId | null): void {
    this.run("UPDATE orchestrator SET session_id = ? WHERE slot = 1", id);
  }

  /* ---- messages and mailbox ---- */

  /** `hops`: automatic turns behind the message (the auto-mode limit counts them). */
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

  /** Start a new chain for the messages queued for a session: their hops go back to 0. */
  resetQueuedHops(sessionId: SessionId): void {
    this.run("UPDATE mailbox SET hops = 0 WHERE session_id = ? AND state = 'queued'", sessionId);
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

  /** Remove a session, its mailbox, and any message no mailbox refers to any more. */
  deleteSession(id: string): void {
    this.tickets.forgetSession(id as SessionId);
    this.run("DELETE FROM mailbox WHERE session_id = ?", id);
    this.run("DELETE FROM messages WHERE id NOT IN (SELECT message_id FROM mailbox)");
    this.run("DELETE FROM sessions WHERE id = ?", id);
  }

  /**
   * Trim a mailbox nobody else cleans up: delete handled entries (anything but queued) that are
   * beyond the newest `keep` entries or were last touched before `olderThanIso`. Queued entries
   * stay. Returns how many were deleted.
   */
  pruneMailbox(sessionId: SessionId, keep: number, olderThanIso: string): number {
    const res = this.db
      .prepare(
        `DELETE FROM mailbox WHERE session_id = ? AND state <> 'queued' AND (
           message_id NOT IN (SELECT message_id FROM mailbox WHERE session_id = ?
                              ORDER BY message_id DESC LIMIT ?)
           OR COALESCE(read_at, delivered_at, queued_at) < ?)`,
      )
      .run(sessionId, sessionId, keep, olderThanIso);
    const n = Number(res.changes);
    if (n > 0) this.run("DELETE FROM messages WHERE id NOT IN (SELECT message_id FROM mailbox)");
    return n;
  }

  /**
   * Messages a session received (it has a mailbox entry) or sent, newest first, optionally only
   * those older than `before`. Message ids are ULIDs, so id order is time order.
   */
  messagesOf(sessionId: SessionId, limit: number, before?: MessageId): Message[] {
    const rows = this.all(
      `SELECT m.json FROM messages m
       WHERE (m.id IN (SELECT message_id FROM mailbox WHERE session_id = ?)
              OR json_extract(m.json, '$.from') = ?)
         ${before ? "AND m.id < ?" : ""}
       ORDER BY m.id DESC LIMIT ?`,
      ...(before ? [sessionId, sessionId, before, limit] : [sessionId, sessionId, limit]),
    );
    return rows.map((r) => Message.parse(JSON.parse(r.json as string)));
  }

  /** Mailbox entries of one session, optionally limited to the given states or message ids. */
  entries(
    sessionId: SessionId,
    filter: { states?: MailboxState[]; ids?: readonly MessageId[] } = {},
  ): MailboxEntry[] {
    let sql = `SELECT m.json, b.state, b.queued_at, b.delivered_at, b.read_at, b.acked_at, b.hops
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
      `UPDATE mailbox SET state = ?, delivered_at = ?, read_at = ?, acked_at = ?
       WHERE session_id = ? AND message_id = ?`,
      e.state,
      e.deliveredAt ?? null,
      e.readAt ?? null,
      e.ackedAt ?? null,
      sessionId,
      e.message.id,
    );
  }
}
