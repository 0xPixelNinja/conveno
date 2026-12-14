import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type Baseline,
  CLAUDE_INBOX_MIN_VERSION,
  CLAUDE_PENDING_TURN_FOLDER,
  type ConfigChange,
  type ConfigPart,
  claudeInboundSetting,
  claudeInboxNote,
  compareVersions,
  type DeliveryCapabilities,
  type Detection,
  type DoctorWarning,
  dataDir,
  dataPaths,
  dropFromList,
  endTurnContinuation,
  existedBefore,
  type HookContext,
  type HookOutput,
  hostAlive,
  hostPidOf,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  pendingTurn,
  pidAlive,
  pruneIfNew,
  readAncestry,
  readCommandLine,
  readSettings,
  requeueMessages,
  startTurnContext,
  type TurnEndNote,
  type TurnReport,
  waitForWorkBatch,
} from "@conveno/core";
import { NEED_WAIT_MAX_MS, type Session } from "@conveno/protocol";
import { editJson, isObject, type JsonEdit, type JsonObject, loadJson } from "./json-file.js";
import {
  type ClaudeNeed,
  decisionFor,
  ELICITATION_NEED_ID,
  needForNotification,
  needForPermission,
  needIdFor,
  PROMPT_NEED_ID,
  SUBAGENT_NEED_PREFIX,
} from "./needs.js";

export const SERVER_NAME = "conveno";
/**
 * The permission rule that lets Claude Code call every Conveno tool without asking: a rule with
 * just a server's name covers all its tools (https://code.claude.com/docs/en/permissions, "MCP").
 */
export const PERMISSION_RULE = `mcp__${SERVER_NAME}`;
/** Claude Code events Conveno installs hooks for. */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
  "Notification",
  "Stop",
  // 2.1.335+: a turn the person (or something else) stopped. Older versions skip it with a warning.
  "Interrupt",
  // A turn that ended on an API error (rate limit, sign-in, server error). No Stop runs after it.
  "StopFailure",
  "SessionEnd",
] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
/** Seconds. Hooks run before the model turn, so keep this short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/**
 * Seconds a PermissionRequest hook may wait for an answer from Conveno's screen. Claude Code shows
 * its own dialog meanwhile, so the window can answer at any time; the hook gives up a little before
 * this and leaves the question to the window.
 */
export const PERMISSION_HOOK_TIMEOUT_SECONDS = 3600;
const PERMISSION_WAIT_MS = (PERMISSION_HOOK_TIMEOUT_SECONDS - 30) * 1000;
/** `<data dir>/<folder>` marks the conversations that have shown a need (`markNeeds`). */
const NEEDS_MARKER_FOLDER = "claude-needs";
/** Notification types Conveno shows as "needs you". */
export const NOTIFICATION_MATCHER = "permission_prompt|elicitation_dialog";
/** The background listener's `conveno hook claude <arg>`. It is armed on SessionStart and Stop. */
const LISTEN_EVENT = "Listen";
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
const LISTEN_REGISTER_WAIT_MS = 120_000;
/**
 * First wait before a listener that lost the daemon (it restarted or was stopped) tries again;
 * doubles up to a minute. The listener keeps the session wakeable instead of exiting.
 */
const LISTEN_RECONNECT_MS = 5_000;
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
const DELIVER_DEADLINE_MS = 1_200;

/** The handlers Conveno wants on each event, in order: the hook itself, then a listener where one is armed. */
const HANDLERS: Record<HookEvent, readonly string[]> = {
  SessionStart: ["SessionStart", LISTEN_EVENT],
  UserPromptSubmit: ["UserPromptSubmit"],
  PostToolUse: ["PostToolUse"],
  PostToolUseFailure: ["PostToolUseFailure"],
  PermissionRequest: ["PermissionRequest"],
  PermissionDenied: ["PermissionDenied"],
  Notification: ["Notification"],
  Stop: ["Stop", LISTEN_EVENT],
  // No Stop runs after an interrupt: the listener armed here wakes the session for what comes next.
  Interrupt: ["Interrupt", LISTEN_EVENT],
  // Like an interrupt, the session is idle after it, so the listener is armed again.
  StopFailure: ["StopFailure", LISTEN_EVENT],
  SessionEnd: ["SessionEnd"],
};
/** The `matcher` of Conveno's group on an event, where it has one. */
const MATCHERS: Partial<Record<HookEvent, string>> = { Notification: NOTIFICATION_MATCHER };

