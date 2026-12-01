import { ConvenoError, classifyPermission } from "@conveno/core";
import {
  type ClientKind,
  type EventPayload,
  HUMAN_ANSWERER,
  type IpcParams,
  isLeadAlias,
  type Message,
  newMessageId,
  newTicketId,
  ORCHESTRATOR_ALIAS,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  PERMISSION_ANSWERS,
  RpcErrorCode,
  type SessionId,
  sanitizeLine,
  type Ticket,
} from "@conveno/protocol";
import type { NotifyItem } from "./notify.js";
import type { SessionRow, Store } from "./store.js";

/** An open question expires after this long. The asker's own CLI prompt is unaffected. */
export const TICKET_TTL_MS = 24 * 60 * 60_000;
/** A permission ticket outlives the hook that asked for it by little: the hook gives up in 90 s. */
export const PERMISSION_TICKET_TTL_MS = 5 * 60_000;
/** Open permission tickets one session may have. */
export const MAX_OPEN_PERMISSION_TICKETS = 5;
/** Open tickets one session may have asked. */
export const MAX_OPEN_TICKETS_PER_SESSION = 50;

/** Who a ticket or message is for: a session, or the owner (`you`, which has no session row). */
export type Addressee = Pick<SessionRow, "id" | "name">;

const OWNER: Addressee = { id: OWNER_SESSION_ID, name: OWNER_ALIAS };

/** What the ticket service needs from the daemon. */
export interface TicketHost {
  store: Store;
  iso(): string;
  requireSession(id: string): SessionRow;
  /** The online session a recipient names; `orchestrator` is the current holder. Throws NotFound. */
  resolve(to: string): SessionRow;
  /** The effective orchestrator, if any. */
  holder(): SessionId | null;
  /** Put a message in a mailbox and tell its subscriber. `limit` applies the unread cap. */
  queue(message: Message, to: Addressee, limit: boolean): void;
  emit(payload: EventPayload, onlyTo?: SessionId | readonly SessionId[]): void;
  /** Sender id on messages that no session sent. */
  daemonSender: SessionId;
  /** Tell the owner something needs them (a desktop notification). Never throws. */
  notify(item: NotifyItem): void;
}

const fail = (code: RpcErrorCode, message: string): never => {
  throw new ConvenoError(code, message);
};

const clip = (text: string, max: number): string => {
  const flat = sanitizeLine(text);
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
};

/** The "Tool: ..." and "Command: ..." lines of a permission request, as one short line. */
function permissionLine(question: string): string {
  const tool = /^Tool: (.*)$/m.exec(question)?.[1];
  const cmd = /^Command: (.*)$/m.exec(question)?.[1];
  return `run ${cmd ?? tool ?? "a tool"}`;
}

/** Questions to the orchestrator, answers back to the asker, and the permission relay. */
export class TicketService {
  constructor(private readonly host: TicketHost) {}

  private get store() {
    return this.host.store.tickets;
  }

  /* ---- questions ---- */

  create(p: IpcParams<"ticket.create">): { ticket: Ticket } {
    const asker = this.requireOnline(p.sessionId);
    const toOwner = p.to === OWNER_ALIAS || p.to === OWNER_SESSION_ID;
    const target: Addressee = toOwner ? OWNER : this.host.resolve(p.to ?? ORCHESTRATOR_ALIAS);
    if (target.id === asker.id) {
      fail(
        RpcErrorCode.InvalidParams,
        p.to === undefined || isLeadAlias(p.to)
          ? "You are the lead, so there is no one above you to ask. Ask the user directly."
          : "A session cannot ask itself. Name another session in `to`.",
      );
    }
    return this.open(asker, target, {
      kind: "question",
      question: p.question,
      options: p.options,
      toRef: toOwner
        ? OWNER_ALIAS
        : p.to === undefined || isLeadAlias(p.to)
          ? ORCHESTRATOR_ALIAS
          : target.id,
      ttlMs: TICKET_TTL_MS,
    });
  }

