import { execFile, spawn, spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  RELAY_HANDED_MARKER,
  RELAY_SUBCOMMAND,
  readServerFile,
  type ServerFile,
} from "@conveno/adapter-antigravity";
import { connect } from "@conveno/client";
import {
  type Ancestry,
  askedMarker,
  type ConvenoClient,
  classifyRouteFailure,
  type DaemonWakeHost,
  defaultIsAlive,
  findOnPath,
  isStaleFailure,
  processStartTime,
  type Resolved,
  type RouteFailure,
  routeTracker,
  runWaker as sharedWaker,
  type WakeStop,
} from "@conveno/core";
import type { Session } from "@conveno/protocol";
import { lsHttpRoute } from "./agy-log.js";
import { watchConversation } from "./agy-watch.js";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * `conveno agy-relay` (hidden): the idle wake for Antigravity. The agent runs it with
 * `run_command` (the Conveno relay rule and the Stop hook ask it to), so it gets what agy gives the
 * agent's own shell: `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_AGENTAPI_EXE` (agy itself),
 * `ANTIGRAVITY_APP_DATA_DIR`, and the language server's address and CSRF token
 * (`ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`). The token is good for the whole window, not
 * only for that command (checked live, agy 1.5.26).
 *
 * The command hands all of that to the Conveno daemon (`wake.host`, over the same-user socket) and
 * exits at once, printing one short line ("Relay on. End your turn now."), so agy shows one collapsed line and no running task. The daemon
 * keeps it in memory only and runs one relay per agy window (`serveRelay`): the shared waker for the
 * Conveno session whose native id is the conversation, sending each batch with
 * `<agy> agentapi send-message <conversation id> <text>`, which starts a turn in an idle
 * conversation. When the window moves to another conversation (/clear, /resume) the relay stops,
 * and the next turn end there asks for it again; it stops within about a second of agy exiting. When the daemon cannot take it
 * (an older daemon, or none), the command starts the same relay as a process of its own, outside
 * agy's command: detached on POSIX, through WMI on Windows, where agy kills every process of a
 * command's job object when the command ends and allows no breakaway (checked live, agy 1.5.26).
 *
 * The daemon runs the same relay for a window the antigravity `Stop` hook hands over without the
 * model: one attached to agy's shared server (the address and token come from its discovery file)
 * or one `conveno spawn-run` started with `ANTIGRAVITY_SERVER_CSRF_TOKEN` (the runner gave the
 * daemon the token, `wake.token`; `findLsAddress` reads the port from agy's log). After a hand-over from the chat the command leaves a marker,
 * and the next `PreInvocation` hook ends the turn, so the model writes no reply.
 *
 * `send-message` answers exit 0 and echoes any recipient id, even one no conversation has (agy
 * 1.5.25, checked live), so a send alone never proves the conversation exists. The relay asks
 * `agentapi get-conversation-metadata <id>` first (exit 1 with `NotFound` for an unknown id) and
 * checks that the reply names the conversation it was sent to.
 */

/** The shared waker of `@conveno/core`. */
export type RunWaker = typeof sharedWaker;

/** What a relay needs from its agy window. `env` holds the CSRF token: never log or store it. */
export interface RelayWindow {
  conversationId: string;
  /** agy itself (`ANTIGRAVITY_AGENTAPI_EXE`). */
  exe: string;
  /** agy's data folder, whose log tells permission prompts and cancelled turns. */
  appDataDir?: string;
  /** The `ANTIGRAVITY_*` variables agy gave the agent's shell, for `agentapi`. */
  env: Readonly<Record<string, string>>;
  /** The agy process: the relay ends when it exits. */
  agyPid?: number;
  /** The agy process is a serve host with many chats: this relay stays on its own chat. */
  serve?: boolean;
}

export interface ServeDeps {
  platform: NodeJS.Platform;
  /** A client of the daemon. Called again after a failed connection. */
  connect: () => Promise<ConvenoClient>;
  isAlive: (pid: number) => boolean;
  /** Stops the relay. */
  signal: AbortSignal;
  /** Replaces the shared waker, for tests. */
  runWaker?: RunWaker;
  /** How often to look for the session while it is not there yet. Default 3 s. */
  pollMs?: number;
  /** How long to look for the session before giving up. Default 10 minutes. */
  findMs?: number;
  /** First wait after a failed connection; doubles up to 60 s. Default 2 s. */
  retryMs?: number;
  /** How often to check that agy still runs. Default 1 s. */
  agyPollMs?: number;
  /** Replaces the process runner of `agentapi`, for tests. */
  run?: SendRun;
  /** Replaces the reader of agy's log (permission prompts, cancelled turns), for tests. */
  watch?: typeof watchConversation;
  /** Replaces the check that the window still shows a conversation, for tests. */
  shown?: (conversationId: string) => Promise<boolean | undefined>;
  /** Replaces the reader of agy's `cli-server.json` (a serve host's own route), for tests. */
  serverFile?: () => Promise<ServerFile | undefined>;
  /** Replaces the reader of a process's start time, for tests. */
  startTime?: (pid: number) => Promise<string | undefined>;
  /** How often an idle relay checks that its route still answers. Default 60 s. */
  probeMs?: number;
  /** How long refusals on an unchanged route must go on before the route is called stale. Default 30 s. */
  refusalMs?: number;
  /** Replaces the clock the refusal window runs on, for tests. */
  now?: () => number;
  /** A line for the daemon log (a route change). Never anything from `env`. */
  log?: (line: string) => void;
  /** The route went stale and the relay ends: a short reason, never a secret. */
  onStale?: (reason: string) => void;
  /** Gives the caller a way to make the relay look at its route again now. */
  onRefresh?: (refresh: () => void) => void;
}

/** How the command hands a window to the daemon. True: the daemon runs its relay now. */
export type HandOver = (ctx: Ctx, w: RelayWindow) => Promise<boolean | "already">;
/** How the command starts the relay as a process of its own, outside agy's command. */
export type Detach = (ctx: Ctx, agyPid: number | undefined) => Promise<void>;

export interface AgyRelayDeps extends Partial<Omit<ServeDeps, "platform" | "connect" | "isAlive">> {
  /** Replaces the hand-over to the daemon, for tests. */
  handOver?: HandOver;
  /** Replaces the start of a relay process of its own, for tests. */
  detach?: Detach;
}

/**
 * How a run of `agentapi` ended. `sent`: exit 0. `failed`: it could not start or exited non-zero.
 * `unknown`: it was killed at the time limit, after agy may already have acted.
 */
type SendResult = "sent" | "failed" | "unknown";
/** How a run ended, and what it printed on stdout. */
interface RunOutput {
  result: SendResult;
  stdout: string;
  /** What it printed on stderr, when anything (agy prints a refused connection there). */
  stderr?: string;
}
export type SendRun = (
  file: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
) => Promise<RunOutput>;

/**
 * Time limit of one `agentapi send-message`. It normally answers within about a second; the limit
 * only stops a hung run. It is long so a slow send that succeeds is not taken for a failure.
 */
export const SEND_TIMEOUT_MS = 120_000;

/** Time limit of `agentapi get-conversation-metadata`, a local lookup. */
const LOOKUP_TIMEOUT_MS = 15_000;

/** Runs the file directly, never through a shell, so every argument stays one argument. */
export const runSend: SendRun = (file, args, timeoutMs, env) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: "utf8", ...(env ? { env } : {}) },
      (err, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : "";
        const errText = typeof stderr === "string" ? stderr.slice(0, 4_000) : "";
        const withErr = errText !== "" ? { stderr: errText } : {};
        if (!err) return resolve({ result: "sent", stdout: out, ...withErr });
        // Killed by the time limit (or for too much output): it ran, and may have sent.
        const killed = (err as { killed?: boolean }).killed;
        resolve({ result: killed ? "unknown" : "failed", stdout: out, ...withErr });
      },
    );
  });

