import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type ConfigChange,
  type DeliveryCapabilities,
  type Detection,
  endTurnContinuation,
  type HookContext,
  type HookOutput,
  parseCliVersion,
  pendingHookContext,
  recordCliInfo,
  startTurnContext,
  waitForWork,
} from "@conveno/core";
import { editJson, isObject, type JsonEdit, type JsonObject, loadJson } from "./json-file.js";
import { PERMISSION_EVENT, PERMISSION_TIMEOUT_SECONDS, permissionHook } from "./permissions.js";
import { claudeTranscript } from "./transcript.js";

export const SERVER_NAME = "conveno";
/** Claude Code events Conveno installs hooks for. */
export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"] as const;
/**
 * PermissionRequest is the experimental permission relay. It is planned only when asked for
 * (`conveno init --with-permission-relay`, or the first `conveno permissions relay on`), and does
 * nothing until a session turns the relay on. Uninstall always knows it.
 */
const ALL_HOOK_EVENTS = [...HOOK_EVENTS, PERMISSION_EVENT] as const;
type HookEvent = (typeof ALL_HOOK_EVENTS)[number];
/** Seconds. Hooks run before the model turn, so keep this short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/** The background listener's `conveno hook claude <arg>`. It is armed on SessionStart and Stop. */
export const LISTEN_EVENT = "Listen";
/**
 * Seconds. Claude Code enforces `timeout` on an `asyncRewake` hook
 * (https://code.claude.com/docs/en/hooks, "Run hooks in the background"), so one armed listener
 * waits at most a day. Every SessionStart and Stop arms a fresh one, which replaces the old.
 */
export const LISTEN_TIMEOUT_SECONDS = 24 * 3600;
/** The listener gives up on its own a few minutes before Claude Code's timeout, so it exits 0 instead of being killed. */
export const LISTEN_MAX_MS = (LISTEN_TIMEOUT_SECONDS - 300) * 1000;

/** The handlers Conveno wants on each event, in order: the hook itself, then a listener where one is armed. */
const HANDLERS: Record<HookEvent, readonly string[]> = {
  SessionStart: ["SessionStart", LISTEN_EVENT],
  UserPromptSubmit: ["UserPromptSubmit"],
  Stop: ["Stop", LISTEN_EVENT],
  [PERMISSION_EVENT]: [PERMISSION_EVENT],
};

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/** `~/.claude.json` holds user-scope MCP servers; settings.json holds hooks. Both honor CLAUDE_CONFIG_DIR. */
function paths(env: AdapterEnv): { mcp: string; settings: string } {
  const dir = env.env.CLAUDE_CONFIG_DIR;
  if (dir) return { mcp: join(dir, ".claude.json"), settings: join(dir, "settings.json") };
  return {
    mcp: join(env.home, ".claude.json"),
    settings: join(env.home, ".claude", "settings.json"),
  };
}

/**
 * Quote one word of a hook command for the shell Claude Code runs it in. On Windows that is Git
 * Bash (PowerShell only when Git Bash is not installed), so the word is written for bash. Windows
 * paths use forward slashes there: bash would read `\P` inside double quotes as an escape, and
 * Windows accepts `/` in every API Node and Git Bash use, so `C:/Program Files/nodejs/node.exe`
 * means the same file and needs no escaping.
 */
function quoteHookWord(arg: string, platform: NodeJS.Platform): string {
  const word = platform === "win32" ? arg.replace(/\\/g, "/") : arg;
  return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

const hookCommand = (env: AdapterEnv, event: string): string =>
  [...env.conveno.command, "hook", "claude", event]
    .map((w) => quoteHookWord(w, env.platform))
    .join(" ");

/** One hook handler as written to settings.json. The listener runs in the background (`asyncRewake`). */
function handlerFor(env: AdapterEnv, arg: string): JsonObject {
  const command = hookCommand(env, arg);
  return arg === LISTEN_EVENT
    ? { type: "command", command, asyncRewake: true, timeout: LISTEN_TIMEOUT_SECONDS }
    : {
        type: "command",
        command,
        // The permission hook may wait for the orchestrator, so it gets longer.
        timeout: arg === PERMISSION_EVENT ? PERMISSION_TIMEOUT_SECONDS : HOOK_TIMEOUT_SECONDS,
      };
}

const mcpArgs = (env: AdapterEnv): string[] => [...env.conveno.command, "mcp", "--cli", "claude"];

const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { type: "stdio", command, args, env: {} };
};

/** Recognizes our hook command even if the conveno path changed since install. */
const isOurHookCommand = (cmd: unknown): boolean =>
  typeof cmd === "string" &&
  /(^|\s)hook claude (SessionStart|UserPromptSubmit|Stop|Listen|PermissionRequest)$/.test(
    cmd.trim(),
  );

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function groupsOf(hooks: JsonObject, event: string): unknown[] {
  const g = hooks[event];
  return Array.isArray(g) ? g : [];
}

