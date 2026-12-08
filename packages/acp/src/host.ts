// `conveno acp-host`: one process per ACP worker. It starts the CLI's ACP server on stdio, drives
// it as an ACP client, and registers the worker with the daemon as an ordinary Conveno session.
//
// Why a child process and not the daemon: an agent that hangs, floods its output or crashes only
// takes its own host down; the daemon stays a small message router with no third-party protocol
// stack in it, and keeps running when a worker misbehaves. The host is also what a worker's tools
// descend from, so stopping it ends that tree and nothing else.
//
// The protocol steps follow the ACP v1 spec (reference/src/acp/docs/protocol/v1):
// initialization.mdx (initialize), session-setup.mdx (session/new with mcpServers),
// prompt-turn.mdx (session/prompt, session/update, stop reasons), tool-calls.mdx
// (session/request_permission) and cancellation.mdx (session/cancel).
import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import {
  PROTOCOL_VERSION as ACP_PROTOCOL_VERSION,
  client as acpClient,
  type ClientConnection,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type EnvVariable,
  methods,
  ndJsonStream,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from "@agentclientprotocol/sdk";
import {
  type AcpLaunchSpec,
  accessAllows,
  type ConvenoClient,
  ConvenoError,
  findModelOption,
  formatContinuation,
  HEARTBEAT_INTERVAL_MS,
  menuFromConfigOptions,
  modelLabel,
  updateSpawnRecord,
  writeModelMenu,
} from "@conveno/core";
import {
  CliKind,
  type Message,
  NATIVE_ID_MAX,
  REPORTS_TO_ALIAS,
  RpcErrorCode,
  SESSION_ENDED_TEXT,
  type Session,
  type SessionId,
  SessionId as SessionIdSchema,
  STATUS_TEXT_MAX,
} from "@conveno/protocol";
import manifest from "../package.json" with { type: "json" };
import { answerElicitation, formNeed, mapForm } from "./elicitation.js";
import {
  AllowListPolicy,
  ASK_TIMEOUT_MS,
  AskSpawnerPolicy,
  convenoToolOf,
  type PermissionPolicy,
} from "./permission.js";
import type { AgentProcess } from "./process.js";
import { ToolTracker } from "./tools.js";

export const HOST_VERSION: string = manifest.version;
/** How long the agent gets to answer `initialize` and `session/new`. */
/** The most of a helper's answer one message carries; the daemon's text limit is 64 KiB. */
const ANSWER_MAX_CHARS = 30_000;

const cutAnswer = (t: string): string =>
  t.length <= ANSWER_MAX_CHARS
    ? t
    : `${t.slice(0, ANSWER_MAX_CHARS)}\n[The rest of the answer was cut.]`;

/** A plain line for a turn that did not end the normal way; undefined when it did. */
export function stopReasonNote(reason: string | undefined): string | undefined {
  switch (reason) {
    case "refusal":
      return "The model refused to continue this task.";
    case "max_tokens":
      return "The model ran out of room mid-answer, so the answer may be cut off.";
    case "max_turn_requests":
      return "The turn hit its limit on model requests, so the work may be unfinished.";
    case "cancelled":
      return "The turn was cancelled before it finished.";
    default:
      return undefined;
  }
}

/**
 * The first prompt: who the task is from and where the answer goes, like a task given to a Claude
 * subagent. Without a spawner there is no one to send the answer to.
 */
export function frameFirstTask(task: string, spec: { from: string; spawnedBy?: string }): string {
  return [
    "Conveno started this turn; the user did not type it.",
    spec.spawnedBy !== undefined
      ? `This task is from ${spec.from}, the lead session that started you as a background helper. When you finish, your final answer goes back to ${spec.from} automatically, so there is no need to be asked to report. Use the conveno send tool only to ask a question or share something before you finish.`
      : `This task is from ${spec.from}, who started you as a background helper.`,
    "Do not start a Conveno watcher: messages reach you without one. Do the task within what you were allowed to do; the repository's rules still apply.",
    "",
    "Task:",
    task,
  ].join("\n");
}

const SETUP_TIMEOUT_MS = 120_000;
/** Ask the daemon for work this often while idle, even without an event. */
export const WAKE_POLL_MS = 30_000;
/** After `session/cancel`, how long the turn gets to end before the agent is killed. */
export const STOP_GRACE_MS = 5_000;
/** How often the host looks for a stop request from `conveno stop`. */
const STOP_POLL_MS = 500;

/**
 * The daemon has no session for this host any more (removed, pruned) or ended it: the worker stops.
 * An away or offline session is not gone, so a sleep or a missed heartbeat never stops a worker.
 * The text check is for an older daemon that sends no reason.
 */
export function sessionGone(e: unknown): boolean {
  if (!(e instanceof ConvenoError) || e.code !== RpcErrorCode.NotFound) return false;
  if (e.reason !== undefined) return e.reason === "session_gone" || e.reason === "session_ended";
  return /No session with id/.test(e.message) || e.message.includes(SESSION_ENDED_TEXT);
}

/** A stop request file: `conveno stop` writes it next to the spawn record. */
export const stopRequestPath = (recordPath: string): string =>
  recordPath.replace(/\.json$/, ".stop");

export interface HostDeps {
  client: ConvenoClient;
  /** Start the ACP server the launch spec names. */
  startAgent(spec: AcpLaunchSpec): Promise<AgentProcess>;
  /** Default: ask the spawner about what the spec's `access` preset (via `accessAllows`) does not cover. */
  policy?: PermissionPolicy;
  /** Diagnostics; the host's stdout and stderr go to its log file. */
  log?(line: string): void;
  now?(): Date;
  wakePollMs?: number;
  heartbeatMs?: number;
  stopPollMs?: number;
  stopGraceMs?: number;
  setupTimeoutMs?: number;
  /** How long a denied tool call waits for the spawner's answer. Default: the launch spec's. */
  askTimeoutMs?: number;
}

export type StopReason =
  | { kind: "requested"; by: string }
  | { kind: "agent-exit"; code: number | null; signal: string | null }
  | { kind: "session-gone"; detail: string }
  | { kind: "failed"; detail: string };

/** The variables Conveno reads to find its daemon socket and data folder. */
const PATH_ENV_NAMES = [
  "XDG_RUNTIME_DIR",
  "XDG_DATA_HOME",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "USERNAME",
] as const;

/**
 * Env for the Conveno MCP server an ACP agent starts. Some agents (Grok Build 2) start it with a
 * scrubbed environment, and without these it would look for a different daemon.
 */
export function mcpPathEnv(env: Readonly<Record<string, string | undefined>>): EnvVariable[] {
  return PATH_ENV_NAMES.flatMap((name) => {
    const value = env[name];
    return value ? [{ name, value }] : [];
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s.`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A JSON-RPC error's own words: an agent that throws gets "Internal error" with the text in `data.details`. */
const requestReason = (e: unknown): string => {
  const details = (e as { data?: { details?: unknown } } | null)?.data?.details;
  return typeof details === "string" && details.trim() !== "" ? details.trim() : errText(e);
};

const describeStop = (r: StopReason): string => {
  switch (r.kind) {
    case "requested":
      return `stopped by ${r.by}`;
    case "agent-exit":
      return `its ACP server exited (${r.signal ? `signal ${r.signal}` : `code ${r.code ?? "none"}`})`;
    case "session-gone":
      return `its Conveno session ended (${r.detail})`;
    case "failed":
      return `it failed: ${r.detail}`;
  }
};

/**
 * Drive one worker until it stops. Returns the process exit code: 0 for a requested stop, 1 for
 * anything else.
 */
export async function runAcpHost(spec: AcpLaunchSpec, deps: HostDeps): Promise<number> {
  const host = new AcpHost(spec, deps);
  return host.run();
}

class AcpHost {
  private readonly client: ConvenoClient;
  private readonly log: (line: string) => void;
  private readonly policy: PermissionPolicy;
  private readonly tools = new ToolTracker();
  private sessionId: SessionId | undefined;
  /** The model label, sent again with each heartbeat so a restarted daemon still shows it. */
  private modelLabel: string | undefined;
  private acpSessionId: string | undefined;
  private conn: ClientConnection | undefined;
  private agent: AgentProcess | undefined;
  private stopReason: StopReason | undefined;
  private readonly stopCtl = new AbortController();
  /** Aborted to cancel the current prompt turn; pending permission policies see it too. */
  private turnCtl = new AbortController();
  private lastPromptFailure: string | undefined;
  /** The status line after a failed prompt, kept until the next prompt starts. */
  private failedText: string | undefined;
  private denials: string[] = [];
  /** The last denied call, shown on the row until the next turn starts. */
  private deniedText: string | undefined;
  /** The worker called Conveno's `send` (or `handoff`) in the turn that is running. */
  private sentThisTurn = false;
  /** The agent's message text since its last tool call in the turn that is running. */
  private turnText = "";
  /** The last non-empty message text before that tool call, for a turn that ends on a tool. */
  private priorText = "";
  /** How the turn that just ended stopped, as the agent reported it. */
  private turnStop: string | undefined;
  /** The daemon's `lastSentAt` of this session when the turn began. */
  private sentAtTurnStart: string | undefined;
  /** The messages the next turn's prompt hands over; undefined for the first task. */
  private answering: readonly Message[] | undefined;
  /** When the newest message from a session that the running turn hands over was sent. */
  private askedAt: string | undefined;
  /** Status updates go out one after another, so a late one cannot overwrite a newer one. */
  private statusChain: Promise<unknown> = Promise.resolve();
  private lastStatus: string | undefined;
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly spec: AcpLaunchSpec,
    private readonly deps: HostDeps,
  ) {
    this.client = deps.client;
    this.log = deps.log ?? ((line) => process.stderr.write(`[conveno acp-host] ${line}\n`));
    this.policy =
      deps.policy ??
      new AskSpawnerPolicy(new AllowListPolicy((call) => accessAllows(spec.access, call)), {
        spawnerName: spec.from,
        unanswered: spec.unanswered ?? "deny",
        timeoutMs: deps.askTimeoutMs ?? spec.askTimeoutMs ?? ASK_TIMEOUT_MS,
        ask: (p) => this.client["permission.ask"]({ sessionId: this.me, ...p }),
        waiting: (title) => this.waitingFor(title),
        cancelled: () => this.clearNeeds(),
        log: this.log,
      });
  }

  /** Ask the host to stop. The first reason wins. */
  stop(reason: StopReason): void {
    if (this.stopReason) return;
    this.stopReason = reason;
    this.log(`stopping: ${describeStop(reason)}`);
    this.stopCtl.abort();
    this.turnCtl.abort();
  }

  get stopping(): boolean {
    return this.stopReason !== undefined;
  }

  async run(): Promise<number> {
    const onSignal = () => this.stop({ kind: "requested", by: "a signal" });
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
    try {
      await this.setup();
      await this.loop();
    } catch (e) {
      if (!this.stopping) this.stop({ kind: "failed", detail: errText(e) });
    } finally {
      process.off("SIGTERM", onSignal);
      process.off("SIGINT", onSignal);
      await this.teardown();
    }
    return this.stopReason?.kind === "requested" ? 0 : 1;
  }

  /* ---- setup ---- */

  private async setup(): Promise<void> {
    const { spec } = this;
    const timeout = spec.setupTimeoutMs ?? this.deps.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
    this.agent = await this.deps.startAgent(spec);
    const agent = this.agent;
    this.log(`started ${spec.file} (pid ${agent.pid}) for ${spec.name}`);
    agent.exited.then(({ code, signal }) => {
      this.stop({ kind: "agent-exit", code, signal });
    });
    updateSpawnRecord(spec.record, { pid: process.pid, agentPid: agent.pid });
    this.every(this.deps.stopPollMs ?? STOP_POLL_MS, () => {
      const path = stopRequestPath(spec.record);
      if (existsSync(path)) {
        rmSync(path, { force: true });
        this.stop({ kind: "requested", by: "conveno stop" });
      }
    });

    const app = acpClient({ name: "conveno" })
      .onNotification(methods.client.session.update, ({ params }) => this.onUpdate(params))
      .onRequest(methods.client.session.requestPermission, ({ params }) =>
        this.onPermission(params),
      )
      .onRequest(methods.client.elicitation.create, ({ params }) => this.onElicitation(params));
    this.conn = app.connect(
      ndJsonStream(
        Writable.toWeb(agent.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(agent.stdout) as ReadableStream<Uint8Array>,
      ),
    );
    const conn = this.conn;

    // No fs or terminal capability: the agent uses its own tools in the worker's folder, under its
    // own permission rules, and asks through session/request_permission when they say so.
    const init = await this.untilStopped(
      withTimeout(
        conn.agent.request(methods.agent.initialize, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            // The agent may ask the person a question in a form; Conveno shows it as a need.
            elicitation: { form: {} },
          },
          clientInfo: { name: "conveno", version: HOST_VERSION },
        }),
        timeout,
        "initialize",
      ),
    );
    const agentVersion = init.agentInfo?.version?.trim().slice(0, 64);
    this.log(
      `initialize: protocol ${init.protocolVersion}, agent ${init.agentInfo?.name ?? "unknown"} ${agentVersion ?? ""}`,
    );

    // The session is created before Conveno's session is registered, so a worker whose agent
    // cannot start a session (not signed in, say) never shows up, and the spawner gets the failure
    // with the log. The MCP server the agent starts here waits for the registration (acp-attach).
    const mcpEnv = mcpPathEnv(process.env);
    const created = await this.untilStopped(
      withTimeout(
        conn.agent.request(methods.agent.session.new, {
          cwd: spec.cwd,
          mcpServers: spec.mcp
            ? [
                {
                  name: "conveno",
                  command: spec.mcp.command,
                  args: spec.mcp.args,
                  env: mcpEnv,
                },
              ]
            : [],
          ...(spec.sessionMeta ? { _meta: spec.sessionMeta } : {}),
        }),
        timeout,
        "session/new",
      ),
    );
    this.acpSessionId = created.sessionId;
    this.log(`session/new: ${created.sessionId}`);
    // Put the CLI in the mode that matches the access preset, when it offers one.
    const mode = spec.mode;
    if (mode && created.modes?.availableModes.some((m) => m.id === mode)) {
      await this.untilStopped(
        withTimeout(
          conn.agent.request(methods.agent.session.setMode, {
            sessionId: created.sessionId,
            modeId: mode,
          }),
          timeout,
          "session/set_mode",
        ),
      ).then(
        () => this.log(`mode: ${mode}`),
        (e: unknown) => this.log(`could not set mode ${mode}: ${errText(e)}`),
      );
    } else if (mode) {
      // Some agents (OpenCode) offer the mode only as a session config option.
      const configId = modeConfigId(created.configOptions, mode);
      if (configId) {
        await this.untilStopped(
          withTimeout(
            conn.agent.request(methods.agent.session.setConfigOption, {
              sessionId: created.sessionId,
              configId,
              value: mode,
            }),
            timeout,
            "session/set_config_option",
          ),
        ).then(
          () => this.log(`mode: ${mode} (config option ${configId})`),
          (e: unknown) => this.log(`could not set mode ${mode}: ${errText(e)}`),
        );
      }
    }

    const modelState = await this.applyModel(
      conn,
      created.sessionId,
      created.configOptions,
      timeout,
    );

    const spawnedBy = SessionIdSchema.safeParse(spec.spawnedBy);
    const { session } = await this.client["session.register"]({
      name: spec.name,
      cli: CliKind.parse(spec.cli),
      cwd: spec.cwd,
      pid: process.pid,
      // The host is what keeps this session alive, so it is the session's host process.
      hostPid: process.pid,
      spawned: true,
      acp: true,
      ...(spawnedBy.success ? { spawnedBy: spawnedBy.data } : {}),
      ...(agentVersion ? { cliVersion: agentVersion } : {}),
      ...(modelState.label ? { model: modelState.label.slice(0, 200) } : {}),
    });
    this.sessionId = session.id;
    this.modelLabel = modelState.label?.slice(0, 200);
    // The agent's own id for this conversation (the hooks that would record it are switched off).
    await this.client["session.setNative"]({
      sessionId: session.id,
      nativeId: created.sessionId.slice(0, NATIVE_ID_MAX),
    }).catch((e: unknown) => this.log(`could not record the ACP session id: ${errText(e)}`));
    updateSpawnRecord(spec.record, {
      pid: process.pid,
      sessionId: session.id,
      agentPid: agent.pid,
    });
    this.log(`registered as ${session.name} (${session.id})`);
    for (const note of modelState.notes) {
      await this.tell(`[conveno] Worker ${spec.name}: ${note}`);
    }
    this.every(this.deps.heartbeatMs ?? HEARTBEAT_INTERVAL_MS, () => this.heartbeat());
  }

  /**
   * Set the worker's model, then its effort (the effort list can change with the model), through
   * the CLI's session config options. Never fails the worker: a name the CLI does not offer or an
   * error keeps the CLI's default and leaves a note for the spawner.
   */
  private async applyModel(
    conn: ClientConnection,
    sessionId: string,
    initial: unknown,
    timeout: number,
  ): Promise<{ label: string | undefined; notes: string[] }> {
    const { spec } = this;
    let options: unknown = initial;
    const notes: string[] = [];
    const set = async (kind: "model" | "effort", want: string | undefined) => {
      if (!want) return;
      const opt = findModelOption(options, kind);
      if (!opt) {
        // The CLI has no such option (for example a model without effort levels): say so.
        this.log(`${kind}: '${want}' not offered; ${spec.cli} has no ${kind} choice here`);
        notes.push(
          `${kind} '${want}' is not offered by ${spec.cli}: it has no ${kind} choice here.`,
        );
        return;
      }
      if (!opt.values.some((v) => v.value === want)) {
        const names = opt.values.map((v) => v.value);
        const offered =
          names.slice(0, 20).join(", ") +
          (names.length > 20 ? ` and ${names.length - 20} more` : "");
        this.log(
          `${kind}: '${want}' not offered${opt.current ? `; using ${opt.current}` : ""}. Offered: ${offered}`,
        );
        notes.push(
          `${kind} '${want}' is not offered by ${spec.cli}${opt.current ? `; it uses ${opt.current}` : ""}. Offered: ${offered}.`,
        );
        return;
      }
      try {
        const r = await this.untilStopped(
          withTimeout(
            conn.agent.request(methods.agent.session.setConfigOption, {
              sessionId,
              configId: opt.id,
              value: want,
            }),
            timeout,
            "session/set_config_option",
          ),
        );
        if (Array.isArray(r?.configOptions) && r.configOptions.length > 0) {
          options = r.configOptions;
        }
      } catch (e) {
        this.log(`could not set ${kind} ${want}: ${errText(e)}`);
        notes.push(`${kind} '${want}' could not be set on ${spec.cli}; it keeps its default.`);
      }
    };
    await set("model", spec.model);
    await set("effort", spec.effort);
    const m = findModelOption(options, "model");
    const e = findModelOption(options, "effort");
    const label = modelLabel({
      ...(m?.current ? { model: m.current } : {}),
      ...(e?.current ? { effort: e.current } : {}),
    });
    if (label) this.log(`model: ${label}`);
    if (spec.modelMenuPath && m) {
      writeModelMenu(
        spec.modelMenuPath,
        CliKind.parse(spec.cli),
        menuFromConfigOptions(options, new Date().toISOString()),
      );
    }
    return { label, notes };
  }

  /* ---- the turn loop ---- */

  private async loop(): Promise<void> {
    let next: string | null = this.spec.task ?? null;
    // No first task: ready for messages now. Otherwise turn.end makes the session idle.
    if (next === null) await this.status("idle", null);
    else next = frameFirstTask(next, this.spec);
    while (!this.stopping) {
      if (next !== null) {
        const finished = await this.prompt(next);
        if (this.stopping) break;
        await this.reportTurnEnd(finished);
        next = await this.endTurn();
      } else {
        next = await this.waitForWork();
      }
    }
  }

  /** Report the end of a turn. Returns the prompt to continue with, or null to wait for work. */
  private async endTurn(): Promise<string | null> {
    try {
      const r = await this.client["turn.end"]({ sessionId: this.me, allowContinue: true });
      this.answering = r.messages;
      const next = formatContinuation(r.messages, r.orchestrator, r.remaining) || null;
      if (next === null) await this.status(undefined, this.failedText ?? this.deniedText ?? null);
      return next;
    } catch (e) {
      if (sessionGone(e)) {
        this.stop({ kind: "session-gone", detail: errText(e) });
        return null;
      }
      // The daemon may be restarting. If the call reached it, what it handed over is marked
      // delivered and stays readable with the inbox tool. Mark the session idle, so turn.wake can
      // hand over what arrives next.
      this.log(`turn.end failed: ${errText(e)}`);
      await this.status("idle", this.failedText ?? this.deniedText ?? null);
      return null;
    }
  }

  /**
   * One prompt turn. Resolves when the agent answers `session/prompt` or the host stops. True when
   * the turn ran to its end; false when the prompt failed (the spawner was told) or the host stopped.
   */
  private async prompt(text: string): Promise<boolean> {
    const conn = this.conn;
    const sid = this.acpSessionId;
    if (!conn || !sid) return false;
    this.turnCtl = new AbortController();
    this.failedText = undefined;
    this.denials = [];
    this.deniedText = undefined;
    this.sentThisTurn = false;
    this.turnText = "";
    this.priorText = "";
    this.turnStop = undefined;
    this.askedAt = (this.answering ?? [])
      .filter((m) => m.kind !== "system")
      .map((m) => m.createdAt)
      .sort()
      .at(-1);
    this.answering = undefined;
    this.sentAtTurnStart = await this.lastSentAt();
    await this.status("busy", null);
    const turn = conn.agent.request(methods.agent.session.prompt, {
      sessionId: sid,
      prompt: [{ type: "text", text }],
    });
    try {
      const done = await this.untilStopped(turn);
      this.turnStop = (done as { stopReason?: string } | undefined)?.stopReason;
    } catch (e) {
      if (!this.stopping) {
        const reason = requestReason(e);
        this.log(`session/prompt failed: ${reason}`);
        await this.promptFailed(reason);
        return false;
      }
      // Stopping mid-turn: ask the agent to cancel, and give the turn a moment to end cleanly.
      await conn.agent
        .notify(methods.agent.session.cancel, { sessionId: sid })
        .catch(() => undefined);
      const grace = this.deps.stopGraceMs ?? STOP_GRACE_MS;
      await Promise.race([
        turn.then(
          () => undefined,
          () => undefined,
        ),
        new Promise((r) => setTimeout(r, grace).unref()),
      ]);
      return false;
    }
    return true;
  }

  /**
   * Idle: wait until the daemon hands this session messages through `turn.wake`, then return the
   * prompt for them. It asks on every `message.received` or `session.updated` event for this
   * session and every `wakePollMs`. Returns null when the host is stopping.
   */
  private async waitForWork(): Promise<string | null> {
    const id = this.me;
    const listenerId = randomBytes(12).toString("base64url");
    let dirty = false;
    let poke: (() => void) | undefined;
    const off = this.client.onEvent((e) => {
      // The daemon sends `message.received` only to the recipient's subscription.
      if (
        e.event === "message.received" ||
        (e.event === "session.updated" && e.data.session.id === id)
      ) {
        dirty = true;
        poke?.();
      }
    });
    const pollMs = this.deps.wakePollMs ?? WAKE_POLL_MS;
    try {
      // Subscribed again on every idle period: the client may have reconnected since.
      await this.client["events.subscribe"]({
        sessionId: id,
        topics: ["message.received", "session.updated"],
      });
      while (!this.stopping) {
        dirty = false;
        const r = await this.client["turn.wake"]({ sessionId: id, listenerId });
        if (r.messages.length > 0) {
          this.answering = r.messages;
          return formatContinuation(r.messages, r.orchestrator, r.remaining);
        }
        if (r.superseded) {
          // Nothing else should listen for this session; take the role back with a fresh id.
          this.log("turn.wake: superseded; listening again");
          return null;
        }
        if (dirty) continue;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(t);
            this.stopCtl.signal.removeEventListener("abort", done);
            poke = undefined;
            resolve();
          };
          const t = setTimeout(done, pollMs);
          poke = done;
          this.stopCtl.signal.addEventListener("abort", done);
        });
      }
      return null;
    } catch (e) {
      if (this.stopping) return null;
      if (sessionGone(e)) {
        this.stop({ kind: "session-gone", detail: errText(e) });
        return null;
      }
      // The daemon may be restarting. Wait a poll period and try again.
      this.log(`waiting for work failed: ${errText(e)}`);
      await new Promise((r) => setTimeout(r, Math.min(pollMs, 5_000)).unref());
      return null;
    } finally {
      off();
    }
  }

  /* ---- agent to client ---- */

  private onUpdate(n: SessionNotification): void {
    if (n.sessionId !== this.acpSessionId) return;
    this.collectAnswer(n.update as { sessionUpdate: string; content?: unknown });
    const doing = this.tools.update(n.update as Parameters<ToolTracker["update"]>[0]);
    const id = (n.update as { toolCallId?: string }).toolCallId;
    if (id !== undefined) this.noteConvenoCall(this.tools.tools.get(id));
    if (doing !== undefined && doing !== this.lastStatus) {
      this.lastStatus = doing;
      // A denial stays on the card until the next turn, whatever the agent does after it.
      void this.status(undefined, this.deniedText ?? doing);
    }
  }

  /** Keep the agent's own words: the text after its last tool call is the turn's answer. */
  private collectAnswer(u: { sessionUpdate: string; content?: unknown }): void {
    if (u.sessionUpdate === "tool_call") {
      if (this.turnText.trim() !== "") this.priorText = this.turnText;
      this.turnText = "";
      return;
    }
    if (u.sessionUpdate !== "agent_message_chunk") return;
    const c = u.content as { type?: string; text?: unknown } | undefined;
    if (c?.type === "text" && typeof c.text === "string") this.turnText += c.text;
  }

  private async onPermission(p: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    // A request that arrives while the turn is being cancelled is answered `cancelled` (cancellation.mdx).
    if (this.turnCtl.signal.aborted) return { outcome: { outcome: "cancelled" } };
    const known = this.tools.tools.get(p.toolCall.toolCallId) ?? {};
    const title = p.toolCall.title ?? known.title;
    const kind = p.toolCall.kind ?? known.kind;
    const rawInput = p.toolCall.rawInput ?? known.rawInput;
    this.noteConvenoCall({ title, kind, rawInput });
    const ask = {
      toolCallId: p.toolCall.toolCallId,
      ...(title ? { title } : {}),
      ...(kind ? { kind } : {}),
      ...(rawInput !== undefined && rawInput !== null ? { rawInput } : {}),
      options: p.options,
    };
    const signal = this.turnCtl.signal;
    const decision = await Promise.race([
      this.policy.decide(ask, signal),
      new Promise<null>((r) => signal.addEventListener("abort", () => r(null), { once: true })),
    ]);
    if (decision === null || signal.aborted) return { outcome: { outcome: "cancelled" } };
    this.log(`permission: ${decision.reason}`);
    if (!decision.allowed) {
      const what = `${title ?? "a tool call"} (${kind ?? "other"})`;
      this.denials.push(`${what}: ${decision.why ?? "it was not allowed"}`);
      this.deniedText = `denied: ${title ?? what}`;
      void this.status(undefined, this.deniedText);
    }
    return { outcome: decision.outcome };
  }

  /** A question from the agent: the person answers on Conveno's screen, or the time is up. */
  private async onElicitation(p: CreateElicitationRequest): Promise<CreateElicitationResponse> {
    const signal = this.turnCtl.signal;
    if (signal.aborted || !this.sessionId) return { action: "cancel" };
    const form = mapForm(p);
    if (!form) {
      this.log(`question declined: ${p.mode} request that Conveno cannot show`);
      return { action: "decline" };
    }
    const sessionId = this.sessionId;
    const timeoutMs = this.deps.askTimeoutMs ?? this.spec.askTimeoutMs ?? ASK_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    let id: string;
    try {
      ({
        need: { id },
      } = await this.client["needs.set"]({
        sessionId,
        need: formNeed(
          `q-${randomBytes(6).toString("base64url")}`,
          form,
          new Date(deadline).toISOString(),
        ),
      }));
    } catch (e) {
      this.log(`could not show a question: ${errText(e)}`);
      return { action: "decline" };
    }
    await this.waitingFor(`question: ${form.text.split("\n")[0] ?? ""}`.slice(0, 200));
    const abort = new Promise<null>((r) => {
      if (signal.aborted) r(null);
      else signal.addEventListener("abort", () => r(null), { once: true });
    });
    let reason: "expired" | "cancelled" = "expired";
    try {
      while (Date.now() < deadline) {
        const got = await Promise.race([
          this.client["needs.wait"]({
            sessionId,
            id,
            timeoutMs: Math.max(1, Math.min(deadline - Date.now(), 30_000)),
          }),
          abort,
        ]);
        if (got === null) {
          reason = "cancelled";
          break;
        }
        if (got.outcome === "answered" && got.answer) {
          return answerElicitation(form, got.answer);
        }
        if (got.outcome === "cleared") return { action: "cancel" };
      }
    } catch (e) {
      this.log(`waiting for an answer failed: ${errText(e)}`);
    } finally {
      await this.waitingFor(null);
    }
    await this.client["needs.clear"]({ sessionId, id, reason }).catch(() => undefined);
    return { action: "cancel" };
  }

  /* ---- daemon ---- */

  private get me(): SessionId {
    if (!this.sessionId) throw new Error("The session is not registered yet.");
    return this.sessionId;
  }

  private async status(status: "busy" | "idle" | undefined, statusText: string | null | undefined) {
    if (!this.sessionId) return;
    const text = typeof statusText === "string" ? statusText.slice(0, STATUS_TEXT_MAX) : statusText;
    if (status === undefined && text === undefined) return;
    const sessionId = this.sessionId;
    const send = () =>
      this.client["session.setStatus"]({
        sessionId,
        ...(status ? { status } : {}),
        ...(text !== undefined ? { statusText: text } : {}),
      }).catch(() => undefined);
    const done = this.statusChain.then(send, send);
    this.statusChain = done;
    await done;
  }

  /** This session as the daemon has it now; undefined when unknown. */
  private async self(): Promise<Session | undefined> {
    if (!this.sessionId) return undefined;
    try {
      const { sessions } = await this.client["session.list"]({ includeOffline: true });
      return sessions.find((x) => x.id === this.sessionId);
    } catch {
      return undefined;
    }
  }

  /** When the daemon last saw this session send a message; undefined if never, or unknown. */
  private async lastSentAt(): Promise<string | undefined> {
    return (await this.self())?.lastSentAt;
  }

  /** How a notice names this worker: by its name now, which a rename may have changed. */
  private async who(): Promise<string> {
    const name = (await this.self())?.name ?? this.spec.name;
    return `[conveno] Worker ${name} (${this.spec.cli}, over ACP)`;
  }

  /** The turn was cancelled: nothing waits on the person any more. Never throws. */
  private async clearNeeds(): Promise<void> {
    if (!this.sessionId) return;
    await this.client["needs.clear"]({ sessionId: this.sessionId, reason: "cancelled" }).catch(
      () => undefined,
    );
  }

  /** Show that the worker waits for its spawner's answer; null puts the usual status back. */
  private async waitingFor(title: string | null): Promise<void> {
    await this.status(
      undefined,
      title === null
        ? (this.deniedText ?? this.lastStatus ?? null)
        : `waiting for permission: ${title}`,
    );
  }

  private async heartbeat(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await this.client["session.heartbeat"]({
        sessionId: this.sessionId,
        ...(this.modelLabel ? { model: this.modelLabel } : {}),
      });
    } catch (e) {
      if (sessionGone(e)) {
        this.stop({ kind: "session-gone", detail: errText(e) });
      }
      // Anything else: the daemon may be restarting; the next tick retries.
    }
  }

  /**
   * The agent refused a prompt. Not signed in is final: the worker could never run, so it stops,
   * and its spawner is told why (the stop notice carries the reason). Any other failure keeps the
   * worker running, shows in its status line, and goes to the spawner once per reason.
   */
  private async promptFailed(reason: string): Promise<void> {
    if (/authentication required|not (logged|signed) in|unauthenticated/i.test(reason)) {
      const detail = `${reason}. Sign in to ${this.spec.cli} on its own, then spawn it again`;
      await this.status("idle", `Failed: ${detail}`);
      this.stop({ kind: "failed", detail });
      return;
    }
    this.failedText = `Last prompt failed: ${reason}`;
    await this.status("idle", this.failedText);
    if (reason === this.lastPromptFailure) return;
    this.lastPromptFailure = reason;
    await this.tell(
      `${await this.who()} could not run a prompt: ${reason}. It keeps running and takes the next message.`,
    );
  }

  /** Remember that the worker sent something this turn. Only Conveno's own send tools count. */
  private noteConvenoCall(
    call: { title?: string | undefined; kind?: string | undefined; rawInput?: unknown } | undefined,
  ) {
    if (!call) return;
    const tool = convenoToolOf(call);
    if (tool === "send" || tool === "handoff") this.sentThisTurn = true;
  }

  /**
   * One note to the spawner about the turn that just ended: the worker finished without sending
   * anything, and/or which tool calls were denied. Nothing when there is no spawner (a spawn from
   * a terminal), when the worker did reply and nothing was denied, or when the prompt failed.
   */
  private async reportTurnEnd(finished: boolean): Promise<void> {
    const denials = this.denials;
    this.denials = [];
    this.log(
      `turn ended: ${this.turnStop ?? "no stop reason"}, ${this.turnText.length} characters of answer`,
    );
    if (!this.spec.spawnedBy) return;
    // The tool title is the fast path; the daemon knows whether this session really sent something
    // (Codex's code mode and OpenCode name their calls in other ways). A reply sent after the
    // newest message the turn hands over counts too: a message that came in while the worker was
    // replying in the turn before is handed over in this one, already answered.
    let silent = finished && !this.sentThisTurn;
    if (silent) {
      const sent = await this.lastSentAt();
      const askedAt = this.askedAt;
      if (sent !== this.sentAtTurnStart) silent = false;
      else if (sent !== undefined && askedAt !== undefined && sent >= askedAt) silent = false;
    }
    const answer = (this.turnText.trim() || this.priorText.trim()).slice(0, ANSWER_MAX_CHARS * 2);
    const stopNote = stopReasonNote(this.turnStop);
    if (denials.length === 0 && !silent && !stopNote) return;
    const who = await this.who();
    const lines: string[] = [];
    if (silent && answer !== "") {
      // The helper answered in its own words and never called send: that answer is its reply.
      lines.push(cutAnswer(answer));
    } else if (silent) {
      lines.push(`${who} finished its turn without replying.`);
    }
    if (stopNote) lines.push(silent && answer !== "" ? `(${stopNote})` : stopNote);
    if (denials.length > 0) {
      const list = denials.slice(0, 5).map((d) => `- ${d}`);
      if (denials.length > 5) list.push(`- and ${denials.length - 5} more`);
      lines.push(
        silent
          ? "These tool calls were not allowed in its last turn:"
          : `${who} had tool calls that were not allowed in its last turn:`,
        ...list,
      );
    }
    await this.tell(lines.join("\n"));
  }

  /**
   * Send a text message from this session to the session it reports to: its spawner, or the lead
   * it was handed to. The daemon resolves `@reports-to`, so a stale id is never used. Never throws.
   */
  private async tell(text: string): Promise<void> {
    if (!this.spec.spawnedBy || !this.sessionId) return;
    await this.client["message.send"]({
      sessionId: this.sessionId,
      to: REPORTS_TO_ALIAS,
      kind: "text",
      body: { text },
    } as Parameters<ConvenoClient["message.send"]>[0]).catch((e: unknown) => {
      this.log(`could not message the spawner: ${errText(e)}`);
    });
  }

  /* ---- helpers ---- */

  private every(ms: number, fn: () => unknown): void {
    const t = setInterval(() => void fn(), ms);
    t.unref();
    this.timers.push(t);
  }

  /** `p`, or a rejection as soon as the host is asked to stop. */
  private untilStopped<T>(p: Promise<T>): Promise<T> {
    const signal = this.stopCtl.signal;
    if (signal.aborted) return Promise.reject(new Error("stopping"));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new Error("stopping"));
      signal.addEventListener("abort", onAbort, { once: true });
      p.then(
        (v) => {
          signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  }

  private async teardown(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    const reason = this.stopReason ?? { kind: "failed", detail: "unknown" };

    // Close stdin first: an ACP server on stdio exits when its input ends. Then end the tree.
    const agent = this.agent;
    if (agent) {
      this.conn?.close();
      agent.stdin.end();
      const grace = this.deps.stopGraceMs ?? STOP_GRACE_MS;
      const exited = await Promise.race([
        agent.exited.then(() => true),
        new Promise<false>((r) => setTimeout(() => r(false), grace).unref()),
      ]);
      // The server may be gone while tools it started still run in its group: end them too.
      agent.killTree();
      if (!exited) this.log(`killed ${this.spec.file} (pid ${agent.pid}) after ${grace} ms`);
    }

    if (this.sessionId) {
      const why = describeStop(reason);
      if (reason.kind !== "session-gone") {
        await this.tell(`${await this.who()} stopped: ${why}. Its session is now offline.`);
      }
      await this.client["session.unregister"]({ sessionId: this.sessionId }).catch(() => undefined);
    }
    rmSync(this.spec.record, { force: true });
    rmSync(stopRequestPath(this.spec.record), { force: true });
    this.log(`stopped: ${describeStop(reason)}`);
  }
}

/**
 * The id of a session config option in the `mode` category (or with id `mode`) that offers `value`,
 * from `session/new`'s `configOptions`. Undefined when there is none.
 */
function modeConfigId(options: unknown, value: string): string | undefined {
  if (!Array.isArray(options)) return undefined;
  for (const o of options as { id?: unknown; category?: unknown; options?: unknown }[]) {
    if (o?.category !== "mode" && o?.id !== "mode") continue;
    const values = (Array.isArray(o.options) ? o.options : []).flatMap((x: unknown) => {
      const item = x as { value?: unknown; options?: unknown };
      return Array.isArray(item?.options) ? (item.options as { value?: unknown }[]) : [item];
    });
    if (typeof o.id === "string" && values.some((v) => v?.value === value)) return o.id;
  }
  return undefined;
}