/** One group as written to settings.json: the matcher, if any, and one handler. */
const groupFor = (env: AdapterEnv, e: HookEvent, arg: string): JsonObject => ({
  ...(MATCHERS[e] ? { matcher: MATCHERS[e] } : {}),
  hooks: [handlerFor(env, arg)],
});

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
 * 2.1.139, older than the `minimum` in compat.json). On Windows `command` must be a real executable, not an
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
  if (arg === LISTEN_EVENT) {
    return { type: "command", command, args, asyncRewake: true, timeout: LISTEN_TIMEOUT_SECONDS };
  }
  const timeout =
    arg === "PermissionRequest" ? PERMISSION_HOOK_TIMEOUT_SECONDS : HOOK_TIMEOUT_SECONDS;
  return { type: "command", command, args, timeout };
}

const mcpArgs = (env: AdapterEnv): string[] => [...env.conveno.command, "mcp", "--cli", "claude"];

const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { type: "stdio", command, args, env: {} };
};

const OUR_EVENTS =
  /^(SessionStart|UserPromptSubmit|PostToolUse|PostToolUseFailure|PermissionRequest|PermissionDenied|Notification|Stop|Interrupt|StopFailure|SessionEnd|Listen)$/;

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

function hasExactHook(
  hooks: JsonObject,
  event: string,
  handler: JsonObject,
  matcher: string | undefined,
): boolean {
  return groupsOf(hooks, event).some(
    (g) =>
      isObject(g) &&
      (g.matcher === undefined || g.matcher === "" ? undefined : g.matcher) === matcher &&
      Array.isArray(g.hooks) &&
      g.hooks.some((h) => sameJson(h, handler)),
  );
}

/** Every handler Conveno wants on `event` is there, exactly. */
const eventComplete = (env: AdapterEnv, hooks: JsonObject, event: HookEvent): boolean =>
  HANDLERS[event].every((arg) => hasExactHook(hooks, event, handlerFor(env, arg), MATCHERS[event]));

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

/** The `permissions.allow` list, or undefined when there is none. */
function allowList(settings: JsonObject, path: string): unknown[] | undefined {
  const p = settings.permissions;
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
      `"permissions.allow" in ${path} must be a list. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return a;
}

/** The settings text from before the install lists the rule: it is the user's own, so it stays. */
function ruleWasThere(baseline: string | null | undefined): boolean {
  if (baseline === null || baseline === undefined) return false;
  try {
    const j: unknown = JSON.parse(baseline.charCodeAt(0) === 0xfeff ? baseline.slice(1) : baseline);
    const a = isObject(j) && isObject(j.permissions) ? j.permissions.allow : undefined;
    return Array.isArray(a) && a.includes(PERMISSION_RULE);
  } catch {
    return false;
  }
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
  const allow = allowList(setFile.value, p.settings);
  const missing = HOOK_EVENTS.filter((e) => !eventComplete(env, hooks, e));
  const needRule = !(allow?.includes(PERMISSION_RULE) ?? false);
  // Hooks and the rule share one file, so they are one change.
  if (missing.length > 0 || needRule) {
    const next: JsonObject = { ...hooks };
    const edits: JsonEdit[] = [];
    for (const e of missing) {
      next[e] = [
        ...stripOurHooks(groupsOf(hooks, e)),
        ...HANDLERS[e].map((arg) => groupFor(env, e, arg)),
      ];
      edits.push({ path: ["hooks", e], value: next[e] });
    }
    if (needRule) {
      if (setFile.value.permissions === undefined) {
        edits.push({ path: ["permissions"], value: { allow: [PERMISSION_RULE] } });
      } else if (allow === undefined) {
        edits.push({ path: ["permissions", "allow"], value: [PERMISSION_RULE] });
      } else {
        edits.push({
          path: ["permissions", "allow", allow.length],
          value: PERMISSION_RULE,
          insert: true,
        });
      }
    }
    const installed = HOOK_EVENTS.some((e) =>
      groupsOf(hooks, e).some(
        (g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.some(isOurHook),
      ),
    );
    const parts: ConfigPart[] = missing.map((e) => ({
      name: hookPartName(e),
      kind: groupsOf(hooks, e).some(hasOurHandler) ? "update" : "add",
    }));
    if (needRule) parts.push({ name: "permissions", kind: "add" });
    changes.push({
      component: "hooks",
      kind: installed ? "update" : "add",
      parts,
      path: p.settings,
      before: setFile.raw,
      after: editJson(setFile, edits),
      ...pruneIfNew(p.settings),
      description: [
        missing.length > 0
          ? `Add Conveno's ${listed(missing)} hooks to Claude Code. They deliver messages at the next prompt, after a tool call, at the end of a turn, or by waking an idle session through a background listener, and show on Conveno's screen when Claude is waiting for you.`
          : undefined,
        needRule
          ? `Allow Claude to call Conveno's tools (${PERMISSION_RULE}) without asking. They message your other sessions and can start helpers.`
          : undefined,
      ]
        .filter((d) => d !== undefined)
        .join(" "),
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
    // Ours was the only server: the empty `mcpServers` goes too, unless it was there before.
    const onlyOurs =
      Object.keys(servers).length === 1 && !existedBefore(baseline?.get(p.mcp), ["mcpServers"]);
    changes.push({
      component: "mcp",
      kind: "remove",
      path: p.mcp,
      before: mcpFile.raw,
      after: editJson(mcpFile, [
        { path: onlyOurs ? ["mcpServers"] : ["mcpServers", SERVER_NAME], value: undefined },
      ]),
      description: `Remove the "${SERVER_NAME}" MCP server from user scope.`,
      viaCommand: ["claude", "mcp", "remove", "--scope", "user", SERVER_NAME],
    });
  }

  const setFile = await loadJson(p.settings);
  const hooks = hooksObject(setFile.value, p.settings);
  const next: JsonObject = { ...hooks };
  const edits: JsonEdit[] = [];
  const before = baseline?.get(p.settings);
  for (const e of HOOK_EVENTS) {
    const groups = groupsOf(hooks, e);
    const stripped = stripOurHooks(groups);
    if (sameJson(groups, stripped)) continue;
    // An event left empty goes, unless it was there (empty) before the install.
    const value = stripped.length > 0 || existedBefore(before, ["hooks", e]) ? stripped : undefined;
    if (value !== undefined) next[e] = value;
    else delete next[e];
    edits.push({ path: ["hooks", e], value });
  }
  const dropsHooks = edits.length > 0;
  // Dropping the last event takes the empty `hooks` object with it, unless it was there before.
  if (dropsHooks && Object.keys(next).length === 0 && !existedBefore(before, ["hooks"])) {
    edits.push({ path: ["hooks"], value: undefined });
  }
  // Only the exact rule Conveno adds, and not one the user had before the install.
  const drops = ruleWasThere(before)
    ? []
    : dropFromList(
        allowList(setFile.value, p.settings),
        ["permissions", "allow"],
        (r) => r === PERMISSION_RULE,
        { keepEmpty: existedBefore(before, ["permissions", "allow"]) },
      );
  if (drops.length > 0) {
    // The rule was the only thing in the list: the list goes, and `permissions` with it when it held nothing else.
    const alone = drops.length === 1 && drops[0]?.path.length === 2;
    const only =
      Object.keys(setFile.value.permissions as JsonObject).length === 1 &&
      !existedBefore(before, ["permissions"]);
    edits.push(...(alone && only ? [{ path: ["permissions"], value: undefined }] : drops));
  }
  if (edits.length > 0) {
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.settings,
      before: setFile.raw,
      after: editJson(setFile, edits),
      description: [
        dropsHooks ? "Remove Conveno's Claude Code hooks and the listener." : undefined,
        drops.length > 0 ? `Remove the ${PERMISSION_RULE} permission.` : undefined,
      ]
        .filter((d) => d !== undefined)
        .join(" "),
    });
  }
  return changes;
}

