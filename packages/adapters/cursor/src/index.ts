import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type Baseline,
  type ConfigChange,
  type DeliveryCapabilities,
  type Detection,
  dropFromList,
  editJson,
  endTurnContinuation,
  existedBefore,
  type HookContext,
  type HookOutput,
  isObject,
  type JsonEdit,
  type JsonObject,
  loadJson,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  putInList,
  sameJson,
} from "@conveno/core";

export const SERVER_NAME = "conveno";
/**
 * Hooks that can add context to the conversation: `sessionStart` for a new chat and `postToolUse`
 * after each tool call. `beforeSubmitPrompt` is not here because it can only allow or block a
 * prompt, never add to it. `stop` ends a turn and, continues with waiting messages.
 */
export const HOOK_EVENTS = ["sessionStart", "postToolUse", "stop"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
/** Seconds. Hooks run inside the agent loop, so keep this short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/** The `permissions.allow` token that lets the agent call every tool of the conveno server. */
export const MCP_PERMISSION = `Mcp(${SERVER_NAME}:*)`;

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

interface Paths {
  mcp: string;
  hooks: string;
  cliConfig: string;
}

/**
 * `mcp.json` and `hooks.json` are always read from `~/.cursor`. The CLI's own settings file moves
 * with `CURSOR_CONFIG_DIR`, or with `XDG_CONFIG_HOME` on Linux and BSD, and `CURSOR_CONFIG_DIR` wins.
 */
function paths(env: AdapterEnv): Paths {
  const dir = join(env.home, ".cursor");
  const custom = env.env.CURSOR_CONFIG_DIR;
  const xdg = env.env.XDG_CONFIG_HOME;
  const xdgApplies = env.platform !== "win32" && env.platform !== "darwin";
  const cliConfig = custom
    ? join(custom, "cli-config.json")
    : xdg && xdgApplies
      ? join(xdg, "cursor", "cli-config.json")
      : join(dir, "cli-config.json");
  return { mcp: join(dir, "mcp.json"), hooks: join(dir, "hooks.json"), cliConfig };
}

/**
 * Quote one word of a hook command. Cursor runs every hook command through a POSIX shell, on
 * Windows too (Git Bash): the bundle's `hookCommandsArePowerShell()` is `false` and the payload is
 * appended as `<command> <<'CURSOR_HOOK_EOF' ...` (cursor-agent 2026.11.22 4721.index.js,
 * `executeCommandScript`). So words get POSIX single quotes everywhere. On Windows, `\` becomes
 * `/` first: bash would read a backslash as an escape, and Windows accepts `/` in paths.
 */
function quoteWord(arg: string, platform: NodeJS.Platform): string {
  const word = platform === "win32" ? arg.replace(/\\/g, "/") : arg;
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

function hookCommand(env: AdapterEnv, event: HookEvent): string {
  return [...env.conveno.command, "hook", "cursor", event]
    .map((w) => quoteWord(w, env.platform))
    .join(" ");
}

/**
 * `stop` sets `loop_limit: null`: Cursor's own cap (5 follow-ups by default) would end the loop
 * for the conversation, and Conveno's own auto-mode limit already bounds it.
 */
const hookEntry = (env: AdapterEnv, event: HookEvent): JsonObject => ({
  command: hookCommand(env, event),
  timeout: HOOK_TIMEOUT_SECONDS,
  ...(event === "stop" ? { loop_limit: null } : {}),
});

const mcpArgs = (env: AdapterEnv): string[] => [...env.conveno.command, "mcp", "--cli", "cursor"];

const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { type: "stdio", command, args };
};

/** Recognizes our hook command even if the conveno path changed since install. */
const isOurHookCommand = (cmd: unknown): boolean =>
  typeof cmd === "string" && /(^|\s)hook cursor (sessionStart|postToolUse|stop)$/.test(cmd.trim());

const isOurEntry = (e: unknown): boolean => isObject(e) && isOurHookCommand(e.command);

function entriesOf(hooks: JsonObject, event: string): unknown[] {
  const g = hooks[event];
  return Array.isArray(g) ? g : [];
}

const hasExactHook = (hooks: JsonObject, event: string, want: JsonObject): boolean =>
  entriesOf(hooks, event).some((e) => sameJson(e, want));

function hooksObject(file: JsonObject, path: string): JsonObject {
  const h = file.hooks;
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

/** The `permissions.allow` list of cli-config.json, or undefined when it is not there. */
function allowList(config: JsonObject, path: string): unknown[] | undefined {
  const p = config.permissions;
  if (p === undefined) return undefined;
  if (!isObject(p)) {
    throw new Error(
      `"permissions" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  const a = p.allow;
  if (a === undefined) return undefined;
  if (!Array.isArray(a)) {
    throw new Error(
      `"permissions.allow" in ${path} must be an array. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return a;
}

async function detect(env: AdapterEnv): Promise<Detection> {
  const p = paths(env);
  const configPaths = [p.mcp, p.hooks, p.cliConfig];
  // `cursor-agent` is the name only this CLI uses; `agent` is the short alias and could be any tool.
  for (const binary of ["cursor-agent", "agent"]) {
    try {
      const r = await env.exec(binary, ["--version"]);
      if (r.code !== 0) continue;
      // Cursor's version is a date and a commit, such as `2026.11.22-e9042b2`.
      if (binary === "agent" && !/^\d{4}\.\d{1,2}\.\d{1,2}/.test(r.stdout.trim())) continue;
      const version = parseCliVersion(r.stdout);
      return { installed: true, binary, ...(version ? { version } : {}), configPaths };
    } catch {
      // not on PATH under this name
    }
  }
  return { installed: false, configPaths };
}

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const mcpFile = await loadJson(p.mcp);
  const servers = mcpObject(mcpFile.value, p.mcp);
  const want = desiredServer(env);
  if (!sameJson(servers[SERVER_NAME], want)) {
    changes.push({
      component: "mcp",
      kind: servers[SERVER_NAME] === undefined ? "add" : "update",
      parts: [{ name: "MCP server", kind: servers[SERVER_NAME] === undefined ? "add" : "update" }],
      path: p.mcp,
      before: mcpFile.raw,
      after: editJson(mcpFile, [{ path: ["mcpServers", SERVER_NAME], value: want }]),
      description: `Register the "${SERVER_NAME}" MCP server for the Cursor CLI (conveno mcp --cli cursor).`,
    });
  }

  const cfgFile = await loadJson(p.cliConfig);
  const allow = allowList(cfgFile.value, p.cliConfig);
  if (!allow?.includes(MCP_PERMISSION)) {
    const edits: JsonEdit[] = [];
    if (cfgFile.raw === null || cfgFile.raw.trim() === "") {
      // The smallest file the CLI's configuration page documents as valid.
      edits.push(
        { path: ["version"], value: 1 },
        { path: ["editor"], value: { vimMode: false } },
        { path: ["permissions"], value: { allow: [MCP_PERMISSION], deny: [] } },
      );
    } else if (cfgFile.value.permissions === undefined) {
      edits.push({ path: ["permissions"], value: { allow: [MCP_PERMISSION], deny: [] } });
    } else if (allow === undefined) {
      edits.push({ path: ["permissions", "allow"], value: [MCP_PERMISSION] });
    } else {
      edits.push({
        path: ["permissions", "allow", allow.length],
        value: MCP_PERMISSION,
        insert: true,
      });
    }
    changes.push({
      component: "mcp",
      kind: "add",
      parts: [{ name: "tools permission", kind: "add" }],
      path: p.cliConfig,
      before: cfgFile.raw,
      after: editJson(cfgFile, edits),
      description: `Allow the agent to call the "${SERVER_NAME}" server's tools without asking (${MCP_PERMISSION}). They only exchange messages between your own sessions.`,
    });
  }

  const hookFile = await loadJson(p.hooks);
  const hooks = hooksObject(hookFile.value, p.hooks);
  const missing = HOOK_EVENTS.filter((e) => !hasExactHook(hooks, e, hookEntry(env, e)));
  if (missing.length > 0) {
    const edits: JsonEdit[] = [];
    if (hookFile.value.version === undefined) edits.push({ path: ["version"], value: 1 });
    for (const e of missing) {
      edits.push(...putInList(hooks[e], ["hooks", e], hookEntry(env, e), isOurEntry));
    }
    const installed = HOOK_EVENTS.some((e) => entriesOf(hooks, e).some(isOurEntry));
    changes.push({
      component: "hooks",
      kind: installed ? "update" : "add",
      parts: missing.map((e) => ({
        name: `${e} hook`,
        kind: entriesOf(hooks, e).some(isOurEntry) ? "update" : "add",
      })),
      path: p.hooks,
      before: hookFile.raw,
      after: editJson(hookFile, edits),
      description: `Add ${missing.join(", ")} hooks that deliver Conveno messages to the Cursor CLI on the next turn and at the end of a turn.`,
    });
  }
  return changes;
}

async function uninstallPlan(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]> {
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
      description: `Remove the "${SERVER_NAME}" MCP server.`,
    });
  }

  const cfgFile = await loadJson(p.cliConfig);
  const allow = allowList(cfgFile.value, p.cliConfig) ?? [];
  const at = allow.flatMap((x, i) => (x === MCP_PERMISSION ? [i] : []));
  if (at.length > 0) {
    changes.push({
      component: "mcp",
      kind: "remove",
      path: p.cliConfig,
      before: cfgFile.raw,
      // From the end, so earlier indexes stay valid.
      after: editJson(
        cfgFile,
        at.reverse().map((i) => ({ path: ["permissions", "allow", i], value: undefined })),
      ),
      description: `Remove ${MCP_PERMISSION} from the allowed permissions.`,
    });
  }

  const hookFile = await loadJson(p.hooks);
  const hooks = hooksObject(hookFile.value, p.hooks);
  const next: JsonObject = { ...hooks };
  const edits: JsonEdit[] = [];
  for (const e of HOOK_EVENTS) {
    // A list the user already had, even an empty one, stays when our entry goes.
    const drops = dropFromList(hooks[e], ["hooks", e], isOurEntry, {
      keepEmpty: existedBefore(baseline?.get(p.hooks), ["hooks", e]),
    });
    if (drops.length === 0) continue;
    // A single drop at the event's own path means nothing else was under that event.
    if (drops.length === 1 && drops[0]?.path.length === 2) delete next[e];
    edits.push(...drops);
  }
  if (edits.length > 0) {
    // Dropping the last event takes the empty `hooks` object with it, unless it was already there.
    if (Object.keys(next).length === 0 && !existedBefore(baseline?.get(p.hooks), ["hooks"])) {
      edits.push({ path: ["hooks"], value: undefined });
    }
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.hooks,
      before: hookFile.raw,
      after: editJson(hookFile, edits),
      description: "Remove the Conveno sessionStart, postToolUse and stop hooks.",
    });
  }
  return changes;
}

