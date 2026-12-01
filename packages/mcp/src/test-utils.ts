import type { ConvenoClient } from "@conveno/core";
import {
  ackEntries,
  ConvenoError,
  claimOrchestrator,
  createEntry,
  generateSessionName,
  type MailboxEntry,
  readInbox,
  resolveRecipient,
  validateRename,
} from "@conveno/core";
import {
  type DeviceId,
  type Message,
  newDeviceId,
  newMessageId,
  newSessionId,
  newTicketId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  RpcErrorCode,
  type Session,
  type SessionId,
  type Ticket,
} from "@conveno/protocol";

/** In-memory ConvenoClient for tests: daemon behaviour built from core's rules. One instance can serve several sessions. */
export class FakeDaemon {
  readonly sessions = new Map<SessionId, Session>();
  readonly mailboxes = new Map<SessionId, MailboxEntry[]>();
  readonly calls: { method: string; params: unknown }[] = [];
  readonly tickets = new Map<string, Ticket>();
  holder: SessionId | null = null;
  readonly deviceId: DeviceId = newDeviceId();
  now = (): string => new Date().toISOString();
  /** What `session.peek` answers. Tests replace it. */
  peek: (
    p: Parameters<ConvenoClient["session.peek"]>[0],
  ) => Awaited<ReturnType<ConvenoClient["session.peek"]>> = () => {
    throw new ConvenoError(RpcErrorCode.NotFound, "no transcript");
  };

  private all = (): Session[] => [...this.sessions.values()];
  private need(id: SessionId): Session {
    const s = this.sessions.get(id);
    if (!s) throw new ConvenoError(RpcErrorCode.NotFound, "This session is not registered.");
    return s;
  }
  private withOrch(s: Session): Session {
    return { ...s, isOrchestrator: this.holder === s.id };
  }