/** `stop_hook_active` from the Stop input: Claude Code is already continuing because of a Stop hook. */
const stopHookActive = (input: unknown): boolean =>
  isObject(input) && input.stop_hook_active === true;

/**
 * What the Stop hook knows about the turn: the last assistant message (2.1.47+) and the prompt's
 * id (2.1.196+), which every event of one prompt shares.
 */
function stopReport(input: unknown): TurnReport {
  const text = isObject(input) ? input.last_assistant_message : undefined;
  const id = isObject(input) ? input.prompt_id : undefined;
  return {
    outcome: "completed",
    ...(typeof text === "string" ? { finalText: text } : {}),
    ...(typeof id === "string" ? { nativeTurnId: id } : {}),
  };
}

/**
 * What the StopFailure hook knows: `error` is a short code (`rate_limit`, `authentication_failed`,
 * `billing_error`, `invalid_request`, `server_error`, `max_output_tokens`, `unknown`),
 * `last_assistant_message` the error text Claude Code showed, `error_details` the raw API message.
 * The turn failed, and the error text is its result.
 */
function failureReport(input: unknown): TurnReport {
  const o = isObject(input) ? input : {};
  const pick = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  const text = pick(o.last_assistant_message) ?? pick(o.error_details) ?? pick(o.error);
  const id = o.prompt_id;
  return {
    outcome: o.error === "max_output_tokens" ? "max_tokens" : "failed",
    ...(text !== undefined ? { finalText: text } : {}),
    ...(typeof id === "string" ? { nativeTurnId: id } : {}),
  };
}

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
 * The hook's context with Claude Code's own session id, which the daemon binds to the window's
 * session (`session.bind`): `/clear`, `--resume` and `--continue` give a new id to the same window,
 * and the window's session follows it. `turnStart` says whether this event may move the window to
 * the id (a session start or a prompt); any other event of a session that is not the window's
 * current one is ignored.
 */