/**
 * How `agentapi` runs: the platform, a replacement runner for tests, and the environment it gets
 * (the window's language server address and CSRF token, when the relay runs in the daemon).
 */
interface AgentApiIo {
  platform: NodeJS.Platform;
  run?: SendRun;
  env?: NodeJS.ProcessEnv;
}

/** The JSON object agy printed, or undefined. */
function parseReply(stdout: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(stdout);
    return v !== null && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when a `send-message` reply says the text went to `conversationId`: no `error`, and
 * `response.sendMessage.recipientId` is that id. A reply that is not JSON is taken at its exit
 * code, so a future agy that prints something else still delivers.
 */
export function replyNamesRecipient(stdout: string, conversationId: string): boolean {
  const reply = parseReply(stdout);
  if (reply === undefined) return true;
  if (reply.error !== undefined && reply.error !== "") return false;
  const response = reply.response as { sendMessage?: { recipientId?: unknown } } | undefined;
  return response?.sendMessage?.recipientId === conversationId;
}

/**
 * Does agy know this conversation: `agentapi get-conversation-metadata <id>`. False only when agy
 * answered that it was not found; undefined when the lookup failed some other way.
 */
export async function conversationKnown(
  io: AgentApiIo,
  exe: string,
  conversationId: string,
): Promise<boolean | undefined> {
  const r = await probeConversation(io, exe, conversationId);
  return r === "ok" ? true : r === "not_found" ? false : undefined;
}

/**
 * `agentapi get-conversation-metadata <id>`, and how it failed: `not_found` (agy does not know the
 * conversation), `refused` (nothing listens on the address: the server moved), `unauthorized` (the
 * token was rejected) or `other`.
 */
export async function probeConversation(
  io: AgentApiIo,
  exe: string,
  conversationId: string,
): Promise<"ok" | RouteFailure> {
  if (io.platform === "win32" && !/\.exe$/i.test(exe)) return "other";
  try {
    const r = await (io.run ?? runSend)(
      exe,
      ["agentapi", "get-conversation-metadata", conversationId],
      LOOKUP_TIMEOUT_MS,
      ...(io.env ? [io.env] : []),
    );
    if (r.result === "sent") return "ok";
    if (r.result === "unknown") return "other";
    return classifyRouteFailure(r.stdout, r.stderr);
  } catch {
    return "other";
  }
}

// Conversation ids are UUIDs; the value becomes an argument of agy.
const UUID = /^[0-9a-fA-F-]{8,64}$/;

/**
 * Longest text sent as one argument. A Windows command line holds 32767 characters; a longer batch
 * is announced in one line and read with the inbox tool, where the messages stay.
 */
export const MAX_TEXT_CHARS = 16_000;

export function relayText(text: string, count: number): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `[conveno] ${count} message${count === 1 ? "" : "s"} arrived through Conveno, too long to show here. Conveno started this turn; the user did not type it. Read them with the inbox tool (unread_only false).`;
}

