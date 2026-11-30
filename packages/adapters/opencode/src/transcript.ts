import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  asString,
  describeToolCall,
  entriesNewestFirst,
  isRecord,
  notFound,
  type TranscriptEntry,
  type TranscriptEnv,
  type TranscriptQuery,
  type TranscriptReader,
  type TranscriptResult,
  toIso,
} from "@conveno/core";

/**
 * OpenCode keeps sessions in SQLite: `opencode.db` in the XDG data directory, `<data>/opencode/`
 * (`~/.local/share/opencode` unless XDG_DATA_HOME is set; the same on every platform because it
 * uses xdg-basedir). A build from a channel other than latest, beta or prod writes
 * `opencode-<channel>.db`, and OPENCODE_DB overrides the file.
 * reference/src/opencode/packages/core/src/database/database.ts (path),
 * packages/core/src/global.ts (data directory).
 *
 * The tables are `session` (id, directory, parent_id, time_created, time_updated), `message` (id,
 * session_id, time_created, data JSON with `role`) and `part` (id, message_id, data JSON with
 * `type`: text, tool, reasoning, ...). packages/core/src/session/sql.ts, packages/schema/src/v1/session.ts.
 *
 * OpenCode 2.x writes the same file with different tables: `session_v2` (id, directory, parent_id,
 * time_updated), `session_message` (id, session_id, type `user`, `assistant`, `synthetic`, `idle`, ...,
 * time_created, data JSON) and `session_part` (message_id, ordinal, type `text`, `reasoning`, `tool`, data JSON),
 * as `opencode.db` in the same directory on Linux, macOS and Windows (`packages/util/src/global-roots.ts` at
 * v2.4.3: `XDG_DATA_HOME` or `~/.local/share`). A fresh 2.x database has no `session` table; one carried
 * over from 1.x has both, so each file is tried as 2.x first, then as 1.x.
 * reference/src/opencode (v2.4.3) packages/core/src/session/sql.ts, packages/schema/src/session-message.ts.
 * The database is opened read-only and never written.
 */

const dataDir = (env: TranscriptEnv): string =>
  join(env.env.XDG_DATA_HOME?.trim() || join(env.home, ".local", "share"), "opencode");

/** Database files to try, the most recently written first (the write-ahead log counts as a write). */
export async function openCodeDatabases(env: TranscriptEnv): Promise<string[]> {
  const override = env.env.OPENCODE_DB?.trim();
  if (override && override !== ":memory:") {
    return [isAbsolute(override) ? override : join(dataDir(env), override)];
  }
  const files = (await entriesNewestFirst(dataDir(env))).filter(
    (e) => !e.dir && /^opencode(?:-[A-Za-z0-9._-]+)?\.db$/.test(e.name),
  );
  const withWal = await Promise.all(
    files.map(async (f) => {
      const wal = await stat(`${f.path}-wal`).then(
        (s) => s.mtimeMs,
        () => 0,
      );
      return { path: f.path, mtimeMs: Math.max(f.mtimeMs, wal) };
    }),
  );
  return withWal.sort((a, b) => b.mtimeMs - a.mtimeMs).map((f) => f.path);
}

type Row = Record<string, unknown>;

const slash = (p: string): string => p.replace(/\\/g, "/");
const sameDir = (a: string, b: string, platform: NodeJS.Platform): boolean => {
  const norm = (p: string) => {
    const s = slash(p).replace(/\/+$/, "");
    return platform === "win32" ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
};

function json(v: unknown): Record<string, unknown> | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const o: unknown = JSON.parse(v);
    return isRecord(o) ? o : undefined;
  } catch {
    return undefined;
  }
}

/** Entries for one message: its role and its parts. Exported for tests. */
export function messageEntries(
  role: string,
  createdMs: unknown,
  parts: readonly Record<string, unknown>[],
): TranscriptEntry[] {
  if (role !== "user" && role !== "assistant") return [];
  const at = toIso(createdMs);
  const stamp = at ? { at } : {};
  const out: TranscriptEntry[] = [];
  for (const p of parts) {
    if (p.type === "text") {
      // `synthetic` text is injected by the CLI (reminders, file contents), not typed or answered.
      if (p.synthetic === true || p.ignored === true) continue;
      const text = asString(p.text);
      if (text) out.push({ role, text, ...stamp });
    } else if (p.type === "tool") {
      const state = isRecord(p.state) ? p.state : {};
      out.push({
        role: "tool",
        text: describeToolCall(asString(p.tool) ?? "tool", state.input),
        ...stamp,
      });
      const result = asString(state.output) ?? asString(state.error);
      if (result !== undefined && result !== "") out.push({ role: "tool", text: result, ...stamp });
    }
    // reasoning, step markers, snapshots and file attachments are not the conversation.
  }
  return out;
}

type Db = {
  prepare(sql: string): { all(...p: (string | number)[]): Row[] };
  close(): void;
};

async function openReadOnly(path: string): Promise<Db> {
  // Loaded here, not at the top: the module is part of the `conveno` command, and importing
  // node:sqlite there would print an experimental-feature warning on every run.
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(path, { readOnly: true }) as unknown as Db;
}

function findSessionV1(db: Db, q: TranscriptQuery, platform: NodeJS.Platform): string | undefined {
  if (q.cliSessionId) {
    const r = db.prepare("SELECT id FROM session WHERE id = ?").all(q.cliSessionId)[0];
    return asString(r?.id);
  }
  const since = Date.parse(q.startedAt);
  const floor = Number.isFinite(since) ? since - 5_000 : 0;
  const rows = db
    .prepare(
      "SELECT id, directory FROM session WHERE parent_id IS NULL AND time_updated >= ? ORDER BY time_updated DESC LIMIT 200",
    )
    .all(floor);
  return asString(rows.find((r) => sameDir(asString(r.directory) ?? "", q.cwd, platform))?.id);
}

