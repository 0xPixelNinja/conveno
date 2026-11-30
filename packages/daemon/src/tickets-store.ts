import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  type Answerer,
  type MessageId,
  type SessionId,
  Ticket,
  type TicketId,
  type TicketStatus,
} from "@conveno/protocol";

/** Tickets, and the sessions whose permission relay is on. */
export const TICKET_MIGRATION = {
  name: "006_tickets",
  sql: `
    CREATE TABLE tickets (
      id TEXT PRIMARY KEY,
      from_session TEXT NOT NULL,
      to_session TEXT NOT NULL,
      -- 'orchestrator' when it was addressed to the role, else the session id.
      to_ref TEXT NOT NULL,
      kind TEXT NOT NULL,
      question TEXT NOT NULL,
      options TEXT,
      status TEXT NOT NULL,
      answer TEXT,
      answered_by TEXT,
      answer_message_id TEXT,
      created_at TEXT NOT NULL,
      answered_at TEXT,
      expires_at TEXT
    );
    CREATE INDEX tickets_status ON tickets (status, created_at);
    CREATE INDEX tickets_from ON tickets (from_session);
    CREATE INDEX tickets_to ON tickets (to_session);
    CREATE TABLE permission_relay (
      session_id TEXT PRIMARY KEY,
      -- The orchestrator when the person turned the relay on: the only one who may approve.
      approver TEXT NOT NULL,
      enabled_at TEXT NOT NULL
    );
  `,
};

type Row = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** A ticket as stored, with the part of the addressing the wire format does not carry. */
export interface TicketRow {
  ticket: Ticket;
  /** `orchestrator` when the ticket was addressed to the role, else the target's session id. */
  toRef: string;
}

function toRow(r: Row): TicketRow {
  const options = str(r.options);
  const ticket = Ticket.parse({
    id: r.id,
    fromSession: r.from_session,
    toSession: r.to_session,
    kind: r.kind,
    question: r.question,
    status: r.status,
    createdAt: r.created_at,
    ...(options ? { options: JSON.parse(options) } : {}),
    ...(str(r.answer) !== undefined ? { answer: r.answer } : {}),
    ...(str(r.answered_by) !== undefined ? { answeredBy: r.answered_by } : {}),
    ...(str(r.answer_message_id) !== undefined ? { answerMessageId: r.answer_message_id } : {}),
    ...(str(r.answered_at) !== undefined ? { answeredAt: r.answered_at } : {}),
    ...(str(r.expires_at) !== undefined ? { expiresAt: r.expires_at } : {}),
  });
  return { ticket, toRef: r.to_ref as string };
}

/** SQLite access for tickets. Methods are synchronous; callers group writes with `Store.tx`. */
export class TicketStore {
  constructor(private readonly db: DatabaseSync) {}

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: SQLInputValue[]): void {
    this.db.prepare(sql).run(...params);
  }

  insert(t: Ticket, toRef: string): void {
    this.run(
      `INSERT INTO tickets (id, from_session, to_session, to_ref, kind, question, options, status,
        created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t.id,
      t.fromSession,
      t.toSession,
      toRef,
      t.kind,
      t.question,
      t.options ? JSON.stringify(t.options) : null,
      t.status,
      t.createdAt,
      t.expiresAt ?? null,
    );
  }

  get(id: string): TicketRow | undefined {
    const r = this.all("SELECT * FROM tickets WHERE id = ?", id)[0];
    return r ? toRow(r) : undefined;
  }

  /**
   * Tickets newest first. With `session`, those it asked or that are addressed to it: by its id,
   * or to the orchestrator role when `holder` says it holds the role.
   */
  list(filter: {
    session?: SessionId;
    holder?: boolean;
    status?: TicketStatus;
    id?: TicketId;
    limit: number;
  }): { rows: TicketRow[]; openCount: number } {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.session !== undefined) {
      where.push(
        filter.holder
          ? "(from_session = ? OR to_session = ? OR to_ref = 'orchestrator')"
          : "(from_session = ? OR to_session = ?)",
      );
      params.push(filter.session, filter.session);
    }
    if (filter.id !== undefined) {
      where.push("id = ?");
      params.push(filter.id);
    }
    const scope = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
    const open = this.all(
      `SELECT COUNT(*) AS n FROM tickets${scope}${scope ? " AND" : " WHERE"} status = 'open'`,
      ...params,
    )[0];
    const withStatus = [...where];
    const listParams = [...params];
    if (filter.status !== undefined) {
      withStatus.push("status = ?");
      listParams.push(filter.status);
    }
    const sql = `SELECT * FROM tickets${withStatus.length > 0 ? ` WHERE ${withStatus.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
    return {
      rows: this.all(sql, ...listParams, filter.limit).map(toRow),
      openCount: Number(open?.n ?? 0),
    };
  }

  answer(id: TicketId, answer: string, by: Answerer, at: string, messageId?: MessageId): void {
    this.run(
      `UPDATE tickets SET status = 'answered', answer = ?, answered_by = ?, answered_at = ?,
        answer_message_id = ? WHERE id = ? AND status = 'open'`,
      answer,
      by,
      at,
      messageId ?? null,
      id,
    );
  }

  setStatus(id: TicketId, status: "cancelled" | "expired"): void {
    this.run("UPDATE tickets SET status = ? WHERE id = ? AND status = 'open'", status, id);
  }

  /** Open tickets whose `expires_at` is at or before `now`. */
  dueToExpire(now: string): TicketRow[] {
    return this.all(
      "SELECT * FROM tickets WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at <= ?",
      now,
    ).map(toRow);
  }

  /** A session is gone: drop what it asked, and close what was addressed to it. */
  forgetSession(id: SessionId): void {
    this.run("DELETE FROM tickets WHERE from_session = ?", id);
    this.run(
      "UPDATE tickets SET status = 'cancelled' WHERE to_session = ? AND to_ref != 'orchestrator' AND status = 'open'",
      id,
    );
    this.run("DELETE FROM permission_relay WHERE session_id = ?", id);
  }

  /* ---- permission relay ---- */

  relays(): { session: SessionId; approver: SessionId }[] {
    return this.all(
      "SELECT session_id, approver FROM permission_relay ORDER BY enabled_at, session_id",
    ).map((r) => ({ session: r.session_id as SessionId, approver: r.approver as SessionId }));
  }

  /** The session allowed to approve for `id`, or undefined while the relay is off. */
  approverOf(id: SessionId): SessionId | undefined {
    const r = this.all("SELECT approver FROM permission_relay WHERE session_id = ?", id)[0];
    return r ? (r.approver as SessionId) : undefined;
  }

  setRelay(id: SessionId, approver: SessionId | null, at: string): void {
    if (approver) {
      this.run(
        "INSERT OR REPLACE INTO permission_relay (session_id, approver, enabled_at) VALUES (?, ?, ?)",
        id,
        approver,
        at,
      );
    } else {
      this.run("DELETE FROM permission_relay WHERE session_id = ?", id);
    }
  }
}