/**
 * Run `<agy> agentapi send-message <conversation> <text>`. The executable is run directly, never
 * through a shell, so the text stays one argument; on Windows only a real `.exe` is run, because a
 * `.cmd` or `.bat` shim would have cmd.exe parse the text. False when no turn started, or when the
 * reply names another recipient or an error. A send killed at the time limit counts as sent, so the
 * waker does not requeue messages agy may already have taken and send them twice (they stay
 * readable with the inbox tool).
 */
export async function sendToConversation(
  io: AgentApiIo,
  exe: string,
  conversationId: string,
  text: string,
): Promise<boolean> {
  return (await sendOutcome(io, exe, conversationId, text)) !== "failed";
}

/**
 * How a send went: `sent` (agy took it for this conversation), `failed` (no turn started) or
 * `unknown` (killed at the time limit, so agy may have taken it).
 */
export async function sendOutcome(
  io: AgentApiIo,
  exe: string,
  conversationId: string,
  text: string,
): Promise<SendResult> {
  return (await sendDetailed(io, exe, conversationId, text)).result;
}

/** `sendOutcome`, with how a failed send failed (see `probeConversation`). */
async function sendDetailed(
  io: AgentApiIo,
  exe: string,
  conversationId: string,
  text: string,
): Promise<{ result: SendResult; failure?: RouteFailure }> {
  if (io.platform === "win32" && !/\.exe$/i.test(exe)) return { result: "failed" };
  try {
    const r = await (io.run ?? runSend)(
      exe,
      ["agentapi", "send-message", conversationId, text],
      SEND_TIMEOUT_MS,
      ...(io.env ? [io.env] : []),
    );
    if (r.result === "failed") {
      return { result: "failed", failure: classifyRouteFailure(r.stdout, r.stderr) };
    }
    if (r.result !== "sent") return { result: r.result };
    if (replyNamesRecipient(r.stdout, conversationId)) return { result: "sent" };
    return { result: "failed", failure: classifyRouteFailure(r.stdout) };
  } catch {
    return { result: "failed", failure: "other" };
  }
}

/**
 * Tells the daemon that agy may or may not have these messages: a send that was cut off. They are
 * then never sent again by themselves, and stay readable with the inbox tool. Best effort: an older
 * daemon has no `message.report`.
 */
async function reportUnknown(client: ConvenoClient, sessionId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 100) {
    await client["message.report"]({
      sessionId,
      ids: ids.slice(i, i + 100),
      state: "unknown",
      detail: "Antigravity did not answer in time.",
    } as never).catch(() => undefined);
  }
}

/**
 * Why a relay ended. `stopped`: asked to, or agy exited. `no_address`: agy's log names no port
 * for the window's language server, or it did not answer there with the token it was given.
 * `route_stale: <why>`: the route stopped answering (refused, token rejected) after one re-resolve
 * and retry, or sends kept failing; the next turn end hands the window over again.
 */
type RelayEnd =
  "stopped" | "superseded" | "no_session" | "gone" | "no_address" | `route_stale: ${string}`;

/** Failed sends in a row (with no stale answer) after which a relay ends instead of retrying. */
const MAX_SEND_FAILURES = 5;
/** How often an idle relay checks its route. */
const PROBE_MS = 60_000;

const END: Partial<Record<WakeStop | "no_session" | "one_shot", string>> = {
  no_session:
    "no Conveno session belongs to this conversation (is the conveno MCP server on?). Do not start it again.",
  one_shot: "this agy run is one-shot (agy -p), so nothing can wake it. Do not start it again.",
};

/** agy's one-shot flags: `-p` and its aliases `--print` and `--prompt` (agy docs cli/headless). */
const ONE_SHOT = /^(?:-p|--print|--prompt)(?:=|$)/;

const wordsOf = (command: string): string[] =>
  Array.from(command.matchAll(/"([^"]*)"|(\S+)/g)).map((m) => m[1] ?? m[2] ?? "");
const isAgy = (words: string[]): boolean => {
  const exe = (words[0] ?? "").split(/[\\/]/).pop()?.toLowerCase();
  return exe === "agy" || exe === "agy.exe";
};

/** The nearest agy above this process, and whether it is a one-shot `agy -p` run. */
export function agyAbove(a: Ancestry | undefined): { pid?: number; oneShot: boolean } {
  for (const e of a?.entries ?? []) {
    const words = wordsOf(e.command ?? "");
    if (!isAgy(words)) continue;
    return { pid: e.pid, oneShot: words.slice(1).some((w) => ONE_SHOT.test(w)) };
  }
  return { oneShot: false };
}