function readSessionV1(
  db: Db,
  sessionId: string,
  n: number,
): { entries: TranscriptEntry[]; more: boolean } {
  // A message holds several entries (text and tool calls), so fetch more messages than turns wanted.
  const fetch = n * 4 + 20;
  const messages = db
    .prepare(
      "SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT ?",
    )
    .all(sessionId, fetch + 1)
    .reverse();
  const more = messages.length > fetch;
  const used = more ? messages.slice(1) : messages;
  const entries: TranscriptEntry[] = [];
  for (const m of used) {
    const data = json(m.data);
    const role = asString(data?.role);
    if (!role) continue;
    const parts = db
      .prepare("SELECT data FROM part WHERE message_id = ? ORDER BY id")
      .all(asString(m.id) ?? "")
      .map((p) => json(p.data))
      .filter((p): p is Record<string, unknown> => p !== undefined);
    entries.push(...messageEntries(role, m.time_created, parts));
  }
  return { entries: entries.slice(-n), more: more || entries.length > n };
}

const hasTable = (db: Db, name: string): boolean =>
  db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").all(name)
    .length > 0;

function findSessionV2(db: Db, q: TranscriptQuery, platform: NodeJS.Platform): string | undefined {
  if (q.cliSessionId) {
    const r = db.prepare("SELECT id FROM session_v2 WHERE id = ?").all(q.cliSessionId)[0];
    return asString(r?.id);
  }
  const since = Date.parse(q.startedAt);
  const floor = Number.isFinite(since) ? since - 5_000 : 0;
  const rows = db
    .prepare(
      "SELECT id, directory FROM session_v2 WHERE parent_id IS NULL AND time_updated >= ? ORDER BY time_updated DESC LIMIT 200",
    )
    .all(floor);
  return asString(rows.find((r) => sameDir(asString(r.directory) ?? "", q.cwd, platform))?.id);
}

/** Entries for one 2.x message: user text, or the text and tool parts of an assistant message. Exported for tests. */
export function messageEntriesV2(
  type: string,
  createdMs: unknown,
  data: Record<string, unknown> | undefined,
  parts: readonly Record<string, unknown>[],
): TranscriptEntry[] {
  const at = toIso(createdMs);
  const stamp = at ? { at } : {};
  if (type === "user") {
    const text = asString(data?.text);
    return text ? [{ role: "user", text, ...stamp }] : [];
  }
  if (type !== "assistant") return []; // synthetic, idle, shell, compaction: not the conversation
  const out: TranscriptEntry[] = [];
  for (const p of parts) {
    if (p.type === "text") {
      const text = asString(p.text);
      if (text) out.push({ role: "assistant", text, ...stamp });
    } else if (p.type === "tool") {
      const state = isRecord(p.state) ? p.state : {};
      out.push({
        role: "tool",
        text: describeToolCall(asString(p.name) ?? "tool", state.input),
        ...stamp,
      });
      const content = Array.isArray(state.content) ? state.content : [];
      const result =
        content
          .map((c) => (isRecord(c) && c.type === "text" ? asString(c.text) : undefined))
          .filter((t): t is string => t !== undefined && t !== "")
          .join("\n") || (isRecord(state.error) ? asString(state.error.message) : undefined);
      if (result) out.push({ role: "tool", text: result, ...stamp });
    }
    // reasoning is not the conversation.
  }
  return out;
}

function readSessionV2(
  db: Db,
  sessionId: string,
  n: number,
): { entries: TranscriptEntry[]; more: boolean } {
  const fetch = n * 4 + 20;
  const messages = db
    .prepare(
      "SELECT id, type, time_created, data FROM session_message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT ?",
    )
    .all(sessionId, fetch + 1)
    .reverse();
  const more = messages.length > fetch;
  const used = more ? messages.slice(1) : messages;
  const entries: TranscriptEntry[] = [];
  for (const m of used) {
    const type = asString(m.type);
    if (!type) continue;
    const parts =
      type === "assistant"
        ? db
            .prepare("SELECT data FROM session_part WHERE message_id = ? ORDER BY ordinal")
            .all(asString(m.id) ?? "")
            .map((p) => json(p.data))
            .filter((p): p is Record<string, unknown> => p !== undefined)
        : [];
    entries.push(...messageEntriesV2(type, m.time_created, json(m.data), parts));
  }
  return { entries: entries.slice(-n), more: more || entries.length > n };
}

export const openCodeTranscript: TranscriptReader = {
  async read(q, env): Promise<TranscriptResult> {
    let dbs: string[];
    try {
      dbs = await openCodeDatabases(env);
    } catch {
      dbs = [];
    }
    if (dbs.length === 0) return notFound("OpenCode", "no OpenCode database in the data directory");
    for (const path of dbs) {
      let db: Db | undefined;
      try {
        db = await openReadOnly(path);
        if (hasTable(db, "session_v2") && hasTable(db, "session_message")) {
          const id2 = findSessionV2(db, q, env.platform);
          if (id2 !== undefined) {
            const { entries, more } = readSessionV2(db, id2, q.lastTurns);
            return { ok: true, entries, more };
          }
        }
        if (!hasTable(db, "session")) continue;
        const id = findSessionV1(db, q, env.platform);
        if (id === undefined) continue;
        const { entries, more } = readSessionV1(db, id, q.lastTurns);
        return { ok: true, entries, more };
      } catch {
        // locked, an unknown schema or not a database: try the next file
      } finally {
        try {
          db?.close();
        } catch {
          // already closed
        }
      }
    }
    return notFound(
      "OpenCode",
      q.cliSessionId
        ? "no session with that id"
        : "no session for this working directory since it started",
    );
  },
};