  client(): ConvenoClient {
    const rec =
      <P, R>(method: string, fn: (p: P) => R) =>
      async (params: P): Promise<R> => {
        this.calls.push({ method, params });
        return fn(params);
      };
    const notImpl = async () => {
      throw new Error("not implemented in FakeDaemon");
    };
    return {
      "session.register": rec(
        "session.register",
        (p: Parameters<ConvenoClient["session.register"]>[0]) => {
          const at = this.now();
          const session: Session = {
            id: newSessionId(),
            name:
              p.name ??
              generateSessionName(
                p.cli,
                p.repo?.root.split(/[\\/]/).pop() ?? "workspace",
                this.all(),
              ),
            cli: p.cli,
            ...(p.cliVersion ? { cliVersion: p.cliVersion } : {}),
            deviceId: this.deviceId,
            cwd: p.cwd,
            ...(p.repo ? { repo: p.repo } : {}),
            ...(p.pid ? { pid: p.pid } : {}),
            ...(p.hostPid ? { hostPid: p.hostPid } : {}),
            ...(p.hostPids ? { hostPids: p.hostPids } : {}),
            status: "idle",
            isOrchestrator: false,
            deliveryTier: "inbox",
            ...(p.spawnedBy ? { spawnedBy: p.spawnedBy as SessionId } : {}),
            spawned: p.spawned ?? false,
            spawnDepth: p.spawnedBy
              ? (this.sessions.get(p.spawnedBy as SessionId)?.spawnDepth ?? 0) + 1
              : 0,
            startedAt: at,
            lastSeenAt: at,
          };
          this.sessions.set(session.id, session);
          this.mailboxes.set(session.id, []);
          return { session };
        },
      ),
      "session.heartbeat": rec("session.heartbeat", (p: { sessionId: SessionId }) => {
        const s = this.need(p.sessionId);
        const lastSeenAt = this.now();
        this.sessions.set(s.id, { ...s, lastSeenAt });
        return { lastSeenAt };
      }),
      "session.unregister": rec("session.unregister", (p: { sessionId: SessionId }) => {
        const s = this.need(p.sessionId);
        this.sessions.set(s.id, { ...s, status: "offline" });
        if (this.holder === s.id) this.holder = null;
        return { ok: true as const };
      }),
      "session.rename": rec("session.rename", (p: { sessionId: SessionId; name: string }) => {
        const s = this.need(p.sessionId);
        const name = validateRename(s.id, p.name, this.all());
        const next = { ...s, name };
        this.sessions.set(s.id, next);
        return { session: this.withOrch(next) };
      }),
      "session.setStatus": rec(
        "session.setStatus",
        (p: { sessionId: SessionId; statusText?: string | null | undefined }) => {
          const { statusText: _old, ...rest } = this.need(p.sessionId);
          const next: Session = { ...rest, ...(p.statusText ? { statusText: p.statusText } : {}) };
          this.sessions.set(next.id, next);
          return { session: this.withOrch(next) };
        },
      ),
      "session.byHost": rec("session.byHost", (p: { pid: number }) => {
        const holders = this.all().filter((s) => s.hostPid === p.pid && s.status !== "offline");
        return { session: holders.length === 1 ? (holders[0] ?? null) : null };
      }),
      "daemon.shutdown": rec("daemon.shutdown", () => ({ ok: true as const })),
      "session.setAuto": rec(
        "session.setAuto",
        (p: { session: string; resume?: true; sessionId?: SessionId }) => {
          const s = this.all().find((x) => x.id === p.session || x.name === p.session);
          if (!s) throw new ConvenoError(RpcErrorCode.NotFound, `No session named "${p.session}".`);
          if (p.sessionId !== undefined && this.holder !== p.sessionId) {
            throw new ConvenoError(
              RpcErrorCode.PermissionRequired,
              "Only the orchestrator can resume auto mode for another session.",
            );
          }
          const { autoPausedAt: _a, autoPausedBy: _b, ...rest } = s;
          const next: Session = { ...rest, auto: true };
          this.sessions.set(next.id, next);
          return { session: this.withOrch(next) };
        },
      ),
      "session.list": rec(
        "session.list",
        (p: {
          repo?: string | undefined;
          cli?: string | undefined;
          includeOffline?: boolean | undefined;
        }) => ({
          sessions: this.all()
            .filter((s) => p.includeOffline || s.status !== "offline")
            .filter((s) => !p.cli || s.cli === p.cli)
            .filter((s) => !p.repo || s.repo?.root.endsWith(p.repo))
            .map((s) => this.withOrch(s)),
        }),
      ),
      "orchestrator.claim": rec("orchestrator.claim", (p: { sessionId: SessionId }) => {
        const r = claimOrchestrator(this.holder, p.sessionId, this.all());
        this.holder = r.orchestrator;
        return { orchestrator: r.orchestrator, previous: r.previous };
      }),
      "message.send": rec("message.send", (p: Parameters<ConvenoClient["message.send"]>[0]) => {
        const from = this.need(p.sessionId as SessionId);
        if (p.to === OWNER_ALIAS) {
          // The owner has no session: the message is only recorded (see `calls`).
          const message = {
            kind: p.kind,
            body: p.body,
            id: newMessageId(),
            from: from.id,
            to: OWNER_ALIAS,
            urgent: p.urgent ?? false,
            createdAt: this.now(),
            fromName: from.name,
            fromCli: from.cli,
          } as Message;
          return {
            message,
            delivery: "inbox" as const,
            deliveredTo: { id: OWNER_SESSION_ID, name: OWNER_ALIAS },
          };
        }
        const target = resolveRecipient(p.to, this.all(), this.holder);
        const message = {
          kind: p.kind,
          body: p.body,
          id: newMessageId(),
          from: from.id,
          to: p.to,
          urgent: p.urgent ?? false,
          createdAt: this.now(),
          fromName: from.name,
          fromCli: from.cli,
          ...(p.replyTo ? { replyTo: p.replyTo } : {}),
        } as Message;
        this.mailboxes.get(target.id)?.push(createEntry(message, this.now()));
        return {
          message,
          delivery: "inbox" as const,
          deliveredTo: { id: target.id, name: target.name as Session["name"] },
        };
      }),
      "message.inbox": rec(
        "message.inbox",
        (p: {
          sessionId: SessionId;
          unreadOnly?: boolean | undefined;
          limit?: number | undefined;
        }) => {
          const entries = this.mailboxes.get(p.sessionId) ?? [];
          const r = readInbox(
            entries,
            { unreadOnly: p.unreadOnly ?? true, limit: p.limit ?? 50 },
            this.now(),
          );
          this.mailboxes.set(p.sessionId, r.entries);
          return { messages: r.returned.map((e) => e.message), unreadCount: r.unreadCount };
        },
      ),
      "owner.inbox": notImpl,
      "owner.ack": notImpl,
      "owner.send": notImpl,
      "message.deliver": notImpl,
      "message.ack": rec("message.ack", (p: { sessionId: SessionId; ids: Message["id"][] }) => {
        const r = ackEntries(this.mailboxes.get(p.sessionId) ?? [], p.ids, this.now());
        this.mailboxes.set(p.sessionId, r.entries);
        return { acked: r.acked };
      }),
      "session.setCliInfo": notImpl,
      "session.setPeekable": notImpl,
      "session.peek": rec("session.peek", (p: Parameters<ConvenoClient["session.peek"]>[0]) =>
        this.peek(p),
      ),
      "ticket.create": rec("ticket.create", (p: Parameters<ConvenoClient["ticket.create"]>[0]) => {
        const from = this.need(p.sessionId as SessionId);
        const toOwner = p.to === OWNER_ALIAS;
        const target = toOwner
          ? { id: OWNER_SESSION_ID }
          : resolveRecipient(p.to ?? "orchestrator", this.all(), this.holder);
        const at = this.now();
        const ticket: Ticket = {
          id: newTicketId(),
          fromSession: from.id,
          toSession: target.id,
          kind: "question",
          question: p.question,
          ...(p.options ? { options: p.options } : {}),
          status: "open",
          createdAt: at,
        };
        this.tickets.set(ticket.id, ticket);
        const message = {
          id: newMessageId(),
          from: from.id,
          to: target.id,
          kind: "question",
          body: {
            ticketId: ticket.id,
            question: p.question,
            ...(p.options ? { options: p.options } : {}),
          },
          urgent: true,
          createdAt: at,
          fromName: from.name,
          fromCli: from.cli,
        } as Message;
        this.mailboxes.get(target.id)?.push(createEntry(message, at));
        return { ticket };
      }),
      "ticket.answer": rec("ticket.answer", (p: Parameters<ConvenoClient["ticket.answer"]>[0]) => {
        const t = this.tickets.get(p.ticketId);
        if (!t) throw new ConvenoError(RpcErrorCode.NotFound, `No ticket ${p.ticketId}.`);
        if (t.status !== "open")
          throw new ConvenoError(RpcErrorCode.Conflict, `Ticket is ${t.status}.`);
        const me = this.need(p.sessionId as SessionId);
        if (me.id === t.fromSession) {
          throw new ConvenoError(
            RpcErrorCode.Unauthorized,
            "A session cannot answer its own ticket.",
          );
        }
        const at = this.now();
        const message = {
          id: newMessageId(),
          from: me.id,
          to: t.fromSession,
          kind: "answer",
          body: { ticketId: t.id, response: p.response },
          urgent: true,
          createdAt: at,
          fromName: me.name,
          fromCli: me.cli,
        } as Message;
        this.mailboxes.get(t.fromSession)?.push(createEntry(message, at));
        const done: Ticket = {
          ...t,
          status: "answered",
          answer: p.response,
          answeredBy: me.id,
          answeredAt: at,
          answerMessageId: message.id,
        };
        this.tickets.set(t.id, done);
        return { ticket: done };
      }),
      "ticket.list": rec("ticket.list", (p: Parameters<ConvenoClient["ticket.list"]>[0]) => {
        const mine = [...this.tickets.values()].filter(
          (t) =>
            (p.sessionId === undefined ||
              t.fromSession === p.sessionId ||
              t.toSession === p.sessionId) &&
            (p.ticketId === undefined || t.id === p.ticketId),
        );
        return {
          tickets: mine.filter((t) => p.status === undefined || t.status === p.status).reverse(),
          openCount: mine.filter((t) => t.status === "open").length,
        };
      }),
      "ticket.cancel": rec("ticket.cancel", (p: Parameters<ConvenoClient["ticket.cancel"]>[0]) => {
        const t = this.tickets.get(p.ticketId);
        if (!t) throw new ConvenoError(RpcErrorCode.NotFound, `No ticket ${p.ticketId}.`);
        const done: Ticket = { ...t, status: "cancelled" };
        this.tickets.set(t.id, done);
        return { ticket: done };
      }),
      "events.subscribe": notImpl,
      onEvent: () => () => undefined,
      close: async () => undefined,
    } as unknown as ConvenoClient;
  }
}