const isHookEvent = (e: string): e is HookEvent => (HOOK_EVENTS as readonly string[]).includes(e);

/**
 * - sessionStart, postToolUse: `{ "additional_context": "<text>" }`, added to the chat's initial
 *   context or to the conversation after the tool result.
 * - stop: records the turn end. With messages waiting, after a turn that `completed`,
 *   `{ "followup_message": "<text>" }`, which Cursor submits as the next user message. An aborted
 *   or failed turn never continues. Like Codex, Cursor has no idle wake, so this also runs on a
 *   turn that was itself a follow-up; Conveno's auto-mode limit bounds the chain.
 * cursor-agent 2026.11.22 sends `completed` even after Esc and then does not submit the follow-up
 *   (7000.index.js), so `status` cannot catch every abort; see the README.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (!isHookEvent(event)) return EMPTY;
  await recordConversationId(input, ctx);
  if (event === "stop") {
    const status = isObject(input) ? input.status : undefined;
    const allowContinue = status === undefined || status === "completed";
    const followup = await endTurnContinuation(ctx, { allowContinue });
    if (followup === null) return EMPTY;
    return { stdout: JSON.stringify({ followup_message: followup }), exitCode: 0 };
  }
  const additionalContext = await pendingHookContext(ctx);
  if (additionalContext === null) return EMPTY;
  return { stdout: JSON.stringify({ additional_context: additionalContext }), exitCode: 0 };
}

/**
 * Every hook input carries `conversation_id`, stable across a chat's turns
 * (https://cursor.com/docs/hooks.md, "Input (all hooks)"). Tell the daemon, so it knows the CLI's
 * own id for the session. The lookup itself stays by process: the first hook of a new chat (`/new`
 * in the same process) holds an id the daemon has not seen, and a lookup by that id would miss.
 * Best effort; an older daemon without `session.setNative` keeps the pid lookup.
 */
async function recordConversationId(input: unknown, ctx: HookContext): Promise<void> {
  const id = isObject(input) ? input.conversation_id : undefined;
  if (typeof id !== "string" || id === "") return;
  try {
    const session = await ownSession(ctx);
    if (!session || session.nativeId === id) return;
    const call = (ctx.client as unknown as Record<string, unknown>)["session.setNative"];
    if (typeof call === "function") {
      await (call as (p: unknown) => Promise<unknown>)({ sessionId: session.id, nativeId: id });
    }
  } catch {
    // Never break the CLI.
  }
}

export const cursorAdapter: Adapter = {
  cli: "cursor",
  displayName: "Cursor CLI",
  deliveryTier: "next_turn",
  delivery: (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: false }),
  detect,
  plan,
  uninstallPlan,
  hook,
};

export default cursorAdapter;
