import { appendFile, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  AGENT_HOST_MIN_VERSION,
  AgentHostError,
  agentHostSupported,
  type HostTurnEnd,
  hasModel,
  hostAnswer,
  type Lease,
  lastAnswer,
  readLease,
  sendMessage,
  sessionState,
  sessionStatus,
  turnError,
} from "@conveno/adapter-grok";
import { type ConvenoClient, parseCliVersion, runWaker as sharedWaker } from "@conveno/core";
import { FINAL_TEXT_MAX_CHARS, type Session } from "@conveno/protocol";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * `conveno grok-wake <conversation id>` (hidden): the idle wake for Grok Build 2. The SessionStart
 * hook starts it in the background, one per conversation, and it ends with the window. Each Grok 2
 * window runs its own agent host on a Unix socket, a named pipe on Windows
 * (`$GROK_HOME/agent-host/session-leases/<id>.lock` names it), and the host's `SendMessage` starts
 * a turn in that window's session, also before the person typed anything (checked live on 2.0.15,
 * Linux and Windows). So messages for the window's Conveno session start a turn directly: the agent
 * starts no watcher and the person sees no command.
 *
 * It is the shared waker with a different `inject`, like `conveno agy-relay`. It never prints:
 * nothing reads its output. Whatever stops it (an older Grok, a missing or refusing socket) leaves
 * the window's Conveno session without a listener, which is exactly when the Stop
 * hook asks the agent for the watcher instead.
 *
 * A turn started this way fires no `UserPromptSubmit`, `Stop`, `StopFailure` or `StopCancelled`
 * hook, so the session would stay busy and a message it was sent would never be answered: after each
 * send this follows the host's status (`ListSessions`) and, once the host says the session is idle,
 * ends the turn in the daemon with how it ended (finished, cancelled, failed) and its answer, read
 * from the session's transcript on disk. The daemon uses it for the finished note.
 */

/** The shared waker of `@conveno/core`. */
type RunWaker = typeof sharedWaker;

export interface GrokWakeDeps {
  runWaker?: RunWaker;
  /** Stops the listener. Without it, SIGINT and SIGTERM do. */
  signal?: AbortSignal;
  /** How often to look for the Conveno session while it is not there yet. Default 2 s. */
  pollMs?: number;
  /** How long to look for it before giving up. Default 10 minutes. */
  findMs?: number;
  /** First wait after a failed connection; doubles up to 60 s. Default 2 s. */
  retryMs?: number;
  /** How often to ask the host whether the turn is over. Default 1 s. */
  statusMs?: number;
  /** How long an idle host after a send counts as "the turn never started". Default 5 s. */
  startGraceMs?: number;
  /** How long to wait between looks for the answer. Default 300 ms. */
  answerWaitMs?: number;
  /** Replaces the agent host calls, for tests. */
  host?: Partial<HostApi>;
}

/** The calls to Grok's agent host, replaceable in tests. */
export interface HostApi {
  readLease: typeof readLease;
  sendMessage: typeof sendMessage;
  sessionStatus: typeof sessionStatus;
  hasModel: typeof hasModel;
  /** How the host says the last turn ended. */
  turnEnd(socket: string, sessionId: string): Promise<HostTurnEnd | undefined>;
  /**
   * The answer to `prompt` (the text Conveno sent): from the host's own record of the turn, which
   * a window that never showed the turn lacks in its transcript, else from Grok's transcript.
   */
  lastAnswer(
    socket: string,
    grokHome: string,
    sessionId: string,
    prompt?: string,
  ): Promise<string | undefined>;
  /** Grok's reason the turn `turnId` failed. */
  turnError(socket: string, sessionId: string, turnId?: string): Promise<string | undefined>;
}

const REAL_HOST: HostApi = {
  readLease,
  sendMessage,
  sessionStatus,
  hasModel,
  turnEnd: async (socket, id) => (await sessionState(socket, id)).lastTurn,
  lastAnswer: async (socket, grokHome, id, prompt) =>
    (await hostAnswer(socket, id, prompt).catch(() => undefined)) ??
    (await lastAnswer(grokHome, id, prompt)),
  turnError,
};

/** How many times, and how far apart, the answer is looked for when the turn ended without text. */
const ANSWER_TRIES = 4;
const ANSWER_WAIT_MS = 300;

/** A Grok conversation id: a UUID in practice. It names a file and goes into a JSON field. */
const CONVERSATION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Failed sends in a row after which the listener gives up and leaves the wake to the watcher. */
const MAX_SEND_FAILURES = 3;

/** Longest text sent in one message; a longer batch is announced in a line and read in the inbox. */
export const MAX_TEXT_CHARS = 60_000;