function withSessionId(ctx: HookContext, input: unknown, turnStart: boolean): HookContext {
  const nativeId = claudeSessionId(input);
  if (nativeId === undefined || ctx.nativeId !== undefined) return ctx;
  return { ...ctx, cli: ctx.cli ?? "claude", nativeId, turnStart };
}

/** `source` of a SessionStart input: startup, resume, clear, compact or fork. */
const startSource = (input: unknown): string | undefined =>
  isObject(input) && typeof input.source === "string" ? input.source : undefined;

/** The notes of turns that started before their session registered (`pendingTurn`). */
const pendingTurns = () =>
  pendingTurn(dataDir(process.platform, process.env, homedir()), CLAUDE_PENDING_TURN_FOLDER);

/**
 * No Claude Code session is online yet: a prompt that comes now (Claude Code started with one)
 * leaves its note, so the MCP server starts the turn when it registers.
 */
async function hookWithoutSession(event: string, input: unknown): Promise<void> {
  if (event !== "UserPromptSubmit") return;
  const id = claudeSessionId(input);
  if (id !== undefined) await pendingTurns().mark(id);
}

/** The note folder the MCP server writes (`claudeInboxNote`). */
const inboxNote = () => claudeInboxNote(dataDir(process.platform, process.env, homedir()));

/**
 * The listener's session once it is registered (the MCP server registers it, sometimes a moment
 * after the hook starts), or null when it never registers or Claude Code exits first.
 */
