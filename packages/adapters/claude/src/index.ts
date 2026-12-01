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
  requeueMessages,
  startTurnContext,
  waitForWorkBatch,
} from "@conveno/core";
import { editJson, isObject, type JsonEdit, type JsonObject, loadJson } from "./json-file.js";

export const SERVER_NAME = "conveno";
/** Claude Code events Conveno installs hooks for. */
export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
/** Older versions also installed a PermissionRequest hook; uninstall still removes it. */
const LEGACY_HOOK_EVENTS = ["PermissionRequest"] as const;
/** Seconds. Hooks run before the model turn, so keep this short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/** The background listener's `conveno hook claude <arg>`. It is armed on SessionStart and Stop. */
export const LISTEN_EVENT = "Listen";
/**
 * Seconds. Claude Code kills a hook at its `timeout` (SIGTERM, exit 143, which wakes nothing) and
 * does not cap the value for a local command hook (checked in Claude Code 2.1.332: the schema is
 * `timeout: positive().optional()` and the runner arms `setTimeout(timeout * 1000)`). An idle
 * session must stay wakeable for as long as it is open, so one armed listener waits 20 days. That
 * stays under the largest timer delay (2^31 - 1 ms, about 24.8 days); a longer one fires at once.
 * Every SessionStart and Stop arms a fresh listener, which replaces the old.
 */
export const LISTEN_TIMEOUT_SECONDS = 20 * 24 * 3600;
/** The listener gives up on its own a few minutes before Claude Code's timeout, so it exits 0 instead of being killed. */
export const LISTEN_MAX_MS = (LISTEN_TIMEOUT_SECONDS - 300) * 1000;
/**
 * A listener armed on SessionStart can start before Claude Code's MCP server registered the
 * session. It looks for its session this long before it gives up.
 */
export const LISTEN_REGISTER_WAIT_MS = 120_000;
/**
 * First wait before a listener that lost the daemon (it restarted or was stopped) tries again;
 * doubles up to a minute. The listener keeps the session wakeable instead of exiting.
 */
export const LISTEN_RECONNECT_MS = 5_000;
/**
 * `CLAUDE_CODE_ENTRYPOINT` values of a non-interactive run: `claude -p` sets `sdk-cli`, the Agent
 * SDKs `sdk-ts` and `sdk-py`. Claude Code's own check for an SDK entrypoint is this set (2.1.332
 * bundle: `e==="sdk-ts"||e==="sdk-py"||e==="sdk-cli"`; `claude -p` turns `cli` into `sdk-cli`).
 */
const NON_INTERACTIVE_ENTRYPOINTS: ReadonlySet<string> = new Set(["sdk-cli", "sdk-ts", "sdk-py"]);
/**
 * Claude Code shows the stderr of a waking hook after its own "Stop hook blocking error from
 * command" prefix. This first line tells the model what the text is.
 */
export const WAKE_LEAD =
  "Conveno messages for this session follow. This is not an error and no hook failed: Claude Code labels every wake from a background hook this way.";

/**
 * Characters a hook prints at most. Claude Code caps a hook's `additionalContext` and plain stdout
 * at 10,000 characters; past that it saves the text to a file and shows Claude a 2,000-character
 * preview without asking it to read the rest (docs, hooks: "capped at 10,000 characters"). Kept
 * under the cap with room to spare; messages past it stay queued for the next delivery.
 */
export const OUTPUT_MAX_CHARS = 9_000;
/** The listener's framed batch, after `WAKE_LEAD` and a blank line, within `OUTPUT_MAX_CHARS`. */
const WAKE_MAX_CHARS = OUTPUT_MAX_CHARS - WAKE_LEAD.length - 2;
/**
 * Milliseconds from the start of a hook by which it must have its messages: `conveno hook` gives up
 * after 2 s, counted from before it connected and found the host, and a hook that has given up
 * prints nothing. Messages the daemon hands over later are put back to queued.
 */
export const DELIVER_DEADLINE_MS = 1_200;

