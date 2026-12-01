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
  parseCliVersion,
  pendingHookContext,
  putInList,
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
/** Every hook event Conveno installs. */
export const HOOK_EVENTS = [HOOK_EVENT, MID_TURN_EVENT] as const;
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

/** The matcher group in the hook file. Neither event is filtered, so there is no matcher. */
const desiredGroup = (env: AdapterEnv, event: string): JsonObject => ({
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
    `2. Call the \`monitor\` tool once with \`persistent: true\`, the description "Conveno messages" and the command \`${watchCommand(env)} <your session name>\`. Do not start a second one while it runs. If it ended, start it again, unless its last line says the run is one-shot: then never start it again.`,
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
      description: `Add a ${HOOK_EVENT} hook that continues the agent with waiting Conveno messages at the end of a turn, and a ${MID_TURN_EVENT} hook that adds them to a tool result while it works.`,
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
 * Hooks. A hook can hand text to the model in two places:
 * - PostToolUse: `hookSpecificOutput.additionalContext` lands next to the tool result, inside the
 *   turn (user guide 10-hooks.md, PostToolUse Output). Messages that arrive while Grok works
 *   reach it after its next tool call.
 * - Stop: records the turn end. With messages waiting, after a genuine turn end (`reason`
 *   `end_turn`), `hookSpecificOutput.additionalContext` keeps the agent working and is shown as
 *   hook feedback, not as a hook error (10-hooks.md, Stop Decision Control). The session-end
 *   fire (`channel_closed`, `shutdown`) only records. Grok overrides the gate after 8
 *   continuations in a turn, and Conveno's auto-mode limit bounds the chain before that.
 * `UserPromptSubmit` and `SessionStart` output cannot add text, so a message that arrives while
 * the session is idle reaches it through `conveno watch` in a monitor, not through a hook.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (event === MID_TURN_EVENT) {
    const text = await pendingHookContext(ctx);
    return text === null ? EMPTY : context(MID_TURN_EVENT, text);
  }
  if (event !== HOOK_EVENT) return EMPTY;
  const reason = isObject(input) ? input.reason : undefined;
  const text = await endTurnContinuation(ctx, {
    allowContinue: reason === undefined || reason === "end_turn",
  });
  return text === null ? EMPTY : context(HOOK_EVENT, text);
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