async function registeredSession(ctx: HookContext): Promise<Session | null> {
  const until = Date.now() + LISTEN_REGISTER_WAIT_MS;
  for (;;) {
    const session = await ownSession(ctx).catch(() => null);
    if (session) return session;
    if (Date.now() >= until || !(await hostAlive(ctx))) return null;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Conveno's MCP server wakes this session through Claude Code's inbox, so this listener must not
 * listen: the daemon keeps one listener per session, and the newest replaces the other. It arms the
 * server's note instead, which lets the server start waking the session. `token` marks this arm. The server leaves its note
 * before it registers the session, so this is asked only once the session is registered.
 */
function armInbox(token: string, isAlive = pidAlive): boolean {
  const socket = process.env.CLAUDE_CODE_MESSAGING_SOCKET?.trim();
  if (!socket) return false;
  const note = inboxNote();
  if (!note.active(socket, isAlive)) return false;
  note.arm(socket, token);
  return true;
}

/**
 * Tell an MCP server that wakes this session through the inbox that a turn started, so it knows its
 * post was not held back by Claude Code (`crossSessionInbound`).
 */
function noteTurn(isAlive = pidAlive): void {
  const socket = process.env.CLAUDE_CODE_MESSAGING_SOCKET?.trim();
  if (!socket) return;
  const note = inboxNote();
  if (note.active(socket, isAlive)) note.turnStarted(socket);
}

/** Milliseconds between looks at whether the MCP server still wakes the session through the inbox. */
const INBOX_WATCH_MS = 1_000;

/**
 * The MCP server wakes this session through the inbox, so the listener stands by. It stops waiting
 * when the server gives the inbox up (Claude Code holds or drops its posts, or they keep failing),
 * and the listener then wakes the session itself. False when Claude Code exited first.
 */
async function inboxGivenUp(ctx: HookContext, token: string, isAlive = pidAlive): Promise<boolean> {
  const socket = process.env.CLAUDE_CODE_MESSAGING_SOCKET?.trim();
  if (!socket) return true;
  const note = inboxNote();
  for (;;) {
    await new Promise((r) => setTimeout(r, INBOX_WATCH_MS));
    // A newer listener (the next Stop) stands by in this one's place.
    const newest = note.armToken(socket);
    if (newest !== undefined && newest !== token) return false;
    if (note.active(socket, isAlive)) {
      // The server claimed its note again (it restarted) and that cleared the arm: arm it again
      // with this listener's token, or its waker waits for an arm that never comes.
      if (newest === undefined) note.arm(socket, token);
      continue;
    }
    return await hostAlive(ctx);
  }
}

const STREAM_INPUT_FLAG = /--input-format(?:=|\s+)["']?stream-json\b/;

/**
 * Whether Claude Code was started with `--input-format stream-json`. Its hook rule (see `Listen`)
 * runs an `asyncRewake` hook in the background for such a run even when it is not interactive.
 * Looks at the host process and the hook's parent, then at every ancestor.
 */
async function hostStreamsInput(ctx: HookContext): Promise<boolean> {
  const read = ctx.readCommandLine ?? readCommandLine;
  const pids = new Set<number>();
  const host = await hostPidOf(ctx).catch(() => undefined);
  if (host !== undefined) pids.add(host);
  if (ctx.ppid !== undefined) pids.add(ctx.ppid);
  for (const pid of pids) {
    const line = await read(pid).catch(() => null);
    if (line !== null && STREAM_INPUT_FLAG.test(line)) return true;
  }
  if (ctx.readCommandLine) return false;
  const ancestry = await readAncestry().catch(() => undefined);
  return (ancestry?.entries ?? []).some(
    (e) => e.command !== undefined && STREAM_INPUT_FLAG.test(e.command),
  );
}

/** A turn that ended no longer waits for its session to register. */
async function clearPendingTurn(input: unknown): Promise<void> {
  const id = claudeSessionId(input);
  if (id !== undefined) await pendingTurns().clear(id);
}

/**
 * Whether a listener armed by this SessionStart may listen. A window that has just started is
 * woken before its first prompt unless the user turned that off (`wakeBeforeFirstPrompt: false`)
 * and no session started it. Every other start (resume, clear, compact, fork) and every Stop
 * listens.
 */
async function mayListen(ctx: HookContext, input: unknown): Promise<boolean> {
  if (!isObject(input) || input.hook_event_name !== "SessionStart") return true;
  if (startSource(input) !== "startup") return true;
  try {
    const settings = readSettings(
      dataPaths(process.platform, dataDir(process.platform, process.env, homedir())).settings,
    );
    if (settings.wakeBeforeFirstPrompt !== false) return true;
  } catch {
    // Unreadable settings count as the default: on.
    return true;
  }
  // A session another session started is not left waiting for a first prompt. Its session may register
  // a moment after this hook starts.
  for (let i = 0; i < 20; i++) {
    const session = await ownSession(ctx).catch(() => null);
    if (session) return session.spawned;
    if (!(await hostAlive(ctx))) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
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
      return contextOutput(event, await pendingHookContext(withSessionId(ctx, input, true), opts));
    case "UserPromptSubmit": {
      noteTurn();
      const own = withSessionId(ctx, input, true);
      const id = own.nativeId;
      // A prompt can come before the MCP server registered (Claude Code started with a prompt):
      // the server starts the turn when it registers, so the window shows busy.
      const onNoSession = async () => {
        if (id !== undefined) await pendingTurns().mark(id);
      };
      const out = contextOutput(event, await startTurnContext(own, { ...opts, onNoSession }));
      // A new prompt: nothing from before it still waits on the person.
      await clearNeeds(ctx, input, "turn", "cancelled");
      return out;
    }
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionDenied": {
      // The call went ahead (answered in the window) or was turned down: its need is over. This
      // also runs inside a subagent, whose calls ask for permission too.
      await clearNeeds(
        ctx,
        input,
        toolNeedIds(input),
        event === "PermissionDenied" ? "cancelled" : "answered_elsewhere",
      );
      if (event !== "PostToolUse" || inSubagent(input)) return EMPTY;
      return contextOutput(event, await pendingHookContext(withSessionId(ctx, input, false), opts));
    }
    case "PermissionRequest":
      return await permissionRequest(input, ctx);
    case "Notification":
      await notificationNeed(input, ctx);
      return EMPTY;
    case "Stop": {
      await clearPendingTurn(input);
      await clearNeeds(ctx, input, "turn", "cancelled");
      const reason = await endTurnContinuation(withSessionId(ctx, input, false), {
        ...opts,
        allowContinue: !stopHookActive(input),
        report: stopReport(input),
      });
      return contextOutput(event, reason);
    }
    case "Interrupt": {
      // Esc (or a permission denial, a rewind) ends the turn without a Stop: the session is idle,
      // and a task's result says the turn was interrupted, with what it wrote so far.
      await clearPendingTurn(input);
      await clearNeeds(ctx, input, "turn", "cancelled");
      await endTurnContinuation(withSessionId(ctx, input, false), {
        ...opts,
        allowContinue: false,
        report: { ...stopReport(input), outcome: "interrupted" },
      });
      return EMPTY;
    }
    case "StopFailure": {
      // The API refused or failed the turn: no Stop follows. The session is idle, and a task's
      // result says it failed, with the error.
      if (inSubagent(input)) return EMPTY;
      await clearPendingTurn(input);
      await clearNeeds(ctx, input, "turn", "cancelled");
      await endTurnContinuation(withSessionId(ctx, input, false), {
        ...opts,
        allowContinue: false,
        report: failureReport(input),
      });
      return EMPTY;
    }
    case "SessionEnd":
      await clearPendingTurn(input);
      await clearNeeds(ctx, input, "all", "cancelled");
      // The conversation ended (exit, /clear, resume into another): a turn that never reported its
      // end must not leave the window busy. Records the end only; nothing is handed over.
      await endTurnContinuation(withSessionId(ctx, input, false), { allowContinue: false });
      return EMPTY;
    case LISTEN_EVENT: {
      // Claude Code runs an `asyncRewake` hook in the background only in an interactive session or
      // one with streamed input; otherwise it runs in the foreground (2.1.332 bundle:
      // `lj(e,n){return(e.async===!0||e.asyncRewake===!0&&(!ge()||HRn()))&&n!==!0}`, `ge()` is
      // "not interactive", `HRn()` "has streaming input"). A listener there would hold the run up
      // until its timeout, and a one-shot run has no idle state to wake, so it does not listen.
      // The hook input carries no sign of `-p`, so the entrypoint Claude Code exports is the check.
      const entry = process.env.CLAUDE_CODE_ENTRYPOINT;
      // A run with streamed input (`claude remote-control` starts its sessions that way) runs the
      // hook in the background and has idle states to wake, so it listens like an interactive one.
      if (
        entry !== undefined &&
        NON_INTERACTIVE_ENTRYPOINTS.has(entry) &&
        !(await hostStreamsInput(ctx))
      ) {
        return EMPTY;
      }
      // The Listen armed by a SessionStart may move the window to its conversation, like the hook.
      const armedByStart = isObject(input) && input.hook_event_name === "SessionStart";
      const own = withSessionId(ctx, input, armedByStart);
      if (!(await mayListen(own, input))) return EMPTY;
      const session = await registeredSession(own);
      if (!session) return EMPTY;
      // The host pid as the MCP server found it. A process walk this hook made before the session
      // registered (the first window after a restart) found no session and keeps that answer for
      // the hook's life, which would leave the listener unable to see Claude Code exit.
      // Only while that pid is alive: a session left from before a restart names a dead one.
      const known = session.hostPid;
      const listen =
        known === undefined || (own.isAlive !== undefined && !own.isAlive(known))
          ? own
          : { ...own, hostPid: known };
      const token = randomBytes(8).toString("hex");
      if (armInbox(token) && !(await inboxGivenUp(listen, token))) return EMPTY;
      const r = await waitForWorkBatch(listen, {
        maxMs: LISTEN_MAX_MS,
        registerWaitMs: LISTEN_REGISTER_WAIT_MS,
        reconnectMs: LISTEN_RECONNECT_MS,
        maxChars: WAKE_MAX_CHARS,
      });
      if (r === null) return EMPTY;
      // Claude Code exited while the batch was on its way: nothing would show it. Put it back.
      if (!(await hostAlive(listen))) {
        await requeueMessages(ctx.client, r.sessionId, r.batch.messages);
        return EMPTY;
      }
      return { stdout: "", stderr: `${WAKE_LEAD}\n\n${r.batch.text}`, exitCode: 2 };
    }
    default:
      return EMPTY;
  }
}

/**
 * The turn ends the daemon must not lose (`Adapter.turnEnd`): Stop, Interrupt and StopFailure,
 * with the same report their hooks send.
 */
function turnEnd(event: string, input: unknown): TurnEndNote | undefined {
  if (event !== "Stop" && event !== "Interrupt" && event !== "StopFailure") return undefined;
  if (event === "StopFailure" && inSubagent(input)) return undefined;
  const nativeId = claudeSessionId(input);
  if (nativeId === undefined) return undefined;
  const report =
    event === "Stop"
      ? stopReport(input)
      : event === "Interrupt"
        ? { ...stopReport(input), outcome: "interrupted" as const }
        : failureReport(input);
  return { nativeId, ...report };
}

/** The needs a tool event can end: its own call's, and the window-only ones set by notifications. */
function toolNeedIds(input: unknown): string[] {
  const ids = [PROMPT_NEED_ID, ELICITATION_NEED_ID];
  if (isObject(input) && typeof input.tool_name === "string") {
    ids.unshift(needIdFor(input.tool_name, input.tool_input, inSubagent(input)));
  }
  return ids;
}

/**
 * "This conversation has shown a need": one empty file per Claude Code conversation in
 * `<data dir>/claude-needs`, left by the hooks that set needs. The hooks that clear them run on
 * every tool call and turn, so they ask the daemon only while the file is there.
 */
function needsMarker(input: unknown): string | undefined {
  const id = claudeSessionId(input);
  if (id === undefined) return undefined;
  return join(
    dataDir(process.platform, process.env, homedir()),
    NEEDS_MARKER_FOLDER,
    id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128),
  );
}

function markNeeds(input: unknown): void {
  const f = needsMarker(input);
  if (f === undefined) return;
  try {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, "");
  } catch {
    // ignore
  }
}

