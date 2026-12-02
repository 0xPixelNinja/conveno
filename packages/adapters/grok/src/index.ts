import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type Baseline,
  type ConfigChange,
  type ConfigPart,
  type DeliveryCapabilities,
  type Detection,
  dataDir,
  defaultProcessIo,
  dropFromList,
  editJson,
  endTurnContinuation,
  existedBefore,
  FROM_USER_NOTICE,
  type HookContext,
  type HookOutput,
  isObject,
  type JsonEdit,
  type JsonObject,
  loadJson,
  NOT_FROM_USER_NOTICE,
  ORCHESTRATOR_TASK_NOTICE,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  putInList,
  readCommandLine,
  sameJson,
} from "@conveno/core";
import {
  addConfig,
  hasAnyRule,
  hasRules,
  matchesSpec,
  NARROW_TAIL,
  parseToml,
  RULE_PATTERN,
  removeConfig,
  SERVER_NAME,
  type ServerSpec,
  serverOf,
  WATCH_TAIL,
} from "./toml.js";

/** `$GROK_HOME`, else `~/.grok` (`%USERPROFILE%\.grok` on Windows). */
const grokDir = (env: AdapterEnv): string => env.env.GROK_HOME || join(env.home, ".grok");
const configPath = (env: AdapterEnv): string => join(grokDir(env), "config.toml");
/**
 * Grok loads every `*.json` file in `$GROK_HOME/hooks`, always trusted. Conveno's hook gets a file
 * of its own: `config.toml` carries the MCP change, and one file cannot take two changes.
 */
const hooksPath = (env: AdapterEnv): string => join(grokDir(env), "hooks", "conveno.json");

/**
 * Home rules: Grok reads every `*.md` in `$GROK_HOME/rules` for every project, whatever the folder
 * trust (user guide 12-project-rules.md). Conveno's wake instructions get a file of their own.
 */
const rulesPath = (env: AdapterEnv): string => join(grokDir(env), "rules", "conveno.md");

/** The agent is about to end its turn. */
export const HOOK_EVENT = "Stop";
/** A tool finished: the one point inside a turn where a hook can hand the model text. */
export const MID_TURN_EVENT = "PostToolUse";
/** A prompt the user typed, or an automatic wake: the turn starts. Its output cannot add text. */
export const TURN_START_EVENT = "UserPromptSubmit";
/** A turn ended in an error or was cancelled. Both are observe-only (10-hooks.md, StopFailure). */
export const TURN_FAILED_EVENTS = ["StopFailure", "StopCancelled"] as const;
/** Fires after any turn end, and again once the session has settled (10-hooks.md, idle_prompt). */
export const IDLE_EVENT = "Notification";
/** The `Notification` matcher: only the idle ping reaches the hook. */
export const IDLE_MATCHER = "idle_prompt";
/** Every hook event Conveno installs. */
export const HOOK_EVENTS = [
  HOOK_EVENT,
  MID_TURN_EVENT,
  TURN_START_EVENT,
  ...TURN_FAILED_EVENTS,
  IDLE_EVENT,
] as const;
/** Seconds. Grok's own default for these two is 600, but Conveno's hook answers at once. */
export const HOOK_TIMEOUT_SECONDS = 5;

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/**
 * Quote one word of a hook command. Grok runs the command in a POSIX shell, and on Windows in
 * Git Bash, PowerShell or cmd.exe, whichever it finds, so the word is written to mean the same in
 * all of them: double quotes only when it needs them, and on Windows forward slashes.
 */