/** The agy variables a relay hands over: every `ANTIGRAVITY_*` one. */
export function agyEnvOf(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^ANTIGRAVITY_[A-Z0-9_]{1,64}$/.test(k) && typeof v === "string" && v.length <= 8192) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * The environment `agentapi` runs with: this process's, without any agy variables it inherited
 * (a daemon started from another agy window has that window's), plus the relay's window's.
 */
function agentApiEnv(w: RelayWindow): NodeJS.ProcessEnv {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("ANTIGRAVITY_")),
  );
  return { ...base, ...w.env };
}

/**
 * The language server address of a window that was handed over with only its token (a window
 * `conveno spawn-run` started with `ANTIGRAVITY_SERVER_CSRF_TOKEN`): the plain HTTP port agy's
 * log names for that agy process, when `agentapi get-conversation-metadata` knows the
 * conversation there with that token. Undefined otherwise.
 */
async function findLsAddress(
  io: AgentApiIo,
  exe: string,
  conversationId: string,
  agyPid: number,
  appDataDir: string,
): Promise<{ address: string; file: string } | undefined> {
  const found = await lsHttpRoute(appDataDir, agyPid);
  if (found === undefined) return undefined;
  const address = `127.0.0.1:${found.port}`;
  const env = { ...io.env, ANTIGRAVITY_LS_ADDRESS: address };
  return (await conversationKnown({ ...io, env }, exe, conversationId)) === true
    ? { address, file: found.file }
    : undefined;
}

/** Where a relay reaches agy's language server. `token` is a secret. */
interface AgyRoute {
  address: string;
  token?: string;
  logFile?: string;
}

/**
 * Does an agy window still show this conversation? agy locks `presence/<id>.lock` in its data
 * folder while a window has the conversation open, and unlocks it at once on /clear or /resume,
 * before any hook runs (agy 1.5.29). Undefined when it cannot tell.
 */
async function conversationShown(
  appDataDir: string,
  conversationId: string,
  platform: NodeJS.Platform,
): Promise<boolean | undefined> {
  // Checked on Windows only, where the lock blocks reads (seen live). Elsewhere it is not known
  // whether agy holds the file open or how it locks it.
  if (platform !== "win32" || !UUID.test(conversationId)) return undefined;
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(join(appDataDir, "presence", `${conversationId}.lock`), "r");
  } catch {
    return undefined;
  }
  try {
    await file.read(Buffer.alloc(1), 0, 1, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EBUSY" ? true : undefined;
  } finally {
    await file.close().catch(() => undefined);
  }
}

/**
 * One agy window's relay, until it is stopped, agy exits, or it cannot serve the window. Runs in
 * the daemon (`agyRelayHost`) or, as a fallback, in a process of its own. Prints nothing.
 */