/** The handlers Conveno wants on each event, in order: the hook itself, then a listener where one is armed. */
const HANDLERS: Record<HookEvent, readonly string[]> = {
  SessionStart: ["SessionStart", LISTEN_EVENT],
  UserPromptSubmit: ["UserPromptSubmit"],
  PostToolUse: ["PostToolUse"],
  Stop: ["Stop", LISTEN_EVENT],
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
 * The program and arguments of one hook, in exec form: Claude Code spawns `command` with `args` and
 * no shell, so nothing is quoted and Git Bash, PowerShell and `sh` read it alike
 * (https://code.claude.com/docs/en/hooks, "Exec form and shell form"; `args` since Claude Code
 * 2.1.139, older than the 2.1.332 minimum). On Windows `command` must be a real executable, not an
 * npm `.cmd` shim, so a bare `conveno` there becomes `node <conveno's script>`, the pattern the
 * docs give for npm tools.
 */
function hookProgram(env: AdapterEnv, event: string): { command: string; args: string[] } {
  let [command = "conveno", ...rest] = env.conveno.command;
  if (env.platform === "win32" && rest.length === 0 && env.conveno.bin) {
    command = "node";
    rest = [env.conveno.bin];
  }
  return { command, args: [...rest, "hook", "claude", event] };
}

/** One hook handler as written to settings.json. The listener runs in the background (`asyncRewake`). */
function handlerFor(env: AdapterEnv, arg: string): JsonObject {
  const { command, args } = hookProgram(env, arg);
  return arg === LISTEN_EVENT
    ? { type: "command", command, args, asyncRewake: true, timeout: LISTEN_TIMEOUT_SECONDS }
    : { type: "command", command, args, timeout: HOOK_TIMEOUT_SECONDS };
}

const mcpArgs = (env: AdapterEnv): string[] => [...env.conveno.command, "mcp", "--cli", "claude"];

const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { type: "stdio", command, args, env: {} };
};

const OUR_EVENTS = /^(SessionStart|UserPromptSubmit|PostToolUse|Stop|Listen|PermissionRequest)$/;

/**
 * Recognizes our hook handler even if the conveno path changed since install: exec form (`args`
 * ending in `hook claude <event>`) or the shell form older versions wrote.
 */
function isOurHook(h: unknown): boolean {
  if (!isObject(h)) return false;
  if (Array.isArray(h.args)) {
    const [a, b, c] = h.args.slice(-3);
    return a === "hook" && b === "claude" && typeof c === "string" && OUR_EVENTS.test(c);
  }
  const m = typeof h.command === "string" && /(?:^|\s)hook claude (\S+)$/.exec(h.command.trim());
  return m ? OUR_EVENTS.test(m[1] ?? "") : false;
}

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
  HANDLERS[e].includes(LISTEN_EVENT) ? `${e} hook and listener` : `${e} hook`;

const hasOurHandler = (g: unknown): boolean =>
  isObject(g) && Array.isArray(g.hooks) && g.hooks.some(isOurHook);

/** Drop our hook handlers (and groups left empty by that). */
function stripOurHooks(groups: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const g of groups) {
    if (!isObject(g) || !Array.isArray(g.hooks)) {
      out.push(g);
      continue;
    }
    const kept = g.hooks.filter((h) => !isOurHook(h));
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
  const missing = HOOK_EVENTS.filter((e) => !eventComplete(env, hooks, e));
  if (missing.length > 0) {
    const next: JsonObject = { ...hooks };
    for (const e of missing) {
      next[e] = [
        ...stripOurHooks(groupsOf(hooks, e)),
        ...HANDLERS[e].map((arg) => ({ hooks: [handlerFor(env, arg)] })),
      ];
    }
    const installed = [...HOOK_EVENTS, ...LEGACY_HOOK_EVENTS].some((e) =>
      groupsOf(hooks, e).some(
        (g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.some(isOurHook),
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
      description: `Add Conveno's ${listed(missing)} hooks to Claude Code. They deliver messages at the next prompt, after a tool call, at the end of a turn, or by waking an idle session through a background listener.`,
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
  for (const e of [...HOOK_EVENTS, ...LEGACY_HOOK_EVENTS]) {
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
        "Remove the Conveno SessionStart, UserPromptSubmit, PostToolUse and Stop hooks and the listener.",
    });
  }
  return changes;
}

/** `stop_hook_active` from the Stop input: Claude Code is already continuing because of a Stop hook. */
const stopHookActive = (input: unknown): boolean =>
  isObject(input) && input.stop_hook_active === true;

/** `agent_id` is in a hook's input only when it fires inside a subagent (docs, "Common input fields"). */
const inSubagent = (input: unknown): boolean =>
  isObject(input) && typeof input.agent_id === "string" && input.agent_id !== "";

const contextOutput = (event: string, additionalContext: string | null): HookOutput =>
  additionalContext === null
    ? EMPTY
    : {
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }),
        exitCode: 0,
      };

/**
 * Claude Code's id for this session: `CLAUDE_CODE_SESSION_ID`, which hook processes get and which
 * matches the input's `session_id` (docs, env-vars); the input field when the variable is missing.
 */
function claudeSessionId(input: unknown): string | undefined {
  const env = process.env.CLAUDE_CODE_SESSION_ID;
  if (env) return env;
  return isObject(input) && typeof input.session_id === "string" && input.session_id !== ""
    ? input.session_id
    : undefined;
}