export function wakeText(text: string, count: number): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `[conveno] ${count} message${count === 1 ? "" : "s"} arrived through Conveno, too long to show here. Conveno started this turn; the user did not type it. Read them with the inbox tool (unread_only false).`;
}

/** The folder of "one listener per conversation" markers, in the data dir. */
const LOCK_FOLDER = "grok-wake";
const LOG_FILE = join("logs", "grok-wake.log");

/** Why the listener ended, for the log. No message text, ever. */
type Ended =
  | "worker"
  | "not-interactive"
  | "no-lease"
  | "old-grok"
  | "host-refused"
  | "already-running"
  | "no-session"
  | "send-failed"
  | "window-closed"
  | "stopped"
  | "superseded";

export async function runGrokWake(
  ctx: Ctx,
  argv: string[],
  deps: GrokWakeDeps = {},
): Promise<number> {
  const conversation = argv[0];
  if (argv.length !== 1 || conversation === undefined || !CONVERSATION.test(conversation)) return 2;
  const log = async (why: Ended | string): Promise<void> => {
    try {
      const file = join(ctx.dataDir, LOG_FILE);
      await mkdir(join(file, ".."), { recursive: true });
      await appendFile(
        file,
        `${ctx.now().toISOString()} conversation=${conversation} pid=${process.pid} ${why}\n`,
      );
    } catch {
      // A log that cannot be written changes nothing.
    }
  };
  const end = async (why: Ended | string, code = 0): Promise<number> => {
    await log(`ended: ${why}`);
    return code;
  };
  // A helper's turns are driven by its host, and the session that started it hears when it finishes.
  if (ctx.env.CONVENO_ACP_WORKER) return end("worker");
  // `grok -p` and other headless runs have nobody to wake.
  const kind = ctx.env.GROK_AGENT_HOST_RUN_KIND;
  if (kind !== undefined && kind !== "interactive") return end("not-interactive");
  await dropDeadLocks(ctx);

  const host: HostApi = { ...REAL_HOST, ...deps.host };
  const grokHome = ctx.env.GROK_HOME || join(ctx.home, ".grok");
  // The lease is written when the session is created, before SessionStart; a short wait covers a slow disk.
  let lease = await host.readLease(grokHome, conversation);
  for (let i = 0; !lease && i < 4; i++) {
    await new Promise((r) => setTimeout(r, 500));
    lease = await host.readLease(grokHome, conversation);
  }
  if (!lease) return end("no-lease");

  // Version gate: the agent host is Grok's internal API. A version that cannot be read is let
  // through: the status probe below answers for it.
  const version = await grokVersion(ctx);
  if (version !== undefined && !agentHostSupported(version)) {
    return end(`old-grok ${version} (needs ${AGENT_HOST_MIN_VERSION} or later)`);
  }
  try {
    if ((await host.sessionStatus(lease.socket, conversation)) === "missing") {
      return end("host-refused");
    }
  } catch {
    return end("host-refused");
  }

  const lock = await takeLock(ctx, conversation);
  if (!lock) return end("already-running");

  const controller = new AbortController();
  const signal = controller.signal;
  const stop = () => controller.abort();
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) stop();
  const signals = deps.signal ? [] : (["SIGINT", "SIGTERM"] as const);
  for (const s of signals) process.once(s, stop);

  await log(`started socket=${lease.socket}`);
  let result: Ended = "stopped";
  try {
    result = await listen({ ctx, conversation, lease, host, deps, signal, abort: stop, log });
  } finally {
    deps.signal?.removeEventListener("abort", stop);
    for (const s of signals) process.off(s, stop);
    await lock.release();
  }
  return end(result);
}

/** `grok --version`'s version, or undefined when it cannot be run or read (time-limited). */
async function grokVersion(ctx: Ctx): Promise<string | undefined> {
  try {
    const r = await Promise.race([
      ctx.exec("grok", ["--version"]),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("slow")), 5_000)),
    ]);
    return r.code === 0 ? parseCliVersion(r.stdout) : undefined;
  } catch {
    return undefined;
  }
}