  private open(
    asker: SessionRow,
    target: Addressee,
    t: {
      kind: Ticket["kind"];
      question: string;
      options: string[] | undefined;
      toRef: string;
      ttlMs: number;
    },
  ): { ticket: Ticket } {
    const at = this.host.iso();
    const pending = this.store.list({ session: asker.id, status: "open", limit: 200 }).rows;
    if (
      pending.filter((r) => r.ticket.fromSession === asker.id).length >=
      MAX_OPEN_TICKETS_PER_SESSION
    ) {
      fail(
        RpcErrorCode.LimitExceeded,
        `You already have ${MAX_OPEN_TICKETS_PER_SESSION} open tickets. Wait for answers or cancel some.`,
      );
    }
    const ticket: Ticket = {
      id: newTicketId(),
      fromSession: asker.id,
      toSession: target.id,
      kind: t.kind,
      question: t.question,
      ...(t.options ? { options: t.options } : {}),
      status: "open",
      createdAt: at,
      expiresAt: new Date(Date.parse(at) + t.ttlMs).toISOString(),
    };
    const message = {
      id: newMessageId(),
      from: asker.id,
      to: target.id,
      kind: "question",
      body: {
        ticketId: ticket.id,
        question: t.question,
        ...(t.options ? { options: t.options } : {}),
      },
      // An open ticket blocks someone: it goes ahead of other mail.
      urgent: true,
      createdAt: at,
      fromName: asker.name,
      fromCli: asker.cli,
    } as Message;
    this.host.store.tx(() => {
      this.store.insert(ticket, t.toRef);
      // The unread cap applies before anything is written, so a full mailbox leaves no ticket.
      // A ticket to the owner is the ticket itself: no question message goes to the owner's mailbox.
      if (target.id !== OWNER_SESSION_ID) this.host.queue(message, target, true);
    });
    this.host.emit({ event: "ticket.created", data: { ticket } }, target.id);
    // A question to the owner, or a permission request the owner can answer too.
    if (target.id === OWNER_SESSION_ID || t.kind === "permission") {
      this.host.notify({
        from: asker.name,
        text: t.kind === "permission" ? permissionLine(t.question) : t.question,
        kind: t.kind === "permission" ? "permission" : "question",
      });
    }
    return { ticket };
  }

  answer(p: IpcParams<"ticket.answer">, client: ClientKind | undefined): { ticket: Ticket } {
    const row = this.store.get(p.ticketId);
    if (!row)
      fail(RpcErrorCode.NotFound, `No ticket ${p.ticketId}. Run tickets to see the open ones.`);
    const { ticket, toRef } = row as NonNullable<typeof row>;
    if (ticket.status !== "open") {
      fail(
        RpcErrorCode.Conflict,
        `Ticket ${ticket.id} is already ${ticket.status}, so it cannot be answered.`,
      );
    }
    let by: SessionId | typeof HUMAN_ANSWERER;
    let me: SessionRow | undefined;
    if (p.sessionId === undefined) {
      if (client !== "cli") {
        fail(
          RpcErrorCode.Unauthorized,
          "Only a session or the conveno command can answer a ticket. Pass sessionId.",
        );
      }
      by = HUMAN_ANSWERER;
    } else {
      me = this.host.requireSession(p.sessionId);
      by = me.id;
      if (me.id === ticket.fromSession) {
        fail(RpcErrorCode.Unauthorized, "A session cannot answer its own ticket.");
      }
      const addressed =
        me.id === ticket.toSession ||
        (toRef === ORCHESTRATOR_ALIAS && this.host.holder() === me.id);
      if (!addressed) {
        fail(
          RpcErrorCode.Unauthorized,
          `Ticket ${ticket.id} is not addressed to you. Only the session it was sent to can answer it.`,
        );
      }
    }
    let response = p.response;
    if (ticket.kind === "permission") {
      response = p.response.trim().toLowerCase();
      if (!(PERMISSION_ANSWERS as readonly string[]).includes(response)) {
        fail(
          RpcErrorCode.InvalidParams,
          `Ticket ${ticket.id} is a permission request. Answer "allow" or "deny" and nothing else.`,
        );
      }
    }
    const at = this.host.iso();
    const asker = this.host.store.getSession(ticket.fromSession);
    let messageId: Message["id"] | undefined;
    this.host.store.tx(() => {
      let message: Message | undefined;
      // A permission answer goes to the waiting hook, not to the worker as a message.
      if (ticket.kind === "question" && asker) {
        message = {
          id: newMessageId(),
          // A person answering shows to the asker as `you`.
          from: me?.id ?? OWNER_SESSION_ID,
          to: asker.id,
          kind: "answer",
          body: { ticketId: ticket.id, response },
          urgent: true,
          createdAt: at,
          fromName: me?.name ?? OWNER_ALIAS,
          ...(me ? { fromCli: me.cli } : {}),
        } as Message;
        this.host.queue(message, asker, false);
        messageId = message.id;
      }
      this.store.answer(ticket.id, response, by, at, messageId);
    });
    const done = (this.store.get(ticket.id) as NonNullable<ReturnType<typeof this.store.get>>)
      .ticket;
    // One emit for both parties, so a subscriber to everything hears it once.
    this.host.emit({ event: "ticket.answered", data: { ticket: done } }, [
      ticket.fromSession,
      ticket.toSession,
    ]);
    return { ticket: done };
  }