/**
 * Finds the session by Claude Code's own session id where the daemon knows it, with the host pid as
 * the fallback. The MCP server records the id it was started with, but that id is not the hooks'
 * after `/clear`, and after `--continue` or `--resume` without an id it can be the startup one
 * (docs, `CLAUDE_CODE_SESSION_ID`). So on a miss the hook looks the session up by pid and, when that
 * finds this host's Claude session, records the hooks' id on it, so later hooks match it directly.
 * Never throws: on any failure the pid lookup of the helpers applies.
 */
async function withSessionId(ctx: HookContext, input: unknown): Promise<HookContext> {
  const nativeId = claudeSessionId(input);
  if (nativeId === undefined || ctx.nativeId !== undefined) return ctx;
  try {
    const { client, hostPid: pid } = ctx;
    const byId = await client["session.byHost"]({ pid, nativeId });
    if (byId.session) return { ...ctx, nativeId };
    const byPid = await client["session.byHost"]({ pid });
    if (byPid.session?.cli !== "claude") return ctx;
    await client["session.setNative"]({ sessionId: byPid.session.id, nativeId });
    return { ...ctx, nativeId };
  } catch {
    return ctx;
  }
}

/**
 * Never throws: any failure means "deliver nothing this time". What a hook prints stays within
 * `OUTPUT_MAX_CHARS`, and messages handed over after `DELIVER_DEADLINE_MS` go back to queued.
 *
 * - SessionStart: waiting messages as `additionalContext`.
 * - UserPromptSubmit: the turn starts (the session is busy), waiting messages as `additionalContext`.
 * - PostToolUse: mid-turn, waiting messages as `additionalContext`, which Claude Code puts next to
 *   the tool result. Not inside a subagent, whose context the main conversation does not see.
 * - Stop: with messages waiting, `hookSpecificOutput.additionalContext` with the framed messages,
 *   so Claude continues with them, shown as hook feedback rather than a hook error. When
 *   `stop_hook_active` is set (Claude is already continuing because of a Stop hook) it never
 *   continues; it only records that the turn ended, and the listener armed on this Stop wakes the
 *   session with what waits, as a new turn.
 * - Listen: the background listener (`asyncRewake`). Waits for its session to register, then for
 *   work, and exits 2 with the framed messages on stderr (after `WAKE_LEAD`), which wakes Claude
 *   even when the session is idle. A lost daemon connection is retried, so a daemon restart does
 *   not leave the session unwakeable. Exit 0, silent, when it stops for any other reason, and at
 *   once in a non-interactive run (`NON_INTERACTIVE_ENTRYPOINTS`). A batch taken just as Claude
 *   Code exited is requeued.
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  const opts = { maxChars: OUTPUT_MAX_CHARS, deadline: Date.now() + DELIVER_DEADLINE_MS };
  switch (event) {
    case "SessionStart":
      return contextOutput(event, await pendingHookContext(await withSessionId(ctx, input), opts));
    case "UserPromptSubmit":
      return contextOutput(event, await startTurnContext(await withSessionId(ctx, input), opts));
    case "PostToolUse":
      if (inSubagent(input)) return EMPTY;
      return contextOutput(event, await pendingHookContext(await withSessionId(ctx, input), opts));
    case "Stop": {
      const reason = await endTurnContinuation(await withSessionId(ctx, input), {
        ...opts,
        allowContinue: !stopHookActive(input),
      });
      return contextOutput(event, reason);
    }
    case LISTEN_EVENT: {
      // Claude Code runs an `asyncRewake` hook in the background only in an interactive session or
      // one with streamed input; otherwise it runs in the foreground (2.1.332 bundle:
      // `lj(e,n){return(e.async===!0||e.asyncRewake===!0&&(!ge()||HRn()))&&n!==!0}`, `ge()` is
      // "not interactive", `HRn()` "has streaming input"). A listener there would hold the run up
      // until its timeout, and a one-shot run has no idle state to wake, so it does not listen.
      // The hook input carries no sign of `-p`, so the entrypoint Claude Code exports is the check.
      const entry = process.env.CLAUDE_CODE_ENTRYPOINT;
      if (entry !== undefined && NON_INTERACTIVE_ENTRYPOINTS.has(entry)) return EMPTY;
      const own = await withSessionId(ctx, input);
      const r = await waitForWorkBatch(own, {
        maxMs: LISTEN_MAX_MS,
        registerWaitMs: LISTEN_REGISTER_WAIT_MS,
        reconnectMs: LISTEN_RECONNECT_MS,
        maxChars: WAKE_MAX_CHARS,
      });
      if (r === null) return EMPTY;
      // Claude Code exited while the batch was on its way: nothing would show it. Put it back.
      if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) {
        await requeueMessages(ctx.client, r.sessionId, r.batch.messages);
        return EMPTY;
      }
      return { stdout: "", stderr: `${WAKE_LEAD}\n\n${r.batch.text}`, exitCode: 2 };
    }
    default:
      return EMPTY;
  }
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
  listenEvents: [LISTEN_EVENT],
  delivery,
};

export default claudeAdapter;
