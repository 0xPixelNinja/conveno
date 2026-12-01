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
  parseCliVersion,
  pendingHookContext,
  recordCliInfo,
  startTurnContext,
} from "@conveno/core";
import { PERMISSION_EVENT, PERMISSION_TIMEOUT_SECONDS, permissionHook } from "./permissions.js";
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
import { codexTranscript } from "./transcript.js";

const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"] as const;
/**
 * PermissionRequest is the experimental permission relay. It is planned only when asked for
 * (`conveno init --with-permission-relay`, or the first `conveno permissions relay on`), and does
 * nothing until a session turns the relay on. Uninstall always knows it.
 */
const ALL_HOOK_EVENTS = [...HOOK_EVENTS, PERMISSION_EVENT] as const;
type HookEvent = (typeof ALL_HOOK_EVENTS)[number];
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
  for (const event of env.permissionRelay ? ALL_HOOK_EVENTS : HOOK_EVENTS) {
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
            // The permission hook may wait for the orchestrator, so it gets longer.
            timeout: event === PERMISSION_EVENT ? PERMISSION_TIMEOUT_SECONDS : HOOK_TIMEOUT_SECONDS,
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
  for (const event of env.permissionRelay ? ALL_HOOK_EVENTS : HOOK_EVENTS) {
    if (!hasOurs(asArray(hooks[event]), hookCommand(env, event))) {
      parts.push({ name: `${event} hook`, kind: partKind(event) });
    }
  }
  const installed = ALL_HOOK_EVENTS.some((event) =>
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
      description: `Add ${env.permissionRelay ? "a PermissionRequest hook for the experimental permission relay (it does nothing until you turn the relay on for a session) and, if missing, " : ""}SessionStart, UserPromptSubmit and Stop hooks that deliver Conveno messages on the next turn and, in auto mode, at the end of a turn. Codex asks you to trust new hooks: review them with /hooks.`,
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
  for (const event of ALL_HOOK_EVENTS) {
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
      description:
        "Remove the Conveno SessionStart, UserPromptSubmit, Stop and PermissionRequest hooks.",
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
 * - Stop: in auto mode with messages waiting, `decision: "block"` with the framed messages as
 *   `reason`, which Codex turns into a continuation prompt in the same turn. This also happens when
 *   `stop_hook_active` is set: Codex has no idle wake, so a message that arrives during a
 *   continuation would otherwise wait for the user. Conveno's auto-mode limit bounds the chain.
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (event === PERMISSION_EVENT) return permissionHook(input, ctx);
  if (event === "Stop") {
    const reason = await endTurnContinuation(ctx);
    if (reason === null) return EMPTY;
    return { stdout: `${JSON.stringify({ decision: "block", reason })}\n`, exitCode: 0 };
  }
  if (event !== "SessionStart" && event !== "UserPromptSubmit") return EMPTY;
  // Recording the CLI session id runs beside the delivery, so it adds no round trip.
  const [additionalContext] = await Promise.all([
    event === "SessionStart" ? pendingHookContext(ctx) : startTurnContext(ctx),
    recordCliInfo(ctx, input),
  ]);
  if (additionalContext === null) return EMPTY;
  return {
    stdout: `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } })}\n`,
    exitCode: 0,
  };
}

/** Is our PermissionRequest hook in hooks.json. */
async function permissionHookInstalled(env: AdapterEnv): Promise<boolean> {
  const path = hooksPath(env);
  const doc = parseHooksJson(path, await readIfExists(path));
  return asArray(asObject(doc.hooks)[PERMISSION_EVENT]).some((g) =>
    handlersOf(g).some((h) => isOurs(asObject(h).command, PERMISSION_EVENT)),
  );
}

/** No idle wake: a Codex session in auto mode gets waiting messages when its current turn ends. */
const delivery = (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: false });

export const codexAdapter: Adapter = {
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
  permissionHookInstalled,
  delivery,
  transcript: codexTranscript,
};

export default codexAdapter;

export { codexTranscript } from "./transcript.js";
