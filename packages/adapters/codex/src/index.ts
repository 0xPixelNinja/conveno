import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type Baseline,
  type ConfigChange,
  type ConfigPart,
  type DeliveryCapabilities,
  type Detection,
  endTurnContinuation,
  findOnPath,
  type HookContext,
  type HookOutput,
  interruptedTurn,
  type OptionalSetup,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  planProgram,
  planSpawn,
  pruneIfNew,
  type SpawnPlan,
  startTurnContext,
  type TurnEndNote,
  type TurnReport,
  type WakeOutcome,
} from "@conveno/core";
import { createCodexObserver } from "./observer.js";
import { fitQueueText, MAX_QUEUE_TEXT } from "./queue-text.js";
import {
  APPROVAL_MODE,
  addServer,
  ConfigParseError,
  matchesSpec,
  parseToml,
  removeServer,
  SERVER_NAME,
  serverOf,
  TOOL_TIMEOUT_SEC,
} from "./toml.js";
import {
  convenoHooks,
  dropEmptyHooksState,
  fileForms,
  hookStateEntries,
  normalizePath,
  ownHookFilter,
  parseHookKey,
  renameHooks,
  type SpawnFn,
  trustConvenoHooks,
  untrustHooks,
} from "./trust.js";

const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "SessionEnd",
  "Interrupt",
] as const;
/** Older versions also installed a PermissionRequest hook; uninstall still removes it. */
const LEGACY_HOOK_EVENTS = ["PermissionRequest"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number] | (typeof LEGACY_HOOK_EVENTS)[number];
/** Seconds. The hook gives up after 2 s on its own; this leaves room for Node startup. Same as Claude. */
const HOOK_TIMEOUT_SECONDS = 5;
/**
 * Codex caps SessionEnd (run while a thread unloads) and Interrupt (run when the person stops a
 * turn) at 3 s, default 1 s (`hooks/src/engine/discovery.rs`). Codex before 0.150.0 has no
 * Interrupt event and skips the entry without a warning (checked with 0.149.0).
 */
const SHORT_HOOK_TIMEOUT_SECONDS = 3;
const timeoutFor = (event: HookEvent): number =>
  event === "SessionEnd" || event === "Interrupt"
    ? SHORT_HOOK_TIMEOUT_SECONDS
    : HOOK_TIMEOUT_SECONDS;

type Json = Record<string, unknown>;

const codexDir = (env: AdapterEnv): string => env.env.CODEX_HOME || join(env.home, ".codex");
const configPath = (env: AdapterEnv): string => join(codexDir(env), "config.toml");
const hooksPath = (env: AdapterEnv): string => join(codexDir(env), "hooks.json");

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Quote one word of a hook command. Codex runs the command line with `$SHELL -lc` on Unix and with
 * `%COMSPEC% /C "<line>"` (cmd.exe) on Windows, so Windows words are written for cmd.exe: double
 * quotes, and forward slashes in paths. cmd.exe and every Windows API accept `/`, and it avoids
 * any question of how `\` meets a quote.
 */
function quoteArg(arg: string, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const word = arg.replace(/\\/g, "/");
    return /^[A-Za-z0-9_./:=@+,-]+$/.test(word) ? word : `"${word.replace(/"/g, '""')}"`;
  }
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function hookCommand(env: AdapterEnv, event: HookEvent): string {
  return [...env.conveno.command, "hook", "codex", event]
    .map((a) => quoteArg(a, env.platform))
    .join(" ");
}

/** A handler is ours when it runs `... hook codex <event>`; this lets us find it after the command path changes. */
const isOurs = (command: unknown, event: string): boolean =>
  typeof command === "string" && new RegExp(`\\bhook codex ${event}\\s*$`).test(command);

function parseHooksJson(path: string, text: string | null): Json {
  if (text === null || text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Json;
  } catch {
    // reported below
  }
  throw new ConfigParseError(
    `Cannot parse ${path} as a JSON object. Fix or move the file, then run conveno again. Conveno did not change it.`,
  );
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObject = (v: unknown): Json =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};

