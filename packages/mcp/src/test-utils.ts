import type { ConvenoClient } from "@conveno/core";
import {
  ackEntries,
  ConvenoError,
  claimOrchestrator,
  createEntry,
  deliveryStateOf,
  generateSessionName,
  type MailboxEntry,
  readInbox,
  resolveRecipient,
  validateRename,
} from "@conveno/core";
import {
  type DeviceId,
  ipcMethods,
  type Message,
  newDeviceId,
  newMessageId,
  newSessionId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  RpcErrorCode,
  SESSION_ENDED_TEXT,
  type Session,
  type SessionId,
} from "@conveno/protocol";

/** In-memory ConvenoClient for tests: daemon behaviour built from core's rules. One instance can serve several sessions. */
export class FakeDaemon {
  readonly sessions = new Map<SessionId, Session>();
  readonly mailboxes = new Map<SessionId, MailboxEntry[]>();
  readonly calls: { method: string; params: unknown }[] = [];
  /** Added to the next `message.send` results, as the daemon would (`noAnswer`, `task`). */
  /** The tool `deliveredTo` reports for a session that awaits its first message. */
  deliveredCli?: Session["cli"];
  sendExtra: { noAnswer?: "no_lead" | "other_lead"; task?: true } = {};
  /** Recipients in a turn: their `deliveredTo` says `busy`. */
  readonly busy = new Set<string>();
  /** Sessions a limit paused, and which limit. */
  readonly paused = new Map<string, "chain" | "hourly">();
  /** Sessions unregistered without a pid: the real daemon refuses their heartbeats. */
  readonly retired = new Set<SessionId>();
  holder: SessionId | null = null;
  readonly deviceId: DeviceId = newDeviceId();
  now = (): string => new Date().toISOString();
  /** Delivery tier the fake reports per recipient id; `inbox` when not set. */
  tiers = new Map<string, "inbox" | "next_turn" | "live">();
  /** Sessions that report `awaitsFirstMessage` when a message is sent to them. */
  awaitingFirst = new Set<string>();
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
        const result = await fn(params);
        // Like the real client: a result that breaks the protocol schema is an error.
        const schema = ipcMethods[method as keyof typeof ipcMethods]?.result;
        if (schema && !schema.safeParse(result).success) {
          throw new ConvenoError(
            RpcErrorCode.InternalError,
            `The daemon returned an unexpected result for ${method}.`,
          );
        }
        return result;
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
            ...(p.variant ? { variant: p.variant } : {}),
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
      "session.heartbeat": rec("session.heartbeat", (p: { sessionId: SessionId; pid?: number }) => {
        const s = this.need(p.sessionId);
        if (this.retired.has(s.id)) {
          throw new ConvenoError(
            RpcErrorCode.NotFound,
            `Session "${s.name}" ${SESSION_ENDED_TEXT}.`,
          );
        }
        const lastSeenAt = this.now();
        this.sessions.set(s.id, { ...s, lastSeenAt });
        return { lastSeenAt };
      }),
      "session.unregister": rec(
        "session.unregister",
        (p: { sessionId: SessionId; pid?: number }) => {
          const s = this.need(p.sessionId);
          if (p.pid === undefined) this.retired.add(s.id);
          this.sessions.set(s.id, { ...s, status: "offline" });
          if (this.holder === s.id) this.holder = null;
          return { ok: true as const };
        },
      ),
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
      "session.setNative": rec(
        "session.setNative",
        (p: { sessionId: SessionId; nativeId: string }) => {
          const next: Session = { ...this.need(p.sessionId), nativeId: p.nativeId };
          this.sessions.set(next.id, next);
          return { session: this.withOrch(next) };
        },
      ),
      "session.bind": rec(
        "session.bind",
        (p: { cli: string; nativeId: string; sessionId?: SessionId; turnStart?: boolean }) => {
          const online = this.all().filter((s) => s.cli === p.cli && s.status !== "offline");
          const holder = online.find((s) => s.nativeId === p.nativeId);
          const caller = p.sessionId ? this.need(p.sessionId) : undefined;
          if (holder && caller && holder.id !== caller.id) {
            // The caller's process joins the holder: its mail and lead role move, its row goes.
            const mail = [
              ...(this.mailboxes.get(holder.id) ?? []),
              ...(this.mailboxes.get(caller.id) ?? []),
            ];
            this.mailboxes.set(holder.id, mail);
            this.mailboxes.delete(caller.id);
            this.sessions.delete(caller.id);
            if (this.holder === caller.id) this.holder = holder.id;
            return { session: this.withOrch(holder) };
          }
          if (holder) return { session: this.withOrch(holder) };
          if (!caller) return { session: null };
          const next: Session = { ...caller, nativeId: p.nativeId };
          this.sessions.set(next.id, next);
          return { session: this.withOrch(next) };
        },
      ),
      "daemon.shutdown": rec("daemon.shutdown", () => ({ ok: true as const })),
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
        const target = resolveRecipient(p.to, this.all(), this.holder, p.sessionId as SessionId);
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
          delivery: (this.tiers.get(target.id as string) ?? "inbox") as
            | "inbox"
            | "next_turn"
            | "live",
          // A message from the lead to anyone else is a task, as in the daemon.
          ...(this.holder === from.id && target.id !== from.id ? { task: true as const } : {}),
          ...this.sendExtra,
          deliveredTo: {
            id: target.id,
            name: target.name as Session["name"],
            ...(this.busy.has(target.id as string) ? { busy: true as const } : {}),
            ...(this.paused.has(target.id as string)
              ? { paused: this.paused.get(target.id as string) }
              : {}),
            ...(this.awaitingFirst.has(target.id as string)
              ? {
                  awaitsFirstMessage: true as const,
                  ...(this.deliveredCli ? { cli: this.deliveredCli } : {}),
                }
              : {}),
          },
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
      "message.status": rec(
        "message.status",
        (p: { sessionId: SessionId; ids: Message["id"][] }) => ({
          statuses: [...this.mailboxes.entries()].flatMap(([to, entries]) =>
            entries
              .filter((e) => e.message.from === p.sessionId && p.ids.includes(e.message.id))
              .map((e) => ({ id: e.message.id, to, ...deliveryStateOf(e) })),
          ),
        }),
      ),
      "permission.ask": notImpl,
      "session.notifyWhenDone": rec(
        "session.notifyWhenDone",
        (p: { sessionId: SessionId; target: string }) => {
          const t = resolveRecipient(p.target, this.all(), this.holder, p.sessionId);
          return { target: { id: t.id, name: t.name }, done: p.target.startsWith("idle") };
        },
      ),
      "permission.answer": rec("permission.answer", () => ({ ok: true as const })),
      "owner.send": notImpl,
      "message.deliver": notImpl,
      "message.ack": rec("message.ack", (p: { sessionId: SessionId; ids: Message["id"][] }) => {
        const r = ackEntries(this.mailboxes.get(p.sessionId) ?? [], p.ids, this.now());
        this.mailboxes.set(p.sessionId, r.entries);
        return { acked: r.acked };
      }),
      "session.setCliInfo": notImpl,
      "turn.start": rec("turn.start", (_p: { sessionId: SessionId }) => ({})),
      "events.subscribe": notImpl,
      onEvent: () => () => undefined,
      close: async () => undefined,
    } as unknown as ConvenoClient;
  }
}