/**
 * Clear this session's needs (`all`; `turn`, all but a subagent's; or the listed ids that are
 * open). Only asks the daemon when this conversation has shown one. Never throws: an older daemon
 * has no needs at all.
 */
async function clearNeeds(
  ctx: HookContext,
  input: unknown,
  ids: readonly string[] | "all" | "turn",
  reason: "answered_elsewhere" | "expired" | "cancelled",
): Promise<void> {
  const marker = needsMarker(input);
  if (marker === undefined || !existsSync(marker)) return;
  const done = () => rmSync(marker, { force: true });
  try {
    const session = await ownSession(withSessionId(ctx, input, false));
    const open = session?.needsYou ?? [];
    if (!session || open.length === 0) return done();
    if (ids === "all") {
      await ctx.client["needs.clear"]({ sessionId: session.id, reason });
      return done();
    }
    // A background subagent's prompt can outlive the turn: it stays, and so does the marker.
    const gone = open.filter((n) =>
      ids === "turn" ? !n.id.startsWith(SUBAGENT_NEED_PREFIX) : ids.includes(n.id),
    );
    for (const n of gone) {
      await ctx.client["needs.clear"]({ sessionId: session.id, id: n.id, reason });
    }
    if (gone.length === open.length) done();
  } catch {
    // ignore
  }
}