function handlersOf(group: unknown): unknown[] {
  return asArray(asObject(group).hooks);
}

/** Hook entries for one event with our handlers removed; empty groups are dropped. */
function withoutOurs(groups: unknown[], event: HookEvent): unknown[] {
  return withOursReplaced(groups, event, undefined);
}

/**
 * Hook entries for one event with our handlers removed. The first group that held only ours is
 * replaced by `group` where it stood: Codex keys its trust by position, so a group moved to the
 * end would shift the user's groups after it and orphan their trust. With no such group, `group`
 * goes last.
 */
function withOursReplaced(groups: unknown[], event: HookEvent, group: Json | undefined): unknown[] {
  const out: unknown[] = [];
  let placed = group === undefined;
  for (const g of groups) {
    const handlers = handlersOf(g);
    const kept = handlers.filter((h) => !isOurs(asObject(h).command, event));
    if (kept.length === handlers.length) out.push(g);
    else if (kept.length > 0) out.push({ ...asObject(g), hooks: kept });
    else if (!placed) {
      out.push(group);
      placed = true;
    }
  }
  if (!placed) out.push(group);
  return out;
}

/** Where each handler that stays moves to when ours are removed: `group:handler` to `group:handler`. */
function shiftedHandlers(groups: unknown[], event: HookEvent): Map<string, string> {
  const moved = new Map<string, string>();
  let g2 = 0;
  groups.forEach((g, g1) => {
    let h2 = 0;
    handlersOf(g).forEach((h, h1) => {
      if (isOurs(asObject(h).command, event)) return;
      if (g1 !== g2 || h1 !== h2) moved.set(`${g1}:${h1}`, `${g2}:${h2}`);
      h2++;
    });
    if (h2 > 0) g2++;
  });
  return moved;
}