  list(p: IpcParams<"ticket.list">, client: ClientKind | undefined) {
    if (p.sessionId === undefined && client !== "cli") {
      fail(RpcErrorCode.Unauthorized, "Pass sessionId to list your tickets.");
    }
    if (p.sessionId !== undefined) this.host.requireSession(p.sessionId);
    const { rows, openCount } = this.store.list({
      ...(p.sessionId !== undefined
        ? { session: p.sessionId, holder: this.host.holder() === p.sessionId }
        : {}),
      ...(p.status !== undefined ? { status: p.status } : {}),
      ...(p.ticketId !== undefined ? { id: p.ticketId } : {}),
      limit: p.limit,
    });
    return { tickets: rows.map((r) => r.ticket), openCount };
  }

  cancel(p: IpcParams<"ticket.cancel">, client: ClientKind | undefined): { ticket: Ticket } {
    const row = this.store.get(p.ticketId);
    if (!row)
      fail(RpcErrorCode.NotFound, `No ticket ${p.ticketId}. Run tickets to see the open ones.`);
    const { ticket } = row as NonNullable<typeof row>;
    if (p.sessionId === undefined) {
      if (client !== "cli") fail(RpcErrorCode.Unauthorized, "Pass sessionId to cancel a ticket.");
    } else {
      this.host.requireSession(p.sessionId);
      if (p.sessionId !== ticket.fromSession) {
        fail(RpcErrorCode.Unauthorized, "Only the session that asked can cancel a ticket.");
      }
    }
    if (ticket.status !== "open") {
      fail(
        RpcErrorCode.Conflict,
        `Ticket ${ticket.id} is already ${ticket.status}, so it cannot be cancelled.`,
      );
    }
    this.store.setStatus(ticket.id, "cancelled");
    const done = (this.store.get(ticket.id) as NonNullable<typeof row>).ticket;
    return { ticket: done };
  }

  /** Expire open tickets past their time; tell the asker of a question that it went unanswered. */
  sweep(): void {
    const at = this.host.iso();
    for (const { ticket } of this.store.dueToExpire(at)) {
      this.host.store.tx(() => {
        this.store.setStatus(ticket.id, "expired");
        const asker = this.host.store.getSession(ticket.fromSession);
        if (ticket.kind === "question" && asker) {
          const target = this.host.store.getSession(ticket.toSession);
          this.host.queue(
            {
              id: newMessageId(),
              from: this.host.daemonSender,
              to: asker.id,
              kind: "system",
              body: {
                event: "ticket.expired",
                detail: `Your question to ${ticket.toSession === OWNER_SESSION_ID ? "the user" : (target?.name ?? "the orchestrator")} (ticket ${ticket.id}) got no answer and has expired. Ask again, or decide yourself.`,
              },
              urgent: false,
              createdAt: at,
            },
            asker,
            false,
          );
        }
      });
    }
  }

  /* ---- permission relay ---- */