function hasExactHook(hooks: JsonObject, event: string, handler: JsonObject): boolean {
  return groupsOf(hooks, event).some(
    (g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.some((h) => sameJson(h, handler)),
  );
}

/** Every handler Conveno wants on `event` is there, exactly. */
const eventComplete = (env: AdapterEnv, hooks: JsonObject, event: HookEvent): boolean =>
  HANDLERS[event].every((arg) => hasExactHook(hooks, event, handlerFor(env, arg)));

/** The name `conveno doctor --verbose` shows for one event. Start and Stop also arm the listener. */
const hookPartName = (e: HookEvent): string =>
  e === PERMISSION_EVENT
    ? "PermissionRequest hook"
    : HANDLERS[e].includes(LISTEN_EVENT)
      ? `${e} hook and listener`
      : `${e} hook`;

const hasOurHandler = (g: unknown): boolean =>
  isObject(g) &&
  Array.isArray(g.hooks) &&
  g.hooks.some((h) => isObject(h) && isOurHookCommand(h.command));

/** Drop our hook handlers (and groups left empty by that). */
function stripOurHooks(groups: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const g of groups) {
    if (!isObject(g) || !Array.isArray(g.hooks)) {
      out.push(g);
      continue;
    }
    const kept = g.hooks.filter((h) => !(isObject(h) && isOurHookCommand(h.command)));
    if (kept.length === g.hooks.length) out.push(g);
    else if (kept.length > 0) out.push({ ...g, hooks: kept });
  }
  return out;
}

function hooksObject(settings: JsonObject, path: string): JsonObject {
  const h = settings.hooks;
  if (h === undefined) return {};
  if (!isObject(h)) {
    throw new Error(
      `"hooks" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return h;
}

function mcpObject(config: JsonObject, path: string): JsonObject {
  const s = config.mcpServers;
  if (s === undefined) return {};
  if (!isObject(s)) {
    throw new Error(
      `"mcpServers" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return s;
}

async function detect(env: AdapterEnv): Promise<Detection> {
  const p = paths(env);
  const configPaths = [p.mcp, p.settings];
  try {
    const r = await env.exec("claude", ["--version"]);
    if (r.code !== 0) return { installed: false, configPaths };
    const version = parseCliVersion(r.stdout);
    return { installed: true, binary: "claude", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
}

/** `A`, `A and B`, `A, B and C`. */
const listed = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const mcpFile = await loadJson(p.mcp);
  const servers = mcpObject(mcpFile.value, p.mcp);
  const want = desiredServer(env);
  if (!sameJson(servers[SERVER_NAME], want)) {
    const after = editJson(mcpFile, [{ path: ["mcpServers", SERVER_NAME], value: want }]);
    changes.push({
      component: "mcp",
      kind: servers[SERVER_NAME] === undefined ? "add" : "update",
      path: p.mcp,
      before: mcpFile.raw,
      after,
      parts: [{ name: "MCP server", kind: servers[SERVER_NAME] === undefined ? "add" : "update" }],
      description: `Register the "${SERVER_NAME}" MCP server at user scope (conveno mcp --cli claude).`,
      viaCommand: ["claude", "mcp", "add", "--scope", "user", SERVER_NAME, "--", ...mcpArgs(env)],
    });
  }

  const setFile = await loadJson(p.settings);
  const hooks = hooksObject(setFile.value, p.settings);
  const wanted = env.permissionRelay ? ALL_HOOK_EVENTS : HOOK_EVENTS;
  const missing = wanted.filter((e) => !eventComplete(env, hooks, e));
  if (missing.length > 0) {
    const next: JsonObject = { ...hooks };
    for (const e of missing) {
      next[e] = [
        ...stripOurHooks(groupsOf(hooks, e)),
        ...HANDLERS[e].map((arg) => ({ hooks: [handlerFor(env, arg)] })),
      ];
    }
    const installed = ALL_HOOK_EVENTS.some((e) =>
      groupsOf(hooks, e).some(
        (g) =>
          isObject(g) &&
          Array.isArray(g.hooks) &&
          g.hooks.some((h) => isObject(h) && isOurHookCommand(h.command)),
      ),
    );
    changes.push({
      component: "hooks",
      kind: installed ? "update" : "add",
      parts: missing.map((e) => ({
        name: hookPartName(e),
        kind: groupsOf(hooks, e).some(hasOurHandler) ? "update" : "add",
      })),
      path: p.settings,
      before: setFile.raw,
      after: editJson(
        setFile,
        missing.map((e) => ({ path: ["hooks", e], value: next[e] })),
      ),
      description: `Add Conveno's ${listed(missing)} hooks to Claude Code. They deliver messages at the next prompt and, in auto mode, at the end of a turn or by waking an idle session through a background listener.${missing.includes(PERMISSION_EVENT) ? " PermissionRequest is the experimental permission relay and does nothing until you turn it on for a session." : ""}`,
    });
  }
  return changes;
}

async function uninstallPlan(env: AdapterEnv): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const mcpFile = await loadJson(p.mcp);
  const servers = mcpObject(mcpFile.value, p.mcp);
  if (SERVER_NAME in servers) {
    changes.push({
      component: "mcp",
      kind: "remove",
      path: p.mcp,
      before: mcpFile.raw,
      after: editJson(mcpFile, [{ path: ["mcpServers", SERVER_NAME], value: undefined }]),
      description: `Remove the "${SERVER_NAME}" MCP server from user scope.`,
      viaCommand: ["claude", "mcp", "remove", "--scope", "user", SERVER_NAME],
    });
  }

  const setFile = await loadJson(p.settings);
  const hooks = hooksObject(setFile.value, p.settings);
  const next: JsonObject = { ...hooks };
  const edits: JsonEdit[] = [];
  for (const e of ALL_HOOK_EVENTS) {
    const groups = groupsOf(hooks, e);
    const stripped = stripOurHooks(groups);
    if (sameJson(groups, stripped)) continue;
    if (stripped.length > 0) next[e] = stripped;
    else delete next[e];
    edits.push({ path: ["hooks", e], value: stripped.length > 0 ? stripped : undefined });
  }
  if (edits.length > 0) {
    // Dropping the last event takes the empty `hooks` object with it.
    if (Object.keys(next).length === 0) edits.push({ path: ["hooks"], value: undefined });
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.settings,
      before: setFile.raw,
      after: editJson(setFile, edits),
      description:
        "Remove the Conveno SessionStart, UserPromptSubmit, Stop and PermissionRequest hooks and the listener.",
    });
  }
  return changes;
}