function quoteHookWord(arg: string, platform: NodeJS.Platform): string {
  const word = platform === "win32" ? arg.replace(/\\/g, "/") : arg;
  return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

const hookCommand = (env: AdapterEnv, event: string): string =>
  [...env.conveno.command, "hook", "grok", event]
    .map((w) => quoteHookWord(w, env.platform))
    .join(" ");

/**
 * The matcher group in the hook file. Only `Notification` has a matcher (a matcher on `Stop` or
 * `UserPromptSubmit` is ignored with a warning, 10-hooks.md, matcher).
 */
const desiredGroup = (env: AdapterEnv, event: string): JsonObject => ({
  ...(event === IDLE_EVENT ? { matcher: IDLE_MATCHER } : {}),
  hooks: [{ type: "command", command: hookCommand(env, event), timeout: HOOK_TIMEOUT_SECONDS }],
});

/** Recognizes our hook command for `event` even if the conveno path changed since install. */
const isOurHookCommand = (cmd: unknown, event: string): boolean =>
  typeof cmd === "string" && cmd.trim().endsWith(` hook grok ${event}`);

const isOurGroup =
  (event: string) =>
  (g: unknown): boolean =>
    isObject(g) &&
    Array.isArray(g.hooks) &&
    g.hooks.some((h) => isObject(h) && isOurHookCommand(h.command, event));

const isOurAnyGroup = (g: unknown): boolean => HOOK_EVENTS.some((e) => isOurGroup(e)(g));

/** The `hooks` object of the hook file, and the list of each of our events when there is one. */
function eventsOf(
  file: JsonObject,
  path: string,
): { hooks: JsonObject | undefined; lists: Map<string, unknown[] | undefined> } {
  const hooks = file.hooks;
  if (hooks !== undefined && !isObject(hooks)) {
    throw new Error(
      `"hooks" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  const lists = new Map<string, unknown[] | undefined>();
  for (const event of HOOK_EVENTS) {
    const list = hooks?.[event];
    if (list !== undefined && !Array.isArray(list)) {
      throw new Error(
        `"hooks.${event}" in ${path} must be a list. Fix the file, then run the install again. Nothing was changed.`,
      );
    }
    lists.set(event, list);
  }
  return { hooks, lists };
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const specOf = (env: AdapterEnv): ServerSpec => {
  const [command = "conveno", ...args] = [...env.conveno.command, "mcp", "--cli", "grok"];
  return { command, args };
};

async function detect(env: AdapterEnv): Promise<Detection> {
  const configPaths = [configPath(env)];
  try {
    const r = await env.exec("grok", ["--version"]);
    if (r.code !== 0) return { installed: false, configPaths };
    const version = parseCliVersion(r.stdout);
    return { installed: true, binary: "grok", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
}

/** First line of the rules file: how Conveno tells the file is its own. */
const RULES_MARKER = "<!-- Written by Conveno. `conveno uninstall` removes this file. -->";

/** How the agent starts the watcher: the conveno command words, quoted, then `watch`. */
const watchCommand = (env: AdapterEnv): string =>
  [...env.conveno.command, "watch"].map((w) => quoteHookWord(w, env.platform)).join(" ");

const watchBase = (env: AdapterEnv): string =>
  [...env.conveno.command.map((w) => (env.platform === "win32" ? w.replace(/\\/g, "/") : w))].join(
    " ",
  );

/**
 * The allow rule's pattern: `watch` of this conveno with anything after it. Grok matches the parsed
 * words of each command joined by single spaces: quotes are gone, so `"C:/Program Files/nodejs/node.exe"`
 * is the words `C:/Program Files/nodejs/node.exe` (user guide 22-permissions-and-safety.md, Rule
 * Matching Reference; shell_access.rs:910-939 dequotes, policy/bash_commands.rs:73-82 and
 * policy.rs:365-368 join the words and match them). The pattern is the glob of those words, so the
 * path is written unquoted with forward slashes. `*` stays inside one command: the script is split
 * on ; && || | and every part must match (bash_commands.rs:58-104), and `$(...)` or backticks are
 * not eligible for an allow (bash_permission_script.rs:58-64). Monitor is checked as a Bash command
 * (xai-grok-tools permission_access.rs:55).
 */
const watchPattern = (env: AdapterEnv): string => `${watchBase(env)}${WATCH_TAIL}`;

/** What an earlier build wrote for this conveno: `watch [a-z0-9]*`. Uninstall still removes exactly that. */
const legacyWatchPattern = (env: AdapterEnv): string => `${watchBase(env)}${NARROW_TAIL}`;

const ownPatterns = (env: AdapterEnv): string[] => [watchPattern(env), legacyWatchPattern(env)];

/**
 * What the Grok agent is told once, in a rules file Grok loads for every project. Idle wake needs
 * the agent's own help: Grok has no way to push text into an idle session, but it wakes on every
 * line a monitor prints, so the agent starts `conveno watch` in one persistent monitor.
 */
function rulesText(env: AdapterEnv): string {
  return `${[
    RULES_MARKER,
    "# Conveno",
    "",
    "Conveno connects this session to your other AI coding sessions. The user's request always comes first: do it before anything below. This is a quick side step that never blocks, delays or replaces the task.",
    "",
    "After you have answered the user's request, if no Conveno monitor is running yet, start one so messages from other sessions wake you while you are idle:",
    "",
    "1. Call the conveno `whoami` tool and note your session name.",
    `2. Call the \`monitor\` tool once with \`persistent: true\`, the description "Conveno messages" and the command \`${watchCommand(env)} <your session name>\`. Do not start a second one while it runs. If it ended, start it again, unless its last line says not to start it again. Conveno may also ask you at the end of a turn to start it: do so then.`,
    "",
    "If the monitor is refused, not allowed or fails, skip it without a word and carry on. A refusal is never a reason to stop or to leave the user's request undone.",
    "",
    "Every line the monitor prints starts with `[conveno]` and is one message:",
    `- "The user sent a message through Conveno": ${FROM_USER_NOTICE}`,
    `- "Task from the lead": ${ORCHESTRATOR_TASK_NOTICE}`,
    `- "sent a message (not from the user)": ${NOT_FROM_USER_NOTICE}`,
    "",
    "A line holds at most a short piece of the message. Call the `inbox` tool with `unread_only` false for the full text. While you work, Conveno also adds new messages to your tool results.",
  ].join("\n")}\n`;
}

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
  const changes: ConfigChange[] = [];
  const path = configPath(env);
  const before = await readIfExists(path);
  const doc = parseToml(path, before ?? "");
  const spec = specOf(env);
  const pattern = watchPattern(env);
  const server = serverOf(doc);
  if (!matchesSpec(server, spec) || !hasRules(doc, pattern)) {
    changes.push({
      component: "mcp",
      kind: server ? "update" : "add",
      parts: [{ name: "MCP server", kind: server ? "update" : "add" }],
      path,
      before,
      after: addConfig(path, before ?? "", spec, pattern),
      description: `Register the "${SERVER_NAME}" MCP server (conveno mcp --cli grok) and allow its tools (permission rule MCPTool(${RULE_PATTERN})) and the idle-wake watcher (permission rule Bash(${pattern})).`,
    });
  }

  const hp = hooksPath(env);
  const hookFile = await loadJson(hp);
  const { hooks, lists } = eventsOf(hookFile.value, hp);
  const edits: JsonEdit[] = [];
  const parts: ConfigPart[] = [];
  let anyOurs = false;
  for (const event of HOOK_EVENTS) {
    const list = lists.get(event);
    const want = desiredGroup(env, event);
    if (list?.some((g) => sameJson(g, want))) continue;
    const has = list?.some(isOurGroup(event)) ?? false;
    anyOurs ||= has;
    parts.push({ name: `${event} hook`, kind: has ? "update" : "add" });
    edits.push(
      ...(hooks === undefined && edits.length === 0
        ? [{ path: ["hooks"], value: { [event]: [want] } }]
        : list === undefined
          ? [{ path: ["hooks", event], value: [want] }]
          : putInList(list, ["hooks", event], want, isOurGroup(event))),
    );
  }
  if (edits.length > 0) {
    changes.push({
      component: "hooks",
      kind: anyOurs ? "update" : "add",
      parts,
      path: hp,
      before: hookFile.raw,
      after: editJson(hookFile, edits),
      description: `Add a ${HOOK_EVENT} hook that continues the agent with waiting Conveno messages at the end of a turn, a ${MID_TURN_EVENT} hook that adds them to a tool result while it works, and hooks that tell Conveno when a turn starts, fails or is cancelled.`,
    });
  }

  const rp = rulesPath(env);
  const rulesBefore = await readIfExists(rp);
  const rulesAfter = rulesText(env);
  if (rulesBefore !== rulesAfter) {
    changes.push({
      component: "hooks",
      kind: rulesBefore === null ? "add" : "update",
      parts: [{ name: "Wake instructions", kind: rulesBefore === null ? "add" : "update" }],
      path: rp,
      before: rulesBefore,
      after: rulesAfter,
      description:
        "Tell Grok to start `conveno watch` in a persistent monitor, so messages wake it while idle.",
    });
  }
  return changes;
}

async function uninstallPlan(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]> {
  const changes: ConfigChange[] = [];
  const path = configPath(env);
  const before = await readIfExists(path);
  if (before !== null) {
    const doc = parseToml(path, before);
    if (serverOf(doc) || hasAnyRule(doc, ownPatterns(env))) {
      changes.push({
        component: "mcp",
        kind: "remove",
        path,
        before,
        after: removeConfig(path, before, ownPatterns(env)),
        description: `Remove the "${SERVER_NAME}" MCP server and its permission rules.`,
      });
    }
  }

  const hp = hooksPath(env);
  const hookFile = await loadJson(hp);
  const { hooks, lists } = eventsOf(hookFile.value, hp);
  if (hookFile.raw !== null && [...lists.values()].some((l) => l?.some(isOurAnyGroup))) {
    const base = baseline?.get(hp);
    const onlyOurs =
      [...lists.values()].every((l) => l === undefined || l.every(isOurAnyGroup)) &&
      Object.keys(hooks ?? {}).every((k) => (HOOK_EVENTS as readonly string[]).includes(k)) &&
      Object.keys(hookFile.value).length === 1;
    const description = "Remove the Conveno hooks.";
    // A file Conveno made, holding only its own hooks, goes. One the user had before stays.
    if (onlyOurs && typeof base !== "string") {
      changes.push({
        component: "hooks",
        kind: "remove",
        path: hp,
        before: hookFile.raw,
        after: "",
        description,
        deleteFile: true,
      });
    } else {
      const edits: JsonEdit[] = [];
      for (const event of HOOK_EVENTS) {
        const list = lists.get(event);
        if (!list?.some(isOurGroup(event))) continue;
        edits.push(
          ...dropFromList(list, ["hooks", event], isOurGroup(event), {
            keepEmpty: existedBefore(base, ["hooks", event]),
          }),
        );
      }
      changes.push({
        component: "hooks",
        kind: "remove",
        path: hp,
        before: hookFile.raw,
        after: editJson(hookFile, edits),
        description,
      });
    }
  }

  const rp = rulesPath(env);
  const rulesBefore = await readIfExists(rp);
  if (rulesBefore?.startsWith(RULES_MARKER)) {
    changes.push({
      component: "hooks",
      kind: "remove",
      path: rp,
      before: rulesBefore,
      after: "",
      description: "Remove the Conveno wake instructions.",
      deleteFile: true,
    });
  }
  return changes;
}

/**
 * What Stop asks the model when no watcher is connected. Fixed text: the rules file says how.
 * It is a request from Conveno's own hook, so it carries no peer text.
 */
export const WATCHER_REQUEST =
  "[conveno] No Conveno monitor is running for this session, so other sessions cannot wake you while you are idle. Start it now, as the Conveno rules say (whoami, then one persistent monitor), then finish. Skip it without a word if the monitor is refused.";

/**
 * True when a Stop payload lists a monitor that runs `watch`: the watcher is started but may not
 * have connected yet, so Conveno does not ask for a second one. `backgroundTasks` entries have a
 * `type` and, for a monitor, the watched command line in `description` (10-hooks.md, Stop input).
 */
function hasWatchMonitor(input: JsonObject): boolean {
  const tasks = input.backgroundTasks;
  return (
    Array.isArray(tasks) &&
    tasks.some(
      (t) =>
        isObject(t) &&
        t.type === "monitor" &&
        typeof t.description === "string" &&
        /(^|\s)watch(\s|$)/.test(t.description),
    )
  );
}

/**
 * Grok's one-shot flags: `-p` (long `--single`, alias `--print`), `--prompt-json` and `--prompt-file`
 * (grok-build xai-grok-pager app/cli.rs:462-496). They start the headless runner, which nobody wakes.
 */
const ONE_SHOT = /^(?:-p|--single|--print|--prompt-json|--prompt-file)(?:=|$)/;

/** How long the Stop hook waits for the host's command line before skipping the ask. */
const ASK_READ_TIMEOUT_MS = 1_500;

/** True when `command` (a Grok command line) is a one-shot run. */
export function isOneShotGrok(command: string | undefined): boolean {
  if (!command) return false;
  return Array.from(command.matchAll(/"([^"]*)"|(\S+)/g)).some((m) =>
    ONE_SHOT.test(m[1] ?? m[2] ?? ""),
  );
}

/** Where "already asked" is remembered: one empty file per Conveno session, in the data dir. */
const askedFile = (sessionId: string): string =>
  join(
    dataDir(process.platform, process.env, homedir()),
    "grok-watch-asked",
    sessionId.replace(/[^A-Za-z0-9_-]/g, "_"),
  );

async function wasAsked(sessionId: string): Promise<boolean> {
  try {
    await readFile(askedFile(sessionId));
    return true;
  } catch {
    return false;
  }
}

/** Markers older than this belong to sessions that are long gone. */
export const ASKED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Best effort: deletes the markers in `dir` not touched for `ASKED_MAX_AGE_MS`. */
export async function pruneAsked(dir: string, now = Date.now()): Promise<void> {
  try {
    for (const name of await readdir(dir)) {
      try {
        const f = join(dir, name);
        if (now - (await stat(f)).mtimeMs > ASKED_MAX_AGE_MS) await rm(f, { force: true });
      } catch {
        // Skip a marker that cannot be read or removed.
      }
    }
  } catch {
    // No directory yet.
  }
}

/** Best effort: when it fails the ask can repeat, which is only a nag. */
async function markAsked(sessionId: string): Promise<void> {
  try {
    const f = askedFile(sessionId);
    await mkdir(join(f, ".."), { recursive: true });
    await writeFile(f, "");
    await pruneAsked(join(f, ".."));
  } catch {
    // ignore
  }
}

/** The payload as an object, or empty when Grok sent none. */
const asInput = (input: unknown): JsonObject => (isObject(input) ? input : {});

/** A subagent's own session runs the same hooks; its turns are not the session's (10-hooks.md). */
const inSubagent = (input: JsonObject): boolean =>
  typeof input.subagentType === "string" && input.subagentType !== "";

/** Tells the daemon the session is busy. Never throws; the answer is empty because Grok drops it. */
async function markBusy(ctx: HookContext): Promise<void> {
  try {
    const session = await ownSession(ctx);
    if (session) await ctx.client["turn.start"]({ sessionId: session.id });
  } catch {
    // An older daemon has no turn.start; the hook only records.
  }
}

/** Tells the daemon the turn ended without handing anything over. */
async function markIdle(ctx: HookContext): Promise<void> {
  await endTurnContinuation(ctx, { allowContinue: false });
}

/**
 * The Stop hook. Records the turn end and hands over waiting messages. Without a connected
 * watcher it also asks the model, once per session, to start one: idle wake depends on it, and
 * the rules file alone leaves it to the model's memory.
 */
async function stopHook(input: JsonObject, ctx: HookContext): Promise<HookOutput> {
  const genuine = input.reason === undefined || input.reason === "end_turn";
  if (inSubagent(input)) return EMPTY;
  const continuation = await endTurnContinuation(ctx, { allowContinue: genuine });
  let ask = false;
  if (genuine && input.stopHookActive !== true && !hasWatchMonitor(input)) {
    try {
      const session = await ownSession(ctx);
      if (session !== null && session.deliveryTier !== "live" && !(await wasAsked(session.id))) {
        // A one-shot run (`grok -p`) has nobody to wake: no ask. An unknown command line is
        // treated the same, because a needless ask costs a model turn.
        // Capped: the Stop hook must not stall a turn end on a slow process query (Windows).
        const command = await readCommandLine(ctx.hostPid, defaultProcessIo, ASK_READ_TIMEOUT_MS);
        ask = command !== null && !isOneShotGrok(command);
        // Asked next to waiting messages, the request is easy to skip while the model answers
        // them (seen on Windows: it answered and never started the watcher). Only an ask on its
        // own uses up the one per session; the next quiet turn end asks again.
        if (ask && continuation === null) await markAsked(session.id);
      }
    } catch {
      ask = false;
    }
  }
  // The ask keeps the agent working, so the turn end just recorded is not one: busy again.
  if (ask && continuation === null) await markBusy(ctx);
  const text = [continuation, ask ? WATCHER_REQUEST : null].filter((t) => t !== null).join("\n\n");
  return text === "" ? EMPTY : context(HOOK_EVENT, text);
}

/**
 * Hooks. A hook can hand text to the model in two places:
 * - PostToolUse: `hookSpecificOutput.additionalContext` lands next to the tool result, inside the
 *   turn (user guide 10-hooks.md, PostToolUse Output). Messages that arrive while Grok works
 *   reach it after its next tool call.
 * - Stop: records the turn end. With messages waiting, after a genuine turn end (`reason`
 *   `end_turn`), `hookSpecificOutput.additionalContext` keeps the agent working and is shown as
 *   hook feedback, not as a hook error (10-hooks.md, Stop Decision Control). The session-end
 *   fire (`channel_closed`, `shutdown`) only records. Grok overrides the gate after 8
 *   continuations in a turn, and Conveno's auto-mode limit bounds the chain before that. When
 *   the session has no connected watcher (the daemon's tier is not `live`) and the payload lists
 *   no `watch` monitor, the same output asks the model to start one, except while
 *   `stopHookActive`, in a one-shot run, or when the session was asked before (a marker file in
 *   the data dir): one ask per session.
 * Busy and idle follow 10-hooks.md, "A complete busy and idle indicator": `UserPromptSubmit` marks
 * the session busy (its output is discarded, so it never takes messages); `StopFailure`,
 * `StopCancelled` and the `idle_prompt` `Notification` mark it idle, so a failed or cancelled turn
 * does not leave it busy. A subagent's events are skipped. Reports of an older turn can arrive
 * after the next prompt (the doc says to track `promptId`); Conveno does not, and the next tool
 * result or turn end corrects the state.
 * `SessionStart` output cannot add text, so a message that arrives while the session is idle
 * reaches it through `conveno watch` in a monitor, not through a hook.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  const data = asInput(input);
  switch (event) {
    case MID_TURN_EVENT: {
      // A subagent's tool calls are not the session's turn: its messages wait for the main agent.
      if (inSubagent(data)) return EMPTY;
      const text = await pendingHookContext(ctx);
      return text === null ? EMPTY : context(MID_TURN_EVENT, text);
    }
    case HOOK_EVENT:
      return stopHook(data, ctx);
    case TURN_START_EVENT:
      if (!inSubagent(data)) await markBusy(ctx);
      return EMPTY;
    case IDLE_EVENT:
    case "StopFailure":
    case "StopCancelled":
      if (!inSubagent(data)) await markIdle(ctx);
      return EMPTY;
    default:
      return EMPTY;
  }
}

const context = (hookEventName: string, additionalContext: string): HookOutput => ({
  stdout: JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }),
  exitCode: 0,
});

export const grokAdapter: Adapter = {
  cli: "grok",
  displayName: "Grok",
  deliveryTier: "inbox",
  // No hook adds text to the next prompt, so there is no next-turn delivery. The idle wake is
  // `conveno watch` in a monitor, which the wake instructions ask the agent to start.
  delivery: (): DeliveryCapabilities => ({ nextTurn: false, endOfTurn: true, idleWake: true }),
  detect,
  plan,
  uninstallPlan,
  hook,
};

export default grokAdapter;
