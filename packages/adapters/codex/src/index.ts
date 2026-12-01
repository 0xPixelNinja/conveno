import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type ConfigChange,
  type ConfigPart,
  type DeliveryCapabilities,
  type Detection,
  endTurnContinuation,
  type HookContext,
  type HookOutput,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  planSpawn,
  startTurnContext,
} from "@conveno/core";
import {
  APPROVAL_MODE,
  addServer,
  ConfigParseError,
  matchesSpec,
  parseToml,
  removeServer,
  SERVER_NAME,
  serverOf,
} from "./toml.js";

const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"] as const;
/** Older versions also installed a PermissionRequest hook; uninstall still removes it. */
const LEGACY_HOOK_EVENTS = ["PermissionRequest"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number] | (typeof LEGACY_HOOK_EVENTS)[number];
/** Seconds. The hook gives up after 2 s on its own; this leaves room for Node startup. Same as Claude. */
const HOOK_TIMEOUT_SECONDS = 5;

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
  const out: unknown[] = [];
  for (const group of groups) {
    const handlers = handlersOf(group);
    const kept = handlers.filter((h) => !isOurs(asObject(h).command, event));
    if (kept.length === handlers.length) out.push(group);
    else if (kept.length > 0) out.push({ ...asObject(group), hooks: kept });
  }
  return out;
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
    next[event] = [
      ...withoutOurs(groups, event),
      {
        hooks: [
          {
            type: "command",
            command,
            timeout: HOOK_TIMEOUT_SECONDS,
          },
        ],
      },
    ];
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
      description: `Add SessionStart, UserPromptSubmit and Stop hooks that deliver Conveno messages on the next turn and at the end of a turn. Codex asks you to trust new hooks: review them with /hooks.`,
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
      description: "Remove the Conveno SessionStart, UserPromptSubmit, and Stop hooks.",
    },
  ];
}

function serverSpec(env: AdapterEnv, existing?: Record<string, unknown>) {
  const [command, ...rest] = env.conveno.command;
  if (!command) throw new Error("conveno command is empty; cannot build the Codex MCP entry.");
  // A mode the user chose for this server stays; only a missing one is filled in.
  const chosen = existing?.default_tools_approval_mode;
  return {
    command,
    args: [...rest, "mcp", "--cli", "codex"],
    approval: typeof chosen === "string" ? chosen : APPROVAL_MODE,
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
      description: `${existing ? "Update" : "Add"} the "${SERVER_NAME}" MCP server in Codex config (mcp_servers.${SERVER_NAME}). It lets Codex call Conveno's own tools without asking each time (default_tools_approval_mode = "${spec.approval}", this server only).`,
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

/**
 * - SessionStart, UserPromptSubmit: waiting messages as `additionalContext` (UserPromptSubmit also
 *   marks the turn started).
 * - Stop: with messages waiting, `decision: "block"` with the framed messages as
 *   `reason`, which Codex turns into a continuation prompt in the same turn. This also happens when
 *   `stop_hook_active` is set: a message that arrives during a
 *   continuation would otherwise wait for the user. Conveno's wake limit bounds the chain.
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  await recordThreadId(input, ctx);
  if (event === "Stop") {
    const reason = await endTurnContinuation(ctx);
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
 * The hook's `session_id` is the Codex thread id, the id `codex queue --thread` takes. Codex
 * sessions can share one app-server process, so the host pid alone may not tell them apart: tell
 * the daemon the thread id so it can wake this session by it. Best effort; an older daemon
 * without `session.setNative` just keeps the pid lookup.
 */
async function recordThreadId(input: unknown, ctx: HookContext): Promise<void> {
  const threadId = asObject(input).session_id;
  if (typeof threadId !== "string" || threadId === "") return;
  try {
    const session = await ownSession(ctx);
    if (!session) return;
    const call = (ctx.client as unknown as Record<string, unknown>)["session.setNative"];
    if (typeof call === "function") {
      await (call as (p: unknown) => Promise<unknown>)({
        sessionId: session.id,
        nativeId: threadId,
      });
    }
  } catch {
    // Never break the CLI.
  }
}

/** How long `codex queue` may take (it starts or finds the shared app-server) before we give up. */
const QUEUE_TIMEOUT_MS = 20_000;

export interface CodexWakeArgs {
  /** The Codex thread id (the hook's `session_id`). */
  nativeId: string | undefined;
  /** The framed messages, as the hook would print them. */
  text: string;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  /** Test seam: is this path a file (Windows command lookup). */
  isFile?: (path: string) => boolean;
  /** Test seam: runs the process and gives its exit code. */
  run?: (
    file: string,
    args: string[],
    opts: { windowsVerbatimArguments?: true; env: NodeJS.ProcessEnv },
  ) => Promise<number>;
}

const runProcess: NonNullable<CodexWakeArgs["run"]> = (file, args, opts) =>
  new Promise((resolve) => {
    try {
      execFile(file, args, { timeout: QUEUE_TIMEOUT_MS, windowsHide: true, ...opts }, (err) => {
        if (!err) return resolve(0);
        const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
        resolve(typeof code === "number" ? code : 1);
      });
    } catch {
      resolve(1);
    }
  });

/**
 * Wake an idle Codex session: `codex queue --thread <thread id> --message <text>`. Codex starts a
 * queued message as a turn when the thread is idle and keeps it until the turn ends when it is
 * busy, so the message lands like one the user typed. No `--resume`: a thread nobody has open
 * stays queued and runs when it is resumed. A Codex too old for `queue`, a daemon that does not
 * support it, or any failure gives `false` and the caller keeps the messages for the next hook.
 */
export async function wakeCodexThread(args: CodexWakeArgs): Promise<boolean> {
  if (!args.nativeId || args.text.trim() === "") return false;
  const platform = args.platform ?? process.platform;
  const env = args.env ?? process.env;
  const base = ["queue", "--thread", args.nativeId, "--message"];
  let plan = planSpawn("codex", [...base, args.text], {
    platform,
    env,
    ...(args.isFile ? { isFile: args.isFile } : {}),
  });
  // A .cmd shim runs through cmd.exe, whose command line cannot carry a line break.
  if (plan.windowsVerbatimArguments) {
    plan = planSpawn("codex", [...base, args.text.replace(/\r?\n/g, " \u23CE ")], {
      platform,
      env,
      ...(args.isFile ? { isFile: args.isFile } : {}),
    });
  }
  const final = plan;
  const code = await (args.run ?? runProcess)(final.file, final.args, {
    env: { ...env },
    ...(final.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
  });
  return code === 0;
}

/** The daemon calls this when a message arrives for an idle Codex session (see WAKE-NOTES). */
async function daemonWake(a: {
  nativeId?: string;
  text: string;
}): Promise<"queued" | "unsupported" | "failed"> {
  if (!a.nativeId) return "unsupported";
  return (await wakeCodexThread({ nativeId: a.nativeId, text: a.text })) ? "queued" : "failed";
}

/** Idle wake goes through `codex queue`; on a Codex without it the message waits for the next hook. */
const delivery = (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true });

export const codexAdapter: Adapter & { daemonWake: typeof daemonWake } = {
  cli: "codex",
  displayName: "Codex",
  deliveryTier: "next_turn",
  detect,
  async plan(env) {
    return [...(await planMcp(env)), ...(await planHooks(env))];
  },
  async uninstallPlan(env) {
    return [...(await uninstallMcp(env)), ...(await uninstallHooks(env))];
  },
  hook,
  delivery,
  daemonWake,
};

export default codexAdapter;