export async function serveRelay(w: RelayWindow, deps: ServeDeps): Promise<RelayEnd> {
  const exe = w.exe;
  let conversationId = w.conversationId;
  const agyPid =
    w.agyPid !== undefined && Number.isInteger(w.agyPid) && w.agyPid > 0 ? w.agyPid : undefined;
  const follows =
    w.serve !== true && agyPid !== undefined && w.env.ANTIGRAVITY_CONVERSATION_ID === undefined;
  const io: AgentApiIo = {
    platform: deps.platform,
    env: agentApiEnv(w),
    ...(deps.run ? { run: deps.run } : {}),
  };

  // The route: a serve host's own record (`cli-server.json`) first, else what was handed over, else
  // the port agy's log names for the process. Re-resolved when a call fails the way a stale route
  // fails, and for a serve host before each send.
  const startTime =
    agyPid === undefined ? undefined : await (deps.startTime ?? processStartTime)(agyPid);
  const fingerprint = (instance: string) => ({
    pid: agyPid ?? 0,
    ...(startTime !== undefined ? { startTime } : {}),
    instance,
  });
  const fromServerFile = async (): Promise<Resolved<AgyRoute> | undefined> => {
    if (w.serve !== true || agyPid === undefined) return undefined;
    const f = await (deps.serverFile ?? readServerFile)();
    // Only this very process's record: another agy server may have written the file since. Its
    // `mode` ("remote-control" for serve) is not checked: the pid is the proof.
    if (f === undefined || f.pid !== agyPid || !deps.isAlive(agyPid)) return undefined;
    return {
      value: {
        address: `127.0.0.1:${f.port}`,
        token: f.csrfToken,
        ...(f.logFile !== undefined ? { logFile: f.logFile } : {}),
      },
      fingerprint: fingerprint(`server ${f.startedAt ?? "-"} ${f.port}`),
    };
  };
  const fromLog = async (): Promise<Resolved<AgyRoute> | undefined> => {
    if (w.serve === true || agyPid === undefined || w.appDataDir === undefined) return undefined;
    const found = await lsHttpRoute(w.appDataDir, agyPid);
    if (found === undefined) return undefined;
    return {
      value: { address: `127.0.0.1:${found.port}`, logFile: found.file },
      fingerprint: fingerprint(`log ${found.file} ${found.port}`),
    };
  };
  const route = routeTracker<AgyRoute>(async () => (await fromServerFile()) ?? (await fromLog()));
  const portOf = (): string => (io.env?.ANTIGRAVITY_LS_ADDRESS ?? "").split(":").pop() ?? "";
  const apply = (): void => {
    const r = route.current?.value;
    if (r === undefined) return;
    io.env = {
      ...io.env,
      ANTIGRAVITY_LS_ADDRESS: r.address,
      ...(r.token !== undefined ? { ANTIGRAVITY_CSRF_TOKEN: r.token } : {}),
    };
  };
  // Set by any re-resolve that found another address or token, cleared by an answer from the route.
  let changedSinceLastOk = false;
  /**
   * Ask the route's source again; take a changed route, and log where it moved (no token). Changed
   * means another address or token, not another fingerprint: a handed route that the log names at
   * the same port is the same route.
   */
  const reresolve = async (): Promise<boolean> => {
    const before = io.env?.ANTIGRAVITY_LS_ADDRESS;
    const tokenBefore = io.env?.ANTIGRAVITY_CSRF_TOKEN;
    if (!(await route.refresh())) return false;
    const portBefore = portOf();
    apply();
    if (
      io.env?.ANTIGRAVITY_LS_ADDRESS === before &&
      io.env?.ANTIGRAVITY_CSRF_TOKEN === tokenBefore
    ) {
      return false;
    }
    const after = portOf();
    deps.log?.(
      portBefore !== after ? `route changed: port ${portBefore} -> ${after}` : "route changed",
    );
    changedSinceLastOk = true;
    return true;
  };
  // While agy restarts, its record or log can lag and the same route refuses for a moment: that is
  // stale only once it changed and still fails, or the refusals go on for the window.
  const refusalMs = deps.refusalMs ?? 30_000;
  let refusals = 0;
  let firstRefusal = 0;
  const refusedAgain = (): boolean => {
    const t = (deps.now ?? Date.now)();
    if (refusals === 0) firstRefusal = t;
    refusals++;
    return refusals >= 2 && t - firstRefusal >= refusalMs;
  };
  /** Read a probe's answer: a refusal is `retry` until the route changed or the window passed. */
  const judge = (r: "ok" | RouteFailure): "ok" | "retry" | RouteFailure => {
    if (r === "ok") {
      refusals = 0;
      changedSinceLastOk = false;
    } else if (r === "refused" || r === "unauthorized") {
      const long = refusedAgain();
      return long || changedSinceLastOk ? r : "retry";
    }
    return r;
  };
  if (w.serve === true && (await route.refresh())) apply();
  else if (w.env.ANTIGRAVITY_LS_ADDRESS) {
    route.set({
      value: { address: w.env.ANTIGRAVITY_LS_ADDRESS },
      fingerprint: fingerprint("handed"),
    });
  } else {
    const found =
      agyPid === undefined || w.appDataDir === undefined
        ? undefined
        : await findLsAddress(io, exe, conversationId, agyPid, w.appDataDir);
    if (found === undefined) return "no_address";
    io.env = { ...io.env, ANTIGRAVITY_LS_ADDRESS: found.address };
    route.set({
      value: { address: found.address, logFile: found.file },
      fingerprint: fingerprint(`log ${found.file} ${portOf()}`),
    });
  }
  if (!io.env?.ANTIGRAVITY_LS_ADDRESS) return "no_address";

  const staleText = (f: RouteFailure): string =>
    f === "refused"
      ? `port ${portOf()} refused`
      : f === "unauthorized"
        ? `port ${portOf()} rejected the token`
        : "conversation not found";
  /**
   * Probe the conversation; on a stale answer re-resolve the route and probe once more. The answer
   * is read with `judge` by the caller that accepts it.
   */
  const probe = async (id: string): Promise<"ok" | RouteFailure> => {
    const r = await probeConversation(io, exe, id);
    if (r === "ok" || r === "other") return r;
    await reresolve();
    return probeConversation(io, exe, id);
  };
  const first = judge(await probe(conversationId));
  if (first === "not_found") {
    deps.onStale?.(staleText(first));
    return "gone";
  }
  if (first === "refused" || first === "unauthorized") {
    const why = staleText(first);
    deps.onStale?.(why);
    return `route_stale: ${why}`;
  }

  const controller = new AbortController();
  const signal = controller.signal;
  const stop = () => controller.abort();
  deps.signal.addEventListener("abort", stop, { once: true });
  if (deps.signal.aborted) stop();
  const agyTimer =
    agyPid !== undefined
      ? setInterval(() => {
          if (!deps.isAlive(agyPid)) stop();
        }, deps.agyPollMs ?? 1_000)
      : undefined;
  agyTimer?.unref();

  const runWaker = deps.runWaker ?? sharedWaker;
  const appDataDir = w.appDataDir;
  const shown =
    deps.shown ??
    ((id: string) =>
      appDataDir === undefined
        ? Promise.resolve(undefined)
        : conversationShown(appDataDir, id, deps.platform));
  const pollMs = deps.pollMs ?? 3_000;
  const findMs = deps.findMs ?? 600_000;
  const retryBase = deps.retryMs ?? 2_000;
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });

  let client: ConvenoClient | undefined;
  let gone = false;
  let staleReason: string | undefined;
  let failures = 0;
  let sending = false;
  let sends = 0;
  let probing = false;
  let retry = retryBase;
  let looking = Date.now();
  /** The route is stale for good: say why, and end the relay so the next turn end re-arms it. */
  const endStale = (why: string): void => {
    if (staleReason !== undefined || gone) return;
    staleReason = why;
    route.markStale(why);
    deps.onStale?.(why);
    controller.abort();
  };
  const endGone = (): void => {
    if (staleReason !== undefined || gone) return;
    gone = true;
    deps.onStale?.(staleText("not_found"));
    controller.abort();
  };
  /** A failed send that was not a stale answer: counted, and a cap ends the relay. */
  const failedSend = (): false => {
    failures++;
    if (failures >= MAX_SEND_FAILURES) endStale(`${failures} sends in a row failed`);
    return false;
  };
  /** Re-resolve and probe while idle: a dead route is found before a message waits on it. */
  const check = async (): Promise<void> => {
    if (sending || probing || signal.aborted) return;
    probing = true;
    try {
      // A reused pid is another program: this window is gone.
      if (agyPid !== undefined && startTime !== undefined) {
        const now = await (deps.startTime ?? processStartTime)(agyPid);
        if (now !== undefined && now !== startTime) return stop();
      }
      if (w.serve === true) await reresolve();
      const sendsBefore = sends;
      const answer = await probe(conversationId);
      // A send ran during the probe: its answer is older than the send's own.
      if (sending || sends !== sendsBefore) return;
      const r = judge(answer);
      if (r === "not_found") endGone();
      else if (r === "refused" || r === "unauthorized") endStale(staleText(r));
      else if (r === "ok") route.markLive();
    } finally {
      probing = false;
    }
  };
  const probeTimer = setInterval(() => void check(), deps.probeMs ?? PROBE_MS);
  probeTimer.unref();
  let lastRefresh = 0;
  deps.onRefresh?.(() => {
    // A hook or an MCP registration of the host: look at the route now, at most once a second.
    if (Date.now() - lastRefresh < 1_000 || signal.aborted) return;
    lastRefresh = Date.now();
    void reresolve().catch(() => undefined);
  });
  try {
    while (!signal.aborted) {
      let session: Session | undefined;
      let c: ConvenoClient;
      try {
        c = client ??= await deps.connect();
        const { sessions } = await c["session.list"]({ cli: "antigravity" });
        session = sessions.find((s) => s.nativeId === conversationId && s.status !== "offline");
        // One relay per agy window: after /clear or /resume the window's session holds another
        // conversation, and the same window's token still serves it. Follow it there, unless the
        // relay came from the agent's shell: its variables name the old conversation, and agy
        // then runs the turn there. That window is asked for the relay again.
        if (!session && follows) {
          const moved = sessions.find(
            (s) =>
              s.status !== "offline" &&
              (s.hostPid === agyPid || (s.hostPids ?? []).includes(agyPid)) &&
              typeof s.nativeId === "string" &&
              UUID.test(s.nativeId),
          );
          if (moved?.nativeId && (await conversationKnown(io, exe, moved.nativeId)) !== false) {
            conversationId = moved.nativeId;
            session = moved;
          }
        }
        retry = retryBase;
      } catch {
        // The daemon is down or restarting: wait, quietly, and connect again.
        await client?.close().catch(() => undefined);
        client = undefined;
        await sleep(retry);
        retry = Math.min(retry * 2, 60_000);
        continue;
      }
      if (!session) {
        if (Date.now() - looking > findMs) return "no_session";
        await sleep(pollMs);
        continue;
      }
      const hostPid = session.hostPid;
      const sessionId = session.id;
      const target = conversationId;
      // Besides waking: a permission prompt in the window is a need, and a cancelled turn (agy runs
      // no hook for one) ends. Both come from agy's log, for this conversation only.
      const watchCtl = new AbortController();
      const stopWatch = () => watchCtl.abort();
      signal.addEventListener("abort", stopWatch, { once: true });
      const watching = w.appDataDir
        ? (deps.watch ?? watchConversation)({
            client: c,
            sessionId,
            conversationId: target,
            appDataDir: w.appDataDir,
            // A restarted language server writes a new log: follow the one the route names.
            logFile: () => route.current?.value.logFile,
            ...(agyPid !== undefined ? { pid: agyPid } : {}),
            signal: watchCtl.signal,
          }).catch(() => undefined)
        : Promise.resolve();
      const reason = await runWaker({
        client: c,
        sessionId,
        signal,
        // A conversation switch moves the session; the relay of the old one is then superseded.
        nativeId: target,
        ...(hostPid ? { isHostAlive: () => deps.isAlive(hostPid) } : {}),
        // The base wait of the shared waker's retries.
        retryMs: retryBase,
        inject: async (text, messages) => {
          sending = true;
          sends++;
          try {
            // A serve host rewrites its record when it restarts its server: read it before each send.
            if (w.serve === true) await reresolve();
            const known = judge(await probe(target));
            // A conversation agy no longer knows takes nothing: keep the messages and stop.
            if (known === "not_found") {
              endGone();
              return false;
            }
            if (known === "refused" || known === "unauthorized") {
              endStale(staleText(known));
              return false;
            }
            if (known === "retry") return failedSend();
            if ((await shown(target)) === false) return false;
            const body = relayText(text, messages.length);
            let r = await sendDetailed(io, exe, target, body);
            // Refused, rejected or unknown: nothing was taken. Re-resolve and try once more.
            if (r.result === "failed" && r.failure !== undefined && isStaleFailure(r.failure)) {
              await reresolve();
              r = await sendDetailed(io, exe, target, body);
            }
            if (r.result === "unknown") {
              await reportUnknown(
                c,
                sessionId,
                messages.map((m) => m.id),
              );
            }
            if (r.result !== "failed") {
              failures = 0;
              refusals = 0;
              changedSinceLastOk = false;
              route.markLive();
              return true;
            }
            if (r.failure !== undefined && isStaleFailure(r.failure)) {
              const f = r.failure;
              const long = refusedAgain();
              if (f === "not_found" || changedSinceLastOk || long) {
                endStale(staleText(f));
                return false;
              }
            }
            return failedSend();
          } finally {
            sending = false;
          }
        },
      });
      watchCtl.abort();
      signal.removeEventListener("abort", stopWatch);
      await watching;
      if (gone) return "gone";
      if (staleReason !== undefined) return `route_stale: ${staleReason}`;
      if (reason === "aborted" || reason === "host_exited") return "stopped";
      if (reason === "superseded") {
        // The window moved to another conversation: look for it again (above). Another relay took
        // over this conversation (another window, or a newer relay of this one): stop.
        const { sessions } = await c["session.list"]({ cli: "antigravity" }).catch(() => ({
          sessions: [] as Session[],
        }));
        const now = sessions.find((s) => s.id === sessionId);
        if (!now || now.nativeId === target || !follows) return "superseded";
      }
      // offline, timeout, moved: look for the session again (agy may register it anew).
      looking = Date.now();
    }
    if (staleReason !== undefined) return `route_stale: ${staleReason}`;
    return "stopped";
  } finally {
    clearInterval(probeTimer);
    if (agyTimer) clearInterval(agyTimer);
    deps.signal.removeEventListener("abort", stop);
    await client?.close().catch(() => undefined);
  }
}