const needParams = (need: ClaudeNeed, expiresAt?: string) => ({
  id: need.id,
  kind: need.kind,
  text: need.text,
  ...(need.options ? { options: need.options } : {}),
  ...(need.allowText ? { allowText: true } : {}),
  ...(need.tool ? { tool: need.tool } : {}),
  answerable: need.answerable,
  ...(expiresAt ? { expiresAt } : {}),
});

/** The hook runs in a non-interactive run (`claude -p`, the Agent SDK, an ACP helper). */
const nonInteractive = (): boolean => {
  const entry = process.env.CLAUDE_CODE_ENTRYPOINT;
  return entry !== undefined && NON_INTERACTIVE_ENTRYPOINTS.has(entry);
};

/**
 * Claude Code ends a waiting PermissionRequest hook when the person turns the request down in the
 * window (checked in 2.1.337), and at the hook's timeout. The need must not stay answerable then:
 * `cleanup` runs, and the process exits. Returns the function that removes the handlers.
 */
function onEndSignal(cleanup: () => Promise<unknown>): () => void {
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const handler = () => {
    setTimeout(() => process.exit(0), 1_500).unref();
    void cleanup()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  for (const s of signals) process.once(s, handler);
  return () => {
    for (const s of signals) process.off(s, handler);
  };
}

/**
 * PermissionRequest: Claude Code asks the person, and its dialog is on screen. Show the need on
 * Conveno's screen and wait for an answer there; the window can answer at any time, which ends the
 * need (PostToolUse) and this wait. No answer in time: the need stays as one only the window can
 * answer, and the hook says nothing, so Claude Code's own dialog decides. Not in a run with no
 * person at a window (an ACP helper's host asks Conveno itself).
 */
async function permissionRequest(
  input: unknown,
  ctx: HookContext,
  waitMs = PERMISSION_WAIT_MS,
): Promise<HookOutput> {
  if (nonInteractive()) return EMPTY;
  const need = needForPermission(input);
  if (!need) return EMPTY;
  let shown: string | undefined;
  let stopOnSignal: (() => void) | undefined;
  try {
    const session = await ownSession(withSessionId(ctx, input, false));
    if (!session) return EMPTY;
    const sessionId = session.id;
    const until = Date.now() + waitMs;
    const here = need.answerable === "here";
    await ctx.client["needs.set"]({
      sessionId,
      need: needParams(need, here ? new Date(until).toISOString() : undefined),
    });
    markNeeds(input);
    if (!here) return EMPTY;
    shown = sessionId;
    stopOnSignal = onEndSignal(() =>
      ctx.client["needs.clear"]({ sessionId, id: need.id, reason: "cancelled" }),
    );
    for (;;) {
      const left = until - Date.now();
      if (left <= 0) break;
      const r = await ctx.client["needs.wait"]({
        sessionId,
        id: need.id,
        timeoutMs: Math.min(left, NEED_WAIT_MAX_MS),
        // A killed hook (no signal on Windows) must not leave its need behind.
        endsWithConn: true,
      });
      if (r.outcome === "cleared") return EMPTY;
      if (r.outcome === "answered" && r.answer) {
        const decision = decisionFor(input, need, r.answer);
        if (!decision) return EMPTY;
        return {
          stdout: JSON.stringify({
            hookSpecificOutput: { hookEventName: "PermissionRequest", decision },
          }),
          exitCode: 0,
        };
      }
    }
  } catch {
    // An older daemon (no needs) or a lost connection: the window's dialog decides.
  } finally {
    stopOnSignal?.();
  }
  // Out of time, or the wait failed: the window still asks, so the need stays, answerable there
  // only.
  if (shown !== undefined) {
    await ctx.client["needs.set"]({
      sessionId: shown,
      need: needParams({ ...need, answerable: "in-window", allowText: false }),
    }).catch(() => undefined);
    // A new prompt meanwhile may have cleared needs and removed the marker: the next Stop must
    // still clear this one.
    markNeeds(input);
  }
  return EMPTY;
}

/**
 * Notification: a prompt has waited in the window for a while. A permission prompt shows on
 * Conveno's screen already when its PermissionRequest hook ran; this covers the prompts that have
 * none (a sandboxed command's network request) and MCP elicitation forms, which only the window
 * can answer.
 */
async function notificationNeed(input: unknown, ctx: HookContext): Promise<void> {
  const need = needForNotification(input);
  if (!need) return;
  try {
    const session = await ownSession(withSessionId(ctx, input, false));
    if (!session) return;
    // The PermissionRequest hook already shows its own permission or question, and Claude Code
    // fires permission_prompt for that same dialog (a question included): one need is enough.
    const fromPermissionHook = (n: { id: string }) =>
      n.id !== PROMPT_NEED_ID && n.id !== ELICITATION_NEED_ID;
    if (need.kind === "permission" && session.needsYou?.some(fromPermissionHook)) return;
    await ctx.client["needs.set"]({ sessionId: session.id, need: needParams(need) });
    markNeeds(input);
  } catch {
    // ignore
  }
}

const delivery = (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true });