/** `stop_hook_active` from the Stop input: Claude Code is already continuing because of a Stop hook. */
const stopHookActive = (input: unknown): boolean =>
  isObject(input) && input.stop_hook_active === true;

/**
 * Never throws: any failure means "deliver nothing this time".
 *
 * - SessionStart: waiting messages as `additionalContext`.
 * - UserPromptSubmit: the turn starts (the session is busy), waiting messages as `additionalContext`.
 * - Stop: in auto mode with messages waiting, `decision: "block"` with the framed messages as
 *   `reason`, so Claude continues with them. When `stop_hook_active` is set (Claude is already
 *   continuing because of a Stop hook) it never blocks; it only records that the turn ended, and the
 *   listener armed on this Stop wakes the session with what waits, as a new turn.
 * - Listen: the background listener (`asyncRewake`). Waits for work and exits 2 with the framed
 *   messages on stderr, which wakes Claude even when the session is idle. Exit 0, silent, when it
 *   stops for any other reason, and at once in `claude -p` (`CLAUDE_CODE_ENTRYPOINT=sdk-cli`).
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  switch (event) {
    case "SessionStart":
    case "UserPromptSubmit": {
      // Recording the CLI session id runs beside the delivery, so it adds no round trip.
      const [additionalContext] = await Promise.all([
        event === "SessionStart" ? pendingHookContext(ctx) : startTurnContext(ctx),
        recordCliInfo(ctx, input),
      ]);
      if (additionalContext === null) return EMPTY;
      const stdout = JSON.stringify({
        hookSpecificOutput: { hookEventName: event, additionalContext },
      });
      return { stdout, exitCode: 0 };
    }
    case "Stop": {
      const reason = await endTurnContinuation(ctx, { allowContinue: !stopHookActive(input) });
      if (reason === null) return EMPTY;
      return { stdout: JSON.stringify({ decision: "block", reason }), exitCode: 0 };
    }
    case PERMISSION_EVENT:
      return permissionHook(input, ctx);
    case LISTEN_EVENT: {
      // `claude -p` waits for its background hooks before it exits, so a listener there keeps a
      // one-shot run (a pair receiver, `conveno spawn --headless`) alive until its timeout. A
      // one-shot run has no idle state to wake, so it does not listen.
      if (process.env.CLAUDE_CODE_ENTRYPOINT === "sdk-cli") return EMPTY;
      const text = await waitForWork(ctx, { maxMs: LISTEN_MAX_MS });
      return text === null ? EMPTY : { stdout: "", stderr: text, exitCode: 2 };
    }
    default:
      return EMPTY;
  }
}

/** Is our PermissionRequest hook in settings.json. */
async function permissionHookInstalled(env: AdapterEnv): Promise<boolean> {
  const file = await loadJson(paths(env).settings);
  const hooks = isObject(file.value.hooks) ? file.value.hooks : {};
  return groupsOf(hooks, PERMISSION_EVENT).some(
    (g) =>
      isObject(g) &&
      Array.isArray(g.hooks) &&
      g.hooks.some((h) => isObject(h) && isOurHookCommand(h.command)),
  );
}

const delivery = (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true });

export const claudeAdapter: Adapter = {
  cli: "claude",
  displayName: "Claude Code",
  deliveryTier: "next_turn",
  detect,
  plan,
  uninstallPlan,
  hook,
  permissionHookInstalled,
  listenEvents: [LISTEN_EVENT],
  delivery,
  transcript: claudeTranscript,
};

export default claudeAdapter;

export { claudeTranscript } from "./transcript.js";
