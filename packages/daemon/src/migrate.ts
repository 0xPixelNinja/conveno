import type { DatabaseSync } from "node:sqlite";

/** One step of a database's schema. Applied once, in list order, and recorded by name. */
export interface Migration {
  name: string;
  sql: string;
}

/**
 * Apply the migrations `db` has not had yet, each in its own transaction, and record each in the
 * `migrations` table. Used by both of the daemon's databases (conveno.db and relay.db).
 */
export function migrate(db: DatabaseSync, migrations: readonly Migration[]): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const done = new Set(
    (db.prepare("SELECT name FROM migrations").all() as { name: string }[]).map((r) => r.name),
  );
  for (const m of migrations) {
    if (done.has(m.name)) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO migrations (name, applied_at) VALUES (?, ?)").run(
        m.name,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

/** The names of the migrations `db` has had, in name order. */
export function migrationNames(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM migrations ORDER BY name").all() as { name: string }[]).map(
    (r) => r.name,
  );
}