  relay(p: IpcParams<"permission.relay">, client: ClientKind | undefined) {
    if (client !== "cli") {
      fail(
        RpcErrorCode.Unauthorized,
        "Only the conveno command switches the permission relay. An agent cannot turn it on for itself or another agent.",
      );
    }
    if (p.enabled !== undefined) {
      if (p.target === undefined) {
        fail(RpcErrorCode.InvalidParams, "Name the session to switch the relay for.");
      }
      const target = this.host.requireSession(p.target as SessionId);
      if (p.enabled && !target.spawned) {
        fail(
          RpcErrorCode.InvalidParams,
          `${target.name} was not started by Conveno, so a person is driving it. The relay is only for sessions started with conveno spawn or spawn_session.`,
        );
      }
      let approver: SessionId | null = null;
      if (p.enabled) {
        // The relay is bound to the orchestrator of this moment. A session that takes the role
        // later does not inherit the right to approve this worker's calls.
        approver = this.host.holder();
        if (approver === null) {
          fail(
            RpcErrorCode.NotFound,
            "No session holds the orchestrator role, so there is no one to approve. Run orchestrate in the session you want to use, then turn the relay on.",
          );
        }
        if (approver === target.id) {
          fail(
            RpcErrorCode.InvalidParams,
            `${target.name} is the orchestrator, so it cannot relay to itself.`,
          );
        }
      }
      this.store.setRelay(target.id, approver, this.host.iso());
    }
    return { relays: this.store.relays() };
  }

  request(p: IpcParams<"permission.request">): {
    relay: boolean;
    reason?: string;
    ticket?: Ticket;
  } {
    const me = this.requireOnline(p.sessionId);
    const local = (reason: string) => ({ relay: false, reason });
    const approverId = this.store.approverOf(me.id);
    if (approverId === undefined) return local("The permission relay is off for this session.");
    if (!me.spawned) return local("A person drives this session, so the relay does not apply.");
    const verdict = classifyPermission({
      tool: p.tool,
      command: p.command,
      paths: p.paths,
      cwd: p.cwd ?? me.cwd,
      repoRoot: me.repoRoot,
    });
    if (!verdict.relay) return local(verdict.reason);
    // Only the orchestrator the person bound the relay to can approve, and only while online.
    const target = this.host.store.getSession(approverId);
    if (!target || target.status === "offline") {
      return local("The orchestrator this relay was set up with is not online.");
    }
    if (target.id === me.id) return local("This session is the orchestrator.");
    const open = this.store
      .list({ session: me.id, status: "open", limit: 200 })
      .rows.filter((r) => r.ticket.fromSession === me.id && r.ticket.kind === "permission");
    if (open.length >= MAX_OPEN_PERMISSION_TICKETS) {
      return local("Too many permission requests are waiting already.");
    }
    const lines = [
      `Permission request (EXPERIMENTAL relay) from ${me.name} (${me.cli}) in ${clip(me.repoRoot ?? me.cwd, 200)}.`,
      `Tool: ${clip(p.tool, 100)}`,
      ...(p.command ? [`Command: ${clip(p.command, 1_000)}`] : []),
      ...(p.paths?.length ? [`Files: ${clip(p.paths.join(", "), 1_000)}`] : []),
      ...(p.cwd ? [`Working folder: ${clip(p.cwd, 200)}`] : []),
      ...(p.description ? [`The CLI says: ${clip(p.description, 300)}`] : []),
      `Answer "allow" or "deny". The worker waits about 80 seconds, then its own prompt takes over. Allow only what you would run yourself in this repo.`,
    ];
    const { ticket } = this.open(me, target, {
      kind: "permission",
      question: lines.join("\n"),
      options: [...PERMISSION_ANSWERS],
      // Addressed to the bound session by id, not to the role: taking the role is not enough.
      toRef: target.id,
      ttlMs: PERMISSION_TICKET_TTL_MS,
    });
    return { relay: true, ticket };
  }

  private requireOnline(id: SessionId): SessionRow {
    const row = this.host.requireSession(id);
    if (row.status === "offline") {
      fail(
        RpcErrorCode.NotFound,
        `Session "${row.name}" is offline. Register the session again before asking.`,
      );
    }
    return row;
  }
}