/** Markers left by listeners that were killed, of any conversation. */
async function dropDeadLocks(ctx: Ctx): Promise<void> {
  const dir = join(ctx.dataDir, LOCK_FOLDER);
  for (const name of await readdir(dir).catch(() => [])) {
    const file = join(dir, name);
    const pid = Number((await readFile(file, "utf8").catch(() => "")).trim());
    if (Number.isInteger(pid) && pid > 0 && !ctx.isAlive(pid)) {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }
}

/**
 * One listener per conversation: a marker file with this process's pid, made exclusively. A marker
 * whose process is gone is taken over. Null when another listener of the conversation runs.
 */
async function takeLock(
  ctx: Ctx,
  conversation: string,
): Promise<{ release(): Promise<void> } | null> {
  const dir = join(ctx.dataDir, LOCK_FOLDER);
  const file = join(dir, conversation);
  try {
    await mkdir(dir, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const h = await open(file, "wx");
        await h.writeFile(String(process.pid));
        await h.close();
        return {
          release: async () => {
            // Only our own marker: a listener that replaced a dead one must keep its own.
            if ((await readFile(file, "utf8").catch(() => "")) === String(process.pid)) {
              await rm(file, { force: true }).catch(() => undefined);
            }
          },
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") return null;
        const pid = Number((await readFile(file, "utf8").catch(() => "")).trim());
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && ctx.isAlive(pid)) {
          return null;
        }
        await rm(file, { force: true }).catch(() => undefined);
      }
    }
  } catch {
    // The data dir cannot be written: no marker, so no listener either (the watcher serves it).
  }
  return null;
}

interface ListenArgs {
  ctx: Ctx;
  conversation: string;
  lease: Lease;
  host: HostApi;
  deps: GrokWakeDeps;
  signal: AbortSignal;
  abort: () => void;
  /** One line in the listener's log. Never message text. */
  log: (line: string) => Promise<void>;
}