/**
 * The daemon's host of agy relays (`wake.host`). What the window handed over stays in this
 * relay's memory; the log gets only why it ended.
 */
export const agyRelayHost: DaemonWakeHost = {
  exeNames: ["agy", "agy.exe"],
  start(req, io) {
    const token = req.env.ANTIGRAVITY_CSRF_TOKEN ?? req.token;
    // A serve host's chat may come with no token: its route is agy's own record.
    if (token === undefined && req.serve !== true) return undefined;
    const ctl = new AbortController();
    let refresh: (() => void) | undefined;
    const done = serveRelay(
      {
        conversationId: req.nativeId,
        exe: req.exe,
        env: { ...req.env, ...(token !== undefined ? { ANTIGRAVITY_CSRF_TOKEN: token } : {}) },
        ...(req.env.ANTIGRAVITY_APP_DATA_DIR
          ? { appDataDir: req.env.ANTIGRAVITY_APP_DATA_DIR }
          : {}),
        ...(req.hostPid ? { agyPid: req.hostPid } : {}),
        ...(req.serve ? { serve: true } : {}),
      },
      {
        platform: process.platform,
        connect: () =>
          connect({
            kind: "cli",
            dataDir: io.dataDir,
            socketPath: io.socketPath,
            autoStart: false,
          }),
        isAlive: defaultIsAlive,
        signal: ctl.signal,
        log: io.log,
        ...(io.stale ? { onStale: io.stale } : {}),
        onRefresh: (f) => {
          refresh = f;
        },
      },
    ).then((end) => io.log(`ended (${end})`));
    return { stop: () => ctl.abort(), done, refresh: () => refresh?.() };
  },
  async resolveServe(hostPid) {
    const f = await readServerFile();
    if (f === undefined || f.pid !== hostPid || !defaultIsAlive(hostPid)) return undefined;
    const exe = f.exePath ?? findOnPath("agy", process.env, process.platform);
    if (exe === undefined) return undefined;
    return {
      exe,
      env: {
        ANTIGRAVITY_APP_DATA_DIR: join(homedir(), ".gemini", "antigravity-cli"),
        ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${f.port}`,
        ANTIGRAVITY_CSRF_TOKEN: f.csrfToken,
      },
      instance: `server ${f.startedAt ?? "-"} ${f.port}`,
    };
  },
};

/** Hand the window to the daemon. False when it cannot take it: none runs, or it is older. */
const handOver: HandOver = async (ctx, w) => {
  let c: ConvenoClient | undefined;
  try {
    c = await ctx.connect(connectOpts(ctx, false));
    const r = await c["wake.host"]({
      cli: "antigravity",
      nativeId: w.conversationId,
      exe: w.exe,
      env: { ...w.env },
      ...(w.agyPid ? { hostPid: w.agyPid } : {}),
    });
    return r.hosted ? (r.already ? "already" : true) : false;
  } catch {
    return false;
  } finally {
    await c?.close().catch(() => undefined);
  }
};

/** Marks the relay process the command starts when the daemon cannot take the window. */
const CHILD = "CONVENO_AGY_RELAY_CHILD";
const CHILD_AGY_PID = "CONVENO_AGY_PID";

/**
 * Start this command again as a process of its own that serves the window (`CONVENO_AGY_RELAY_CHILD`).
 * It keeps this environment, which holds the token, and never puts it on a command line or on
 * disk. POSIX: detached, in its own session, with no stdio. Windows: agy kills every process of a
 * command's job object when the command ends and allows no breakaway, so WMI starts it (a process
 * WMI creates is in no job); the environment goes to PowerShell over stdin.
 */
const detach: Detach = async (ctx, agyPid) => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env[CHILD] = "1";
  if (agyPid) env[CHILD_AGY_PID] = String(agyPid);
  const argv = [...process.execArgv, ...process.argv.slice(1)];
  if (ctx.platform === "win32") {
    const vars = Object.entries(env)
      .filter(([k]) => k !== "" && !k.startsWith("="))
      .map(([k, v]) => `${k}=${v}`);
    const q = (w: string) => (/[\s"]/.test(w) ? `"${w.replace(/"/g, '\\"')}"` : w);
    const cmd = [process.execPath, ...argv].map(q).join(" ");
    const payload = Buffer.from(JSON.stringify({ vars, cmd, cwd: process.cwd() })).toString(
      "base64",
    );
    const ps = [
      "$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json",
      "$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ EnvironmentVariables = [string[]]$p.vars; ShowWindow = [uint16]0 }",
      "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $p.cmd; CurrentDirectory = $p.cwd; ProcessStartupInformation = $si }",
      "exit $r.ReturnValue",
    ].join("\n");
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      input: payload,
      windowsHide: true,
      timeout: 30_000,
      stdio: ["pipe", "ignore", "ignore"],
    });
    return;
  }
  const child = spawn(process.execPath, argv, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env,
  });
  child.on("error", () => undefined);
  child.unref();
};