/** The installed version is new enough for the inbox; an unknown version counts as new enough. */
const inboxVersionOk = (version: string | undefined): boolean => {
  const cmp =
    version === undefined ? undefined : compareVersions(version, CLAUDE_INBOX_MIN_VERSION);
  return cmp === undefined || cmp >= 0;
};

const inboundFor = (env: AdapterEnv) =>
  claudeInboundSetting({ platform: env.platform, home: env.home, env: env.env, cwd: env.cwd });

/** `conveno doctor`'s note for Claude Code: how idle sessions are woken. */
async function wakeNote(env: AdapterEnv, d: Detection): Promise<string | undefined> {
  if (!inboxVersionOk(d.version)) {
    return `wakes idle sessions with a hook (${CLAUDE_INBOX_MIN_VERSION} or newer uses its inbox)`;
  }
  return inboxDeliversFor(env)
    ? "wakes idle sessions through its inbox"
    : "wakes idle sessions with a hook";
}

const inboxDeliversFor = (env: AdapterEnv): boolean => {
  const v = inboundFor(env).value;
  return v === undefined || v === "accept";
};

/** `conveno doctor` warns when Claude Code keeps Conveno's messages from Claude. */
async function doctorWarnings(env: AdapterEnv): Promise<DoctorWarning[]> {
  const d = await detect(env);
  if (!d.installed) return [];
  const warnings: DoctorWarning[] = [];
  const entry = env.env.CLAUDE_CODE_ENTRYPOINT;
  if (entry !== undefined && NON_INTERACTIVE_ENTRYPOINTS.has(entry)) {
    const unset =
      env.platform === "win32"
        ? "Remove-Item Env:CLAUDE_CODE_ENTRYPOINT"
        : "unset CLAUDE_CODE_ENTRYPOINT";
    warnings.push({
      what: `This terminal has CLAUDE_CODE_ENTRYPOINT set to ${entry}, which another Claude Code left behind. A Claude Code started here skips Conveno's hooks.`,
      fix: `Run ${unset}, or open a new terminal, then start Claude Code again.`,
      why: "Claude Code treats the window as a one-off run, so Conveno does not wake it or show its questions.",
    });
  }
  if (!inboxVersionOk(d.version)) return warnings;
  const s = inboundFor(env);
  if (s.value !== "hold" && s.value !== "refuse") return warnings;
  const where = s.source ?? "your Claude Code settings";
  const what = s.invalid
    ? `Claude Code holds messages from your other sessions because crossSessionInbound in ${where} has a value it does not know.`
    : s.value === "hold"
      ? `Claude Code holds messages from your other sessions (crossSessionInbound is "hold" in ${where}).`
      : `Claude Code drops messages from your other sessions (crossSessionInbound is "refuse" in ${where}).`;
  warnings.push({
    what,
    fix: `Remove crossSessionInbound from ${where} if you want Conveno to wake idle sessions through Claude Code's inbox.`,
    why: "Until then Conveno wakes idle Claude Code sessions with its background hook, which works the same but stops after 8 quick wakes in a row.",
  });
  return warnings;
}

export const claudeAdapter: Adapter = {
  cli: "claude",
  displayName: "Claude Code",
  deliveryTier: "next_turn",
  detect,
  plan,
  uninstallPlan,
  hook,
  turnEnd,
  hookWithoutSession,
  listenEvents: [LISTEN_EVENT],
  waitEvents: ["PermissionRequest"],
  delivery,
  wakeNote,
  doctorWarnings,
};

export default claudeAdapter;