function hasOurs(groups: unknown[], command: string): boolean {
  return groups.some((g) => handlersOf(g).some((h) => asObject(h).command === command));
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

async function planHooks(env: AdapterEnv): Promise<ConfigChange[]> {
  const path = hooksPath(env);
  const before = await readIfExists(path);
  const doc = parseHooksJson(path, before);
  const hooks = asObject(doc.hooks);
  let changed = false;
  const next: Json = { ...hooks };
  for (const event of HOOK_EVENTS) {
    const groups = asArray(hooks[event]);
    const command = hookCommand(env, event);
    if (hasOurs(groups, command)) continue;
    changed = true;
    next[event] = withOursReplaced(groups, event, {
      hooks: [{ type: "command", command, timeout: timeoutFor(event) }],
    });
  }
  if (!changed) return [];
  const partKind = (event: HookEvent): "add" | "update" =>
    asArray(hooks[event]).some((g) => handlersOf(g).some((h) => isOurs(asObject(h).command, event)))
      ? "update"
      : "add";
  const parts: ConfigPart[] = [];
  for (const event of HOOK_EVENTS) {
    if (!hasOurs(asArray(hooks[event]), hookCommand(env, event))) {
      parts.push({ name: `${event} hook`, kind: partKind(event) });
    }
  }
  const installed = [...HOOK_EVENTS, ...LEGACY_HOOK_EVENTS].some((event) =>
    asArray(hooks[event]).some((g) =>
      handlersOf(g).some((h) => isOurs(asObject(h).command, event)),
    ),
  );
  return [
    {
      component: "hooks",
      kind: installed ? "update" : "add",
      parts,
      path,
      before,
      after: json({ ...doc, hooks: next }),
      ...pruneIfNew(path),
      description: `Add SessionStart, UserPromptSubmit, Stop, SessionEnd and Interrupt hooks that deliver Conveno messages on the next turn and at the end of a turn, notice when you stop a turn, and take a closed window offline. Codex asks you to trust new hooks: review them with /hooks.`,
    },
  ];
}

async function uninstallHooks(env: AdapterEnv): Promise<ConfigChange[]> {
  const path = hooksPath(env);
  const before = await readIfExists(path);
  if (before === null) return [];
  const doc = parseHooksJson(path, before);
  const hooks = asObject(doc.hooks);
  const next: Json = { ...hooks };
  let changed = false;
  for (const event of [...HOOK_EVENTS, ...LEGACY_HOOK_EVENTS]) {
    const groups = asArray(hooks[event]);
    const kept = withoutOurs(groups, event);
    if (JSON.stringify(kept) === JSON.stringify(groups)) continue;
    changed = true;
    if (kept.length > 0) next[event] = kept;
    else delete next[event];
  }
  if (!changed) return [];
  const { hooks: _drop, ...rest } = doc;
  const after = Object.keys(next).length > 0 ? { ...rest, hooks: next } : rest;
  return [
    {
      component: "hooks",
      kind: "remove",
      path,
      before,
      after: json(after),
      description: "Remove the Conveno SessionStart, UserPromptSubmit, Stop, and SessionEnd hooks.",
    },
  ];
}

/**
 * Variables Codex passes to Conveno's MCP server. Codex drops the rest of its environment for MCP
 * servers (checked live on 0.149 and 0.174), and these decide which daemon socket and data folder
 * Conveno uses, and which Codex folder the daemon watches. An unset one is skipped.
 */
const SERVER_ENV_VARS = ["XDG_RUNTIME_DIR", "XDG_DATA_HOME", "CODEX_HOME"];

function serverSpec(env: AdapterEnv, existing?: Record<string, unknown>) {
  const [command, ...rest] = env.conveno.command;
  if (!command) throw new Error("conveno command is empty; cannot build the Codex MCP entry.");
  // A mode the user chose for this server stays; only a missing one is filled in.
  const chosen = existing?.default_tools_approval_mode;
  // A longer tool timeout the user set stays too.
  const timeout = existing?.tool_timeout_sec;
  return {
    command,
    args: [...rest, "mcp", "--cli", "codex"],
    envVars: SERVER_ENV_VARS,
    approval: typeof chosen === "string" ? chosen : APPROVAL_MODE,
    toolTimeoutSec:
      typeof timeout === "number" && timeout > TOOL_TIMEOUT_SEC ? timeout : TOOL_TIMEOUT_SEC,
  };
}

async function planMcp(env: AdapterEnv): Promise<ConfigChange[]> {
  const path = configPath(env);
  const before = await readIfExists(path);
  const existing = serverOf(parseToml(path, before ?? ""));
  const spec = serverSpec(env, existing);
  if (matchesSpec(existing, spec)) return [];
  return [
    {
      component: "mcp",
      kind: existing ? "update" : "add",
      parts: [{ name: "MCP server", kind: existing ? "update" : "add" }],
      path,
      before,
      after: addServer(path, before ?? "", spec),
      ...pruneIfNew(path),
      description: `${existing ? "Update" : "Add"} the "${SERVER_NAME}" MCP server in Codex config (mcp_servers.${SERVER_NAME}). It lets Codex call Conveno's own tools without asking each time (default_tools_approval_mode = "${spec.approval}", this server only), and wait for your answer to a question it shows you (tool_timeout_sec = ${spec.toolTimeoutSec}).`,
      // No viaCommand: `codex mcp add` has no flag for the approval mode, so Conveno writes the whole entry.
    },
  ];
}

async function uninstallMcp(env: AdapterEnv): Promise<ConfigChange[]> {
  const path = configPath(env);
  const before = await readIfExists(path);
  if (before === null || !serverOf(parseToml(path, before))) return [];
  return [
    {
      component: "mcp",
      kind: "remove",
      path,
      before,
      after: removeServer(path, before),
      description: `Remove the "${SERVER_NAME}" MCP server from Codex config.`,
    },
  ];
}

async function detect(env: AdapterEnv): Promise<Detection> {
  const configPaths = [configPath(env), hooksPath(env)];
  try {
    const { code, stdout } = await env.exec("codex", ["--version"]);
    if (code !== 0) return { installed: false, configPaths };
    const version = parseCliVersion(stdout);
    return { installed: true, binary: "codex", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
}

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/** The turn's last agent message and id, from a Stop (or Interrupt) hook's input. */
function turnReport(input: unknown, outcome: TurnReport["outcome"]): TurnReport {
  const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  return {
    outcome,
    ...(typeof o.last_assistant_message === "string"
      ? { finalText: o.last_assistant_message }
      : {}),
    ...(typeof o.turn_id === "string" ? { nativeTurnId: o.turn_id } : {}),
  };
}

/** The turn ends the daemon must not lose (`Adapter.turnEnd`): Stop and Interrupt. */
function turnEnd(event: string, input: unknown): TurnEndNote | undefined {
  if (event !== "Stop" && event !== "Interrupt") return undefined;
  const nativeId = asObject(input).session_id;
  if (typeof nativeId !== "string" || nativeId === "") return undefined;
  const interrupted = event === "Interrupt";
  return {
    nativeId,
    ...turnReport(input, interrupted ? "interrupted" : "completed"),
    ...(interrupted ? { interrupted: true } : {}),
  };
}

/**
 * - SessionStart, UserPromptSubmit: waiting messages as `additionalContext` (UserPromptSubmit also
 *   marks the turn started).
 * - Stop: with messages waiting, `decision: "block"` with the framed messages as
 *   `reason`, which Codex turns into a continuation prompt in the same turn. This also happens when
 *   `stop_hook_active` is set: a message that arrives during a
 *   continuation would otherwise wait for the user. Conveno's wake limit bounds the chain.
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  ctx = withThread(input, ctx, event);
  if (event === "SessionEnd") return retireThread(ctx);
  if (event === "Interrupt") {
    await interruptedTurn(ctx, turnReport(input, "interrupted"));
    return EMPTY;
  }
  if (event === "Stop") {
    const reason = await endTurnContinuation(ctx, { report: turnReport(input, "completed") });
    if (reason === null) return EMPTY;
    return { stdout: `${JSON.stringify({ decision: "block", reason })}\n`, exitCode: 0 };
  }
  if (event !== "SessionStart" && event !== "UserPromptSubmit") return EMPTY;
  const additionalContext = await (event === "SessionStart"
    ? pendingHookContext(ctx)
    : startTurnContext(ctx));
  if (additionalContext === null) return EMPTY;
  return {
    stdout: `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } })}\n`,
    exitCode: 0,
  };
}

/**
 * The thread unloaded (its window closed, or the TUI left it 60 s ago). If it is the session's
 * current conversation, the session departs: the thread's MCP may outlive it (Windows, when Codex
 * cannot kill the process tree) and would keep the row online. A thread the window already left
 * binds to nothing (`turnStart` is false), so the window's session stays. No delivery.
 */
async function retireThread(ctx: HookContext): Promise<HookOutput> {
  if (ctx.nativeId === undefined) return EMPTY;
  try {
    const session = await ownSession(ctx);
    if (session) await ctx.client["session.unregister"]({ sessionId: session.id });
  } catch {
    // The window is closing; nothing to report to.
  }
  return EMPTY;
}

/**
 * The hook's `session_id` is the Codex thread id, the id `codex queue --thread` takes. Codex
 * threads can share one app-server process, so the host pid alone may not tell windows apart: the
 * daemon binds the thread to the window's session (`session.bind`), and wakes the session by it.
 * A session start or a prompt may move the window to the thread; a Stop of any other thread than
 * the session's current one is ignored. With several windows on one process the daemon may not
 * know which one the hook is in; the thread's own MCP server binds it on its first tool call.
 */
function withThread(input: unknown, ctx: HookContext, event: string): HookContext {
  const threadId = asObject(input).session_id;
  if (typeof threadId !== "string" || threadId === "") return ctx;
  return {
    ...ctx,
    cli: ctx.cli ?? "codex",
    nativeId: threadId,
    turnStart: event === "SessionStart" || event === "UserPromptSubmit",
  };
}

/** How long `codex queue` may take (it probes the shared local app-server) before we give up. */
const QUEUE_TIMEOUT_MS = 20_000;

/** What came of one `codex queue` run: success (0), a failed run with its stderr, or why it has no exit code. */
type QueueRunResult = 0 | { code: number; stderr: string } | "timeout" | "missing";

export interface CodexWakeArgs {
  /** The Codex thread id (the hook's `session_id`). */
  nativeId: string | undefined;
  /** The framed messages, as the hook would print them. */
  text: string;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  /** Test seam: is this path a file (command lookup). */
  isFile?: (path: string) => boolean;
  /** Test seam: read a Windows `.cmd` shim to find the script it starts. */
  readFile?: (path: string) => string | undefined;
  /** Test seam: runs the process. Never gets a cmd.exe command line. */
  run?: (file: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => Promise<QueueRunResult>;
}

const runProcess: NonNullable<CodexWakeArgs["run"]> = (file, args, opts) =>
  new Promise((resolve) => {
    try {
      execFile(
        file,
        args,
        { timeout: QUEUE_TIMEOUT_MS, windowsHide: true, ...opts },
        (err, _out, stderr) => {
          if (!err) return resolve(0);
          const e = err as NodeJS.ErrnoException & { code?: unknown; killed?: boolean };
          if (e.code === "ENOENT") return resolve("missing");
          if (e.killed) return resolve("timeout");
          resolve({ code: typeof e.code === "number" ? e.code : 1, stderr: String(stderr ?? "") });
        },
      );
    } catch {
      resolve({ code: 1, stderr: "" });
    }
  });

/**
 * Stderr texts of `codex queue` that mean it cannot wake this thread, as opposed to a failure that
 * may pass. A Codex without the subcommand reads `queue` as its prompt and then rejects the flag:
 * "error: unexpected argument '--thread' found" (seen from codex-cli 0.172.0 with an unknown word in
 * place of `queue`); "unrecognized subcommand" is kept for builds without a prompt argument. A running app-server too old
 * for it: `session_queue_commands.rs` ("does not support thread/queue/add"). An ephemeral thread:
 * `thread_queue_processor.rs` `require_thread` ("ephemeral thread does not support queued
 * submissions"). Exit 2 alone is not enough: clap also uses it for an ArgumentConflict.
 */
const UNSUPPORTED_STDERR = [
  /unexpected argument '--thread' found/i,
  /unrecognized subcommand '?queue'?/i,
  /does not support thread\/queue\/add/i,
  /ephemeral thread does not support queued submissions/i,
];

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const isFileSync = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * Wake an idle Codex session: `codex queue --thread <thread id> --message=<text>`. Codex starts a
 * queued message as a turn when the thread is idle and keeps it until the turn ends when it is
 * busy, so the message lands like one the user typed. No `--resume`: a thread nobody has open
 * stays queued and runs when it is resumed.
 *
 * `codex queue` takes the text only as an argument (no stdin, no file), so on Windows the text
 * must never reach a cmd.exe command line, where `"`, `&`, `%VAR%` and line breaks are parsed
 * again by the shim. A `codex.exe` runs directly; an npm `codex.cmd` shim is bypassed by running
 * the script it names with node. Any other `.cmd` gives `unsupported`.
 *
 * `queued`: codex took it. `unknown`: it timed out, so it may have been queued. `unsupported`:
 * no codex, a codex without `queue`, or a thread that cannot be queued to (ephemeral); the
 * daemon stops asking for that session only. `failed`: anything else (including a usage
 * conflict), tried again later.
 *
 * `queued` means Codex stored the message, not that a turn runs: a thread whose turn was
 * interrupted keeps it until the user continues it (`ext/queue/src/service.rs`).
 */
export async function wakeCodexThread(args: CodexWakeArgs): Promise<WakeOutcome> {
  if (!args.nativeId) return "unsupported";
  if (args.text.trim() === "") return "failed";
  const platform = args.platform ?? process.platform;
  const env = args.env ?? process.env;
  const program = findOnPath("codex", env, platform, args.isFile);
  if (!program) return "unsupported";
  // `--message=<text>`: one argument, so text that starts with `-` is never read as a flag.
  const argv = ["queue", "--thread", args.nativeId, `--message=${fitQueueText(args.text)}`];
  let plan: SpawnPlan;
  try {
    plan = planProgram(program, argv, {
      platform,
      env,
      io: {
        isFile: args.isFile ?? isFileSync,
        readFile: args.readFile ?? readText,
      },
    });
  } catch {
    return "unsupported";
  }
  // A .cmd that is not a node shim would run through cmd.exe: never with message text.
  if (plan.windowsVerbatimArguments) return "unsupported";
  const result = await (args.run ?? runProcess)(plan.file, plan.args, { env: { ...env } });
  if (result === 0) return "queued";
  if (result === "timeout") return "unknown";
  if (result === "missing") return "unsupported";
  return UNSUPPORTED_STDERR.some((re) => re.test(result.stderr)) ? "unsupported" : "failed";
}

/** Watches the Codex app-server daemon, when there is one. The Conveno daemon drives it. */
export const codexObserver = createCodexObserver();
export { fitQueueText, MAX_QUEUE_TEXT };

/** The daemon calls this when a message arrives for an idle Codex session (see WAKE-NOTES). */
async function daemonWake(a: {
  session?: { cwd: string };
  nativeId?: string;
  text: string;
  wakeId?: string;
  interrupted?: boolean;
}): Promise<WakeOutcome> {
  // The daemon looked for the window just before (its `windowChecks`), and decides what a
  // folder with no window means: a second look here could only take a live window for closed.
  if (a.wakeId && a.nativeId) {
    // The app-server daemon, when it runs: it can confirm the turn started. Else `codex queue`.
    const out = await codexObserver.wake({
      nativeId: a.nativeId,
      text: a.text,
      wakeId: a.wakeId,
      ...(a.interrupted ? { interrupted: true } : {}),
    });
    if (out) return out;
  }
  return wakeCodexThread({ nativeId: a.nativeId, text: a.text });
}

/** Idle wake goes through `codex queue`; on a Codex without it the message waits for the next hook. */
const delivery = (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true });

/** The option that has setup trust Conveno's hooks in Codex, so `/hooks` never has to be run. */
export const TRUST_OPTION = "codex-trust-hooks";
const TRUST_QUESTION =
  "Approve Conveno in Codex now, so it doesn't ask you the first time you open it?";
/** hooks/list and config/batchWrite are quick; a stuck Codex should not hold setup for long. */
const TRUST_TIMEOUT_MS = 15_000;

interface TrustDeps {
  spawnFn?: SpawnFn;
}

function appServerOpts(env: AdapterEnv, deps: TrustDeps) {
  const plan = planSpawn("codex", ["app-server"], { platform: env.platform, env: env.env });
  return {
    file: plan.file,
    args: plan.args,
    cwd: env.cwd,
    timeoutMs: TRUST_TIMEOUT_MS,
    env: env.env,
    isOurs: ownHookFilter({
      file: hooksPath(env),
      platform: env.platform,
      commandFor: (event) => hookCommand(env, event as HookEvent),
    }),
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
  };
}

function createTrustOption(deps: TrustDeps): OptionalSetup {
  return {
    id: TRUST_OPTION,
    question: TRUST_QUESTION,
    defaultYes: true,
    approval: true,
    // Trusted: Conveno's hooks are written and Codex has them all as trusted. Codex that cannot
    // run, or hooks not written yet, count as not trusted.
    async enabled(env) {
      try {
        const hooks = await convenoHooks(appServerOpts(env, deps));
        return hooks.length > 0 && hooks.every((h) => h.trustStatus === "trusted");
      } catch {
        return false;
      }
    },
    applyWrites(env) {
      const path = configPath(env);
      const slashed = path.replace(/\\/g, "/");
      const home = env.home.replace(/\\/g, "/");
      const shown = home && slashed.startsWith(home) ? `~${slashed.slice(home.length)}` : slashed;
      return {
        paths: [path],
        note: `Also approves Conveno's hooks in Codex: Codex writes hooks.state in ${shown}`,
      };
    },
    async apply(env) {
      const failed = {
        ok: false,
        message: "Couldn't approve Conveno in Codex. It will ask you the first time you open it.",
      } as const;
      try {
        const o = appServerOpts(env, deps);
        const r = await trustConvenoHooks(o.file, o.args, o.cwd, o.windowsVerbatimArguments, {
          timeoutMs: o.timeoutMs,
          env: o.env,
          isOurs: o.isOurs,
          ...(o.spawnFn ? { spawnFn: o.spawnFn } : {}),
        });
        // Nothing of Conveno's listed, or some still not trusted: it is not approved.
        return r.listed === 0 || r.left > 0 ? failed : { ok: true };
      } catch {
        return failed;
      }
    },
  };
}

/** Whether hooks.json has a Conveno handler. */
async function hasConvenoHooks(env: AdapterEnv): Promise<boolean> {
  try {
    const doc = parseHooksJson(hooksPath(env), await readIfExists(hooksPath(env)));
    const hooks = asObject(doc.hooks);
    return [...HOOK_EVENTS, ...LEGACY_HOOK_EVENTS].some((e) =>
      asArray(hooks[e]).some((g) => handlersOf(g).some((h) => isOurs(asObject(h).command, e))),
    );
  } catch {
    return false;
  }
}

const STATE_EVENTS: Record<HookEvent, string> = {
  SessionStart: "session_start",
  UserPromptSubmit: "user_prompt_submit",
  Stop: "stop",
  SessionEnd: "session_end",
  Interrupt: "interrupt",
  PermissionRequest: "permission_request",
};

/**
 * Trust entries of Conveno's hooks that can be found without asking Codex. Codex keys them
 * `<hooks.json path>:<event>:<group>:<handler>`. With hooks.json still there, the entries of the
 * handlers that are ours. With hooks.json gone (restored or removed first), every entry of those
 * events for that file: only Conveno's setup trusted hooks there.
 */
async function ownTrustKeys(env: AdapterEnv, toml: string): Promise<string[]> {
  const file = hooksPath(env);
  const norm = (p: string): string => normalizePath(p, env.platform);
  // Codex keys by the real path, which differs from `file` when HOME or CODEX_HOME is a link.
  const forms = fileForms(file);
  const raw = await readIfExists(file).catch(() => "");
  const exists = raw !== null;
  const events = Object.keys(STATE_EVENTS) as HookEvent[];
  const want = new Set<string>();
  if (exists) {
    let hooks: Json = {};
    try {
      hooks = asObject(parseHooksJson(file, raw).hooks);
    } catch {
      return [];
    }
    for (const event of events) {
      asArray(hooks[event]).forEach((group, g) => {
        handlersOf(group).forEach((h, i) => {
          if (isOurs(asObject(h).command, event)) {
            for (const f of forms) want.add(norm(`${f}:${STATE_EVENTS[event]}:${g}:${i}`));
          }
        });
      });
    }
  }
  const out: string[] = [];
  for (const { key } of hookStateEntries(toml)) {
    const k = norm(key);
    if (
      exists
        ? want.has(k)
        : events.some((e) => forms.some((f) => k.startsWith(norm(`${f}:${STATE_EVENTS[e]}:`))))
    ) {
      out.push(key);
    }
  }
  return out;
}

/**
 * How the keys of the user's own hooks change when uninstall takes Conveno's handlers out of
 * hooks.json: the groups after a removed one move down, and their trust entries must follow.
 */
async function shiftedKeys(env: AdapterEnv): Promise<(key: string) => string | undefined> {
  const file = hooksPath(env);
  const moves = new Map<string, string>();
  try {
    const hooks = asObject(parseHooksJson(file, await readIfExists(file)).hooks);
    for (const event of [...HOOK_EVENTS, ...LEGACY_HOOK_EVENTS]) {
      for (const [from, to] of shiftedHandlers(asArray(hooks[event]), event)) {
        moves.set(`${STATE_EVENTS[event]}:${from}`, `${STATE_EVENTS[event]}:${to}`);
      }
    }
  } catch {
    return () => undefined;
  }
  const same = new Set(fileForms(file).map((f) => normalizePath(f, env.platform)));
  return (key) => {
    const k = parseHookKey(key);
    if (!k || !same.has(normalizePath(k.file, env.platform))) return undefined;
    const tail = /:([a-z_]+:\d+:\d+)$/.exec(key)?.[1];
    const to = tail ? moves.get(tail) : undefined;
    return to === undefined ? undefined : `${key.slice(0, key.length - (tail?.length ?? 0))}${to}`;
  };
}

/**
 * Takes the trust entries Codex recorded for Conveno's hooks out of config.toml. Found by the
 * file's own keys first, so it works when hooks.json is already gone, and through Codex while
 * the hooks still exist. Folded into the MCP removal when there is one, since both edit the same
 * file. Entries for other hook files stay.
 */
async function untrustChanges(
  env: AdapterEnv,
  deps: TrustDeps,
  mcp: ConfigChange[],
  baseline?: Baseline,
): Promise<ConfigChange[]> {
  const path = configPath(env);
  const before = await readIfExists(path);
  if (before === null || hookStateEntries(before).length === 0) return mcp;
  const keys = await ownTrustKeys(env, before);
  if (await hasConvenoHooks(env)) {
    try {
      keys.push(...(await convenoHooks(appServerOpts(env, deps))).map((h) => h.key));
    } catch {
      // Codex cannot run: the keys found above still go.
    }
  }
  const first = mcp[0];
  const base = first ? first.after : before;
  const after = dropEmptyHooksState(
    renameHooks(untrustHooks(base, keys), await shiftedKeys(env)),
    baseline?.get(path),
  );
  if (after === base) return mcp;
  if (first) return [{ ...first, after }];
  return [
    {
      component: "hooks",
      kind: "remove",
      path,
      before,
      after,
      description: "Remove the approval of Conveno's hooks from Codex config.",
    },
  ];
}

/** What `conveno doctor` says about windows Codex keeps to itself. */
export const EMBEDDED_NOTE =
  "A window wakes on a message even before its first prompt, when Codex uses its shared background server (the default). A window started with --no-daemon, --oss, --profile or -c keeps its own server: Conveno cannot reach it and its messages arrive after its first prompt.";

export function createCodexAdapter(deps: TrustDeps = {}): Adapter & {
  daemonWake: typeof daemonWake;
  observer: typeof codexObserver;
  optional: readonly OptionalSetup[];
} {
  return {
    cli: "codex",
    displayName: "Codex",
    deliveryTier: "next_turn",
    detect,
    async plan(env) {
      return [...(await planMcp(env)), ...(await planHooks(env))];
    },
    optional: [createTrustOption(deps)],
    async doctorNotes() {
      return [EMBEDDED_NOTE];
    },
    async uninstallPlan(env, baseline) {
      return [
        ...(await untrustChanges(env, deps, await uninstallMcp(env), baseline)),
        ...(await uninstallHooks(env)),
      ];
    },
    hook,
    turnEnd,
    delivery,
    daemonWake,
    observer: codexObserver,
  };
}

export const codexAdapter = createCodexAdapter();

export default codexAdapter;