/** What the command prints in the agent's shell, once the relay runs. */
const RELAY_ON = "Relay on. End your turn now.";
const RELAY_ALREADY = "Relay is already on. End your turn now.";

export async function runAgyRelay(
  ctx: Ctx,
  argv: string[],
  deps: AgyRelayDeps = {},
): Promise<number> {
  const end = (why: string, code = 0): number => {
    ctx.out(`[conveno] ${RELAY_SUBCOMMAND} ended: ${why}\n`);
    return code;
  };
  // An ACP helper's turns are driven by its host; a relay there only costs a permission request.
  if (ctx.env.CONVENO_ACP_WORKER === "1") return 0;
  if (argv.length > 0) return end("it takes no arguments.", 2);
  const conversationId = ctx.env.ANTIGRAVITY_CONVERSATION_ID;
  const exe = ctx.env.ANTIGRAVITY_AGENTAPI_EXE;
  if (!conversationId || !UUID.test(conversationId) || !exe) {
    return end("it only runs inside an Antigravity agent's command. Nothing to do.");
  }
  if (ctx.platform === "win32" && !/\.exe$/i.test(exe)) {
    return end("ANTIGRAVITY_AGENTAPI_EXE is not an .exe. Do not start it again.");
  }
  const appDataDir = ctx.env.ANTIGRAVITY_APP_DATA_DIR;
  const window = (agyPid: number | undefined): RelayWindow => ({
    conversationId,
    exe,
    env: agyEnvOf(ctx.env),
    ...(appDataDir ? { appDataDir } : {}),
    ...(agyPid ? { agyPid } : {}),
  });

  // The relay process the command started when the daemon could not take the window: serve it.
  if (ctx.env[CHILD] === "1") {
    const pid = Number(ctx.env[CHILD_AGY_PID]);
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    deps.signal?.addEventListener("abort", stop, { once: true });
    if (deps.signal?.aborted) stop();
    const signals = deps.signal ? [] : (["SIGINT", "SIGTERM"] as const);
    for (const s of signals) process.once(s, stop);
    try {
      const why = await serveRelay(window(Number.isInteger(pid) && pid > 0 ? pid : undefined), {
        ...deps,
        platform: ctx.platform,
        connect: () => ctx.connect(connectOpts(ctx, false)),
        isAlive: ctx.isAlive,
        signal: ctl.signal,
      });
      // Nobody reads this process's output; the line is for a person running it by hand.
      if (why === "no_session") return end(END.no_session as string);
      return 0;
    } finally {
      deps.signal?.removeEventListener("abort", stop);
      for (const s of signals) process.off(s, stop);
    }
  }

  const agy = agyAbove(await ctx.ancestry(2_000).catch(() => undefined));
  if (agy.oneShot) return end(END.one_shot as string);
  // Hand the window to the daemon, else start the relay outside agy's command. Either way this
  // command ends now and prints one short line: the model reads no output as a failure and runs it
  // again, or waits to say something. Running it twice is harmless.
  const handed = await (deps.handOver ?? handOver)(ctx, window(agy.pid));
  if (!handed) await (deps.detach ?? detach)(ctx, agy.pid).catch(() => undefined);
  // The next model call has nothing to say: the PreInvocation hook ends the turn there, with no
  // reply and no model call (adapter README, "Quiet relay").
  await askedMarker(RELAY_HANDED_MARKER, ctx.dataDir).markAsked(conversationId);
  ctx.out(`${handed === "already" ? RELAY_ALREADY : RELAY_ON}\n`);
  return 0;
}