/** The loop: find the Conveno session of the conversation, run the waker, find it again if lost. */
async function listen(a: ListenArgs): Promise<Ended> {
  const { ctx, conversation, host, deps, signal, log } = a;
  // The host may restart with a new socket while the window lives: a failed send reads it again.
  let lease = a.lease;
  const runWaker = deps.runWaker ?? sharedWaker;
  const pollMs = deps.pollMs ?? 2_000;
  const findMs = deps.findMs ?? 600_000;
  const retryBase = deps.retryMs ?? 2_000;
  const statusMs = deps.statusMs ?? 1_000;
  const startGraceMs = deps.startGraceMs ?? 5_000;
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
  const windowOpen = (): boolean => ctx.isAlive(lease.windowPid);
  const grokHome = ctx.env.GROK_HOME || join(ctx.home, ".grok");

  let client: ConvenoClient | undefined;
  let retry = retryBase;
  let looking = Date.now();
  let failures = 0;
  let gaveUp = false;
  try {
    while (!signal.aborted) {
      if (!windowOpen()) return "window-closed";
      let session: Session | undefined;
      let c: ConvenoClient;
      try {
        c = client ??= await ctx.connect(connectOpts(ctx, false));
        const { sessions } = await c["session.list"]({ cli: "grok" });
        session = sessions.find((s) => s.nativeId === conversation && s.status !== "offline");
        // A fresh window: its MCP server registers the session after SessionStart ran, so no hook
        // has bound the conversation yet. The window's session is the one under the window's pid.
        if (!session) {
          const mine = sessions.filter(
            (s) =>
              s.status !== "offline" &&
              (s.hostPid === lease.windowPid || s.hostPids?.includes(lease.windowPid) === true),
          );
          const [only] = mine;
          if (mine.length === 1 && only && only.nativeId === undefined) {
            session =
              (
                await c["session.bind"]({
                  cli: "grok",
                  nativeId: conversation,
                  sessionId: only.id,
                  turnStart: true,
                })
              ).session ?? undefined;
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
        if (Date.now() - looking > findMs) return "no-session";
        await sleep(pollMs);
        continue;
      }
      // A window that never ran a turn waits for its first one: messages wait in the inbox.
      if (!(await host.hasModel(lease.socket, conversation).catch(() => false))) {
        await sleep(pollMs);
        continue;
      }
      const sessionId = session.id;
      // One tracker of the running turn at a time; a new send restarts its clock.
      let sentAt = 0;
      let turnId: string | undefined;
      let sentText: string | undefined;
      let tracking: Promise<void> | undefined;
      const follow = (): Promise<void> => {
        sentAt = Date.now();
        tracking ??= (async () => {
          let sawBusy = false;
          let gone = false;
          /** How the turn ended and what it said. Never throws. */
          const reportOf = async (): Promise<{
            outcome?: HostTurnEnd;
            finalText?: string;
            nativeTurnId?: string;
          }> => {
            // A host that does not say how the turn ended is taken as finished: the daemon then
            // says that Conveno could not read the answer.
            const outcome = await host
              .turnEnd(lease.socket, conversation)
              .catch(() => undefined)
              .then((o) => o ?? ("completed" as const));
            // A failed turn's answer is Grok's reason, which the sender needs to see.
            const error =
              outcome === "failed"
                ? await host.turnError(lease.socket, conversation, turnId).catch(() => undefined)
                : undefined;
            let text = error;
            for (let i = 0; i < ANSWER_TRIES && text === undefined && !signal.aborted; i++) {
              if (i > 0) await sleep(deps.answerWaitMs ?? ANSWER_WAIT_MS);
              text = await host
                .lastAnswer(lease.socket, grokHome, conversation, sentText)
                .catch(() => undefined);
            }
            const why =
              error !== undefined
                ? oneLine(error)
                : text === undefined
                  ? "no answer"
                  : "answer read";
            await log(`turn ended: ${outcome} (${why})`);
            return {
              outcome,
              ...(text !== undefined ? { finalText: text.slice(0, FINAL_TEXT_MAX_CHARS) } : {}),
              ...(turnId !== undefined ? { nativeTurnId: turnId } : {}),
            };
          };
          try {
            for (;;) {
              await sleep(statusMs);
              if (signal.aborted || !windowOpen()) {
                await log("turn not reported: listener stopped or window closed");
                return;
              }
              let status: Awaited<ReturnType<HostApi["sessionStatus"]>>;
              try {
                status = await host.sessionStatus(lease.socket, conversation);
              } catch {
                continue;
              }
              if (status === "busy") sawBusy = true;
              // Idle right after a send can be the moment before the turn starts: wait it out.
              if (
                status === "missing" ||
                (status === "idle" && (sawBusy || Date.now() - sentAt > startGraceMs))
              ) {
                gone = status === "missing";
                break;
              }
            }
            // The window is gone: the turn has no end to report, and the tasks wait for the next one.
            if (gone) await log("turn ended: session missing in Grok");
            const report = gone ? {} : await reportOf();
            await c["turn.end"]({ sessionId, allowContinue: false, ...report });
          } catch {
            // An older daemon, or the connection broke: the next hook or wake corrects the state.
            await log("turn not reported: Conveno did not take the turn end");
          } finally {
            tracking = undefined;
          }
        })();
        return tracking;
      };

      const reason = await runWaker({
        client: c,
        sessionId,
        signal,
        // A conversation switch (`/new`, a resume) moves the session; this listener is then superseded.
        nativeId: conversation,
        isHostAlive: windowOpen,
        // Failed sends are tried again after the same wait as a lost connection (the waker's own default is longer).
        ...(deps.retryMs === undefined ? {} : { retryMs: deps.retryMs }),
        inject: async (text, messages) => {
          const shown = wakeText(text, messages.length);
          const send = async (): Promise<true> => {
            const sent = await host.sendMessage(lease.socket, conversation, shown);
            await log(
              `sent: ok deliveredAs=${sent.deliveredAs ?? "-"} turnId=${sent.turnId ?? "-"}`,
            );
            turnId = sent.turnId;
            sentText = shown;
            failures = 0;
            void follow();
            return true;
          };
          try {
            try {
              return await send();
            } catch (first) {
              if (first instanceof AgentHostError && first.kind === "timeout") throw first;
              // Before this counts as a failure: the lease may name a new socket (the host restarted).
              const fresh = await host.readLease(grokHome, conversation).catch(() => null);
              if (!fresh || fresh.socket === lease.socket) throw first;
              await log(
                `sent: failed ${first instanceof AgentHostError ? first.kind : "error"}; lease changed, socket=${fresh.socket}`,
              );
              lease = fresh;
              return await send();
            }
          } catch (e) {
            await log(`sent: failed ${e instanceof AgentHostError ? e.kind : "error"}`);
            // No answer in time: the host may have the text. Never send it twice.
            if (e instanceof AgentHostError && e.kind === "timeout") {
              await reportUnknown(
                c,
                sessionId,
                messages.map((m) => m.id),
              );
              failures = 0;
              void follow();
              return true;
            }
            // Gone or refusing: after a few tries leave the window to the watcher.
            if (++failures >= MAX_SEND_FAILURES) {
              gaveUp = true;
              a.abort();
            }
            return false;
          }
        },
      });
      if (gaveUp) return "send-failed";
      await tracking;
      if (reason === "aborted") return "stopped";
      if (reason === "host_exited") return "window-closed";
      if (reason === "superseded") return "superseded";
      // offline, timeout: the session went away; look for it again (it may register anew).
      looking = Date.now();
    }
    return "stopped";
  } finally {
    await client?.close().catch(() => undefined);
  }
}

/** `text` on one line and at most 200 characters, for the log. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}...` : flat;
}

/**
 * Tells the daemon the host may or may not have these messages: a send that got no answer. They
 * are then never sent again by themselves, and stay readable with the inbox tool. Best effort.
 */
async function reportUnknown(client: ConvenoClient, sessionId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 100) {
    await client["message.report"]({
      sessionId,
      ids: ids.slice(i, i + 100),
      state: "unknown",
      detail: "Grok did not answer in time.",
    } as never).catch(() => undefined);
  }
}
