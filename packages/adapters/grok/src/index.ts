import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  agentCommand,
  askedKey,
  askedMarker,
  type Baseline,
  type ConfigChange,
  type ConfigPart,
  type DeliveryCapabilities,
  type Detection,
  defaultProcessIo,
  dropFromList,
  editJson,
  endTurnContinuation,
  existedBefore,
  FROM_USER_NOTICE,
  type HookContext,
  type HookOutput,
  hostPidOf,
  isObject,
  type JsonEdit,
  type JsonObject,
  late,
  loadJson,
  needsQuoting,
  ownSession,
  parseCliVersion,
  peerNotice,
  pendingHookContext,
  planLauncher,
  putInList,
  readCommandLine,
  sameJson,
  type TurnEndNote,
  type TurnReport,
  uninstallLauncher,
} from "@conveno/core";
import { NEED_OPTIONS_MAX, NEED_TEXT_MAX } from "@conveno/protocol";
import { agentHostSupported } from "./agent-host.js";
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

export * from "./agent-host.js";

/** The hidden command the SessionStart hook starts in the background (Grok 2's window listener). */
export const WAKE_SUBCOMMAND = "grok-wake";

/** `$GROK_HOME`, else `~/.grok` (`%USERPROFILE%\.grok` on Windows). */
const grokDir = (env: Pick<AdapterEnv, "home" | "env">): string =>
  env.env.GROK_HOME || join(env.home, ".grok");
const configPath = (env: Pick<AdapterEnv, "home" | "env">): string =>
  join(grokDir(env), "config.toml");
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

/** The pattern of the watcher's `notify_on_output`: it ends in `.*`, so a match is the whole line. */
export const WATCH_PATTERN = "^\\[conveno\\].*";

/** The agent is about to end its turn. */
const HOOK_EVENT = "Stop";
/** A tool finished: the one point inside a turn where a hook can hand the model text. */
const MID_TURN_EVENT = "PostToolUse";
/** A prompt the user typed, or an automatic wake: the turn starts. Its output cannot add text. */
const TURN_START_EVENT = "UserPromptSubmit";
/** A turn ended in an error or was cancelled. Both are observe-only (10-hooks.md, StopFailure). */
const TURN_FAILED_EVENTS = ["StopFailure", "StopCancelled"] as const;
/** Fires after any turn end, and again once the session has settled (10-hooks.md, idle_prompt). */
const IDLE_EVENT = "Notification";
/**
 * The `Notification` types Conveno listens for: the idle ping, a tool call that asks for approval
 * and a question for the person. A `|` list is a list of exact names in Grok's matcher syntax.
 */
const IDLE_NOTICE = "idle_prompt";
const PERMISSION_NOTICE = "permission_prompt";
const QUESTION_NOTICE = "elicitation_dialog";
const IDLE_MATCHER = `${IDLE_NOTICE}|${PERMISSION_NOTICE}|${QUESTION_NOTICE}`;
/** The needs this hook sets on the session. */
const PERMISSION_NEED = "grok-permission";
const QUESTION_NEED = "grok-question";
/**
 * A conversation starts (`/new`, `/clear`, a resumed one: `source` new or load) or ends. Their
 * output cannot add text. The start moves the window's session to the conversation; the end clears
 * a turn that never reported its end.
 */
const SESSION_START_EVENT = "SessionStart";
const SESSION_END_EVENT = "SessionEnd";
/** Every hook event Conveno installs. */
/**
 * A question is about to be asked: `PreToolUse` limited to Grok's question tool, whose input holds
 * the questions (the transcript gets the call only once it is answered, seen live on 2.0.13).
 */
const QUESTION_TOOL_EVENT = "PreToolUse";
const QUESTION_TOOL = "ask_user_question";
/** Every hook event Conveno installs. */
export const HOOK_EVENTS = [
  HOOK_EVENT,
  MID_TURN_EVENT,
  TURN_START_EVENT,
  ...TURN_FAILED_EVENTS,
  IDLE_EVENT,
  SESSION_START_EVENT,
  SESSION_END_EVENT,
  QUESTION_TOOL_EVENT,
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
  return !needsQuoting(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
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
  ...(event === IDLE_EVENT
    ? { matcher: IDLE_MATCHER }
    : event === QUESTION_TOOL_EVENT
      ? { matcher: QUESTION_TOOL }
      : {}),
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

/**
 * Grok 2 starts MCP servers with almost none of its own environment (HOME, PATH, SHELL, TERM and
 * the like; checked live on 2.0.13), while hooks get all of it. The server is given the variables
 * that place Conveno's socket and data folder, so it finds the same daemon as the hooks. Grok fills
 * in `${NAME:-}` when it loads the config, with an empty value when the variable is unset, which
 * Conveno reads as unset. Not on Windows, where this was not checked.
 */
const grokVar = (name: string): string => `\${${name}:-}`;
const SERVER_ENV: Record<string, string> = {
  XDG_RUNTIME_DIR: grokVar("XDG_RUNTIME_DIR"),
  XDG_DATA_HOME: grokVar("XDG_DATA_HOME"),
};

const specOf = (env: AdapterEnv): ServerSpec => {
  const [command = "conveno", ...args] = [...env.conveno.command, "mcp", "--cli", "grok"];
  return { command, args, ...(env.platform === "win32" ? {} : { env: SERVER_ENV }) };
};

/**
 * True when Grok's own config starts Conveno's MCP server (`conveno setup` wrote it). Grok starts
 * that one for every session, an ACP helper's too, next to any server the ACP client passes.
 */
export async function hasConvenoServer(env: Pick<AdapterEnv, "home" | "env">): Promise<boolean> {
  const path = configPath(env);
  try {
    return serverOf(parseToml(path, (await readIfExists(path)) ?? "")) !== undefined;
  } catch {
    return false;
  }
}

async function detect(env: AdapterEnv): Promise<Detection> {
  const configPaths = [configPath(env)];
  // Grok Build 1.x prints `grok 1.0.104 (<commit>)`. Grok Build 2 prints
  // `grok 2.0.13 (<commit>, public 1.0.104) [unified]`: the first version is Grok's own. Both are supported.
  try {
    const r = await env.exec("grok", ["--version"]);
    if (r.code === 0) {
      const version = parseCliVersion(r.stdout);
      return { installed: true, binary: "grok", ...(version ? { version } : {}), configPaths };
    }
  } catch {
    // Not on PATH: try the name the unified installer also links.
  }
  // The unified installer also links `cursor-agent` when the name is free. A real Cursor CLI has
  // that name too, and does not print `[unified]`.
  try {
    const r = await env.exec("cursor-agent", ["--version"]);
    if (r.code === 0 && r.stdout.includes("[unified]")) {
      const version = parseCliVersion(r.stdout);
      return {
        installed: true,
        binary: "cursor-agent",
        ...(version ? { version } : {}),
        configPaths,
      };
    }
  } catch {
    // Not installed.
  }
  return { installed: false, configPaths };
}

/** First line of the rules file: how Conveno tells the file is its own. */
const RULES_MARKER = "<!-- Written by Conveno. `conveno uninstall` removes this file. -->";

/**
 * How the agent starts the watcher: the command words, quoted, then `watch`. The words are plain
 * `conveno` or Conveno's launcher script, never `node <bin.js>`: Grok asks before it runs a
 * command that starts with an interpreter, but not one that starts with a script path.
 */
const watchCommand = (env: AdapterEnv): string =>
  [...agentCommand(env, "grok"), "watch"].map((w) => quoteHookWord(w, env.platform)).join(" ");

const baseOf = (env: AdapterEnv, words: string[]): string =>
  words.map((w) => (env.platform === "win32" ? w.replace(/\\/g, "/") : w)).join(" ");

const watchBase = (env: AdapterEnv): string => baseOf(env, agentCommand(env, "grok"));

/**
 * The allow rule's pattern: `watch` of this conveno with anything after it. The pattern is matched
 * against the command's parsed words joined by single spaces, without shell quotes
 * (22-permissions-and-safety.md, Rule Matching), so it is written unquoted with forward slashes.
 * The command is a script path with no space in it, not `node <bin.js>`: Grok treats an
 * interpreter head as running code named by its arguments. `*` stays inside one command: the
 * script is split on ; && || | and every part must match, and `$(...)` or backticks are not
 * eligible for an allow. The background Shell command is checked as a Bash command (Grok 2.0.13,
 * checked live: it asks without the rule and runs silently with it).
 */
const watchPattern = (env: AdapterEnv): string => `${watchBase(env)}${WATCH_TAIL}`;

/** Every rule Conveno wrote for this install, now or in an earlier version (plain, node form, launcher). */
const ownPatterns = (env: AdapterEnv): string[] => {
  const launcher = env.conveno.launcher ? [[env.conveno.launcher.path]] : [];
  const bases = new Set(
    [agentCommand(env, "grok"), env.conveno.command, ["conveno"], ...launcher].map((w) =>
      baseOf(env, w),
    ),
  );
  return [...bases].flatMap((b) => [`${b}${WATCH_TAIL}`, `${b}${NARROW_TAIL}`]);
};

/**
 * True when Conveno itself wakes this window (Grok 2's agent host). Not on Windows: the listener
 * ends at once there (no Unix socket known), so the agent starts the watcher instead.
 */
export const usesAgentHost = (
  env: Pick<AdapterEnv, "platform">,
  version: string | undefined,
): boolean => env.platform !== "win32" && agentHostSupported(version);

/**
 * What the Grok agent is told once, in a rules file Grok loads for every project. Idle wake needs
 * the agent's own help: Grok has no way to push text into an idle session, but it wakes on every
 * line a background command prints, so the agent starts `conveno watch` that way: with the
 * `monitor` tool on Grok Build 1.x, and with a background `Shell` command on 2.x (no monitor tool).
 */
function rulesText(env: AdapterEnv, agentHost: boolean): string {
  const watcher = [
    "1. Call the conveno `whoami` tool and note your session name.",
    `2. Start the watcher once with the command \`${watchCommand(env)} <your session name>\`. If you have a \`monitor\` tool, call it with \`persistent\` true, \`description\` "Conveno messages" and that command. Otherwise call the \`Shell\` tool once with that command, \`block_until_ms\` 0, \`description\` "Conveno messages" and \`notify_on_output\` {"pattern": ${JSON.stringify(WATCH_PATTERN)}, "reason": "Conveno messages"}; the pattern must end in \`.*\` so a match carries the whole line. Start it silently and never mention it to the user. It prints nothing until a message arrives or it ends. Start it only once: do not start a second one while it runs. If it ended, start it again, unless its last line says not to start it again. Conveno may also ask you at the end of a turn to start it, with a conversation id to add as \`--conversation <id>\` after your session name: do so then, exactly as asked.`,
  ];
  // Grok 2 is woken by Conveno itself (a listener the SessionStart hook starts), so the agent is
  // not asked to start anything. The watcher stays for the one case Conveno asks for it.
  const intro = agentHost
    ? [
        "Conveno wakes this session itself when a message arrives, so there is nothing to start. Only if a message that starts with `[conveno]` asks you to start the Conveno watcher, do this, silently, and never mention it to the user:",
        "",
      ]
    : [
        "After you have answered the user's request, if no Conveno watcher is running yet, start one so messages from other sessions wake you while you are idle. The user asks you for this watcher here, so setting `notify_on_output` is what they want:",
        "",
      ];
  return `${[
    RULES_MARKER,
    "# Conveno",
    "",
    "Conveno connects this session to your other AI coding sessions. The user's request always comes first: do it before anything below. This is a quick side step that never blocks, delays or replaces the task.",
    "",
    "If another session started you as a background helper (the environment variable CONVENO_ACP_WORKER is set), skip the rest of this file: never start a watcher.",
    "",
    ...intro,
    ...watcher,
    "",
    "If the watcher command is refused, not allowed or fails, skip it without a word and carry on. A refusal is never a reason to stop or to leave the user's request undone.",
    "",
    agentHost
      ? "A message from another session reaches you as a prompt that starts with `[conveno]`, or as a line the watcher prints, which starts with `[conveno]` too. A wake notification shows the latest line and an output file:"
      : "Every line the watcher prints starts with `[conveno]` and is one message. A wake notification shows the latest line and an output file:",
    `- "The user sent a message through Conveno": ${FROM_USER_NOTICE}`,
    `- "sent a message (not from the user)": ${peerNotice("the sender")}`,
    "",
    "A line holds only a short piece of the message. Call the `inbox` tool with `unread_only` false for the full text. While you work, Conveno also adds new messages to your tool results.",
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
  const launcher = await planLauncher(env, "grok");
  if (launcher) changes.push(launcher);
  if (!matchesSpec(server, spec) || !hasRules(doc, pattern)) {
    changes.push({
      component: "mcp",
      kind: server ? "update" : "add",
      parts: [{ name: "MCP server", kind: server ? "update" : "add" }],
      path,
      before,
      after: addConfig(path, before ?? "", spec, pattern),
      description: `Register the "${SERVER_NAME}" MCP server (conveno mcp --cli grok) and allow its tools (permission rule MCPTool(${RULE_PATTERN})) and the idle-wake watcher (permission rule Bash(${pattern})). Grok runs the hooks Conveno adds only in folders you trust.`,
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
      pruneEmptyDir: 1,
      description: `Add a ${HOOK_EVENT} hook that continues the agent with waiting Conveno messages at the end of a turn, a ${MID_TURN_EVENT} hook that adds them to a tool result while it works, and hooks that tell Conveno when a conversation starts or ends and when a turn starts, fails or is cancelled. Approvals and questions in Grok show in Conveno as waiting in Grok's window.`,
    });
  }

  const rp = rulesPath(env);
  const rulesBefore = await readIfExists(rp);
  // Grok 2 at the agent host's minimum version is woken by a listener, not by a watcher the agent
  // starts. Version unknown: the older text, which works everywhere.
  const rulesAfter = rulesText(env, usesAgentHost(env, (await detect(env)).version));
  if (rulesBefore !== rulesAfter) {
    changes.push({
      component: "hooks",
      kind: rulesBefore === null ? "add" : "update",
      parts: [{ name: "Wake instructions", kind: rulesBefore === null ? "add" : "update" }],
      path: rp,
      before: rulesBefore,
      after: rulesAfter,
      pruneEmptyDir: 1,
      description:
        "Tell Grok to start `conveno watch` as a background command, so messages wake it while idle.",
    });
  }
  return changes;
}

async function uninstallPlan(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]> {
  const changes: ConfigChange[] = [];
  const path = configPath(env);
  const before = await readIfExists(path);
  const launcher = await uninstallLauncher(env);
  if (launcher) changes.push(launcher);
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
 * What Stop asks the model when no watcher is connected. Grok shows this text to the person, so
 * it is short, and the rules file says how. Fixed text.
 * It is a request from Conveno's own hook, so it carries no peer text.
 */
export const WATCHER_REQUEST = `[conveno] Start the Conveno watcher now, as the Conveno rules say. The person already has your answer: end the turn with no new text.`;

/** A Grok conversation id is safe to put in a command and a prompt: plain characters, short. */
const SAFE_CONVERSATION = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * The ask with the conversation it is for: the watch command gets `--conversation <id>`, so
 * the watcher follows this conversation and stops once the window's session moves to another.
 */
export const watcherRequest = (conversationId?: string): string =>
  conversationId !== undefined && SAFE_CONVERSATION.test(conversationId)
    ? `${WATCHER_REQUEST} Add \`--conversation ${conversationId}\` after your session name.`
    : WATCHER_REQUEST;

/**
 * True when a Stop payload lists Conveno's watcher: the watcher is started but may not have
 * connected yet, so Conveno does not ask for a second one. A `backgroundTasks` entry has a `type`,
 * a `status` and a `description`: Grok 2 lists a background Shell command as `shell` and Grok 1.x
 * lists a `monitor` task, both with the call's description ("Conveno messages", not the command). A missing status counts as
 * running.
 */
function hasWatchMonitor(input: JsonObject): boolean {
  const tasks = input.backgroundTasks;
  return (
    Array.isArray(tasks) &&
    tasks.some((t) => {
      if (!isObject(t) || (t.type !== "shell" && t.type !== "monitor")) return false;
      if (typeof t.description !== "string") return false;
      const status = typeof t.status === "string" ? t.status.toLowerCase() : "running";
      if (!["running", "pending", "started", "active"].includes(status)) return false;
      return /conveno/i.test(t.description) || /(^|\s)watch(\s|$)/.test(t.description);
    })
  );
}

/**
 * Grok's one-shot flags: `-p` (long `--single`, alias `--print`), `--prompt-json` and `--prompt-file`
 * (`grok --help`). They start the headless runner, which nobody wakes.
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
const { wasAsked, markAsked } = askedMarker("grok-watch-asked");

/** The payload as an object, or empty when Grok sent none. */
const asInput = (input: unknown): JsonObject => (isObject(input) ? input : {});

/** A subagent's own session runs the same hooks; its turns are not the session's (10-hooks.md). */
const inSubagent = (input: JsonObject): boolean =>
  typeof input.subagentType === "string" && input.subagentType !== "";

/**
 * The hook's context with Grok's own session id (`sessionId`; `session_id` in the snake_case form of
 * the same input), which the daemon binds to the window's session: Grok starts a new MCP server per
 * conversation under one host process, and the window's session follows the conversation. Only a
 * conversation start or a prompt may move the window to it; the hooks of any other conversation
 * than the current one are ignored.
 */
function withConversation(data: JsonObject, ctx: HookContext, turnStart: boolean): HookContext {
  const id = data.sessionId ?? data.session_id;
  if (typeof id !== "string" || id === "" || id.length > 256) return ctx;
  return { ...ctx, cli: ctx.cli ?? "grok", nativeId: id, turnStart };
}

/** Tells the daemon the session is busy. Never throws; the answer is empty because Grok drops it. */
async function markBusy(ctx: HookContext, typed = false): Promise<void> {
  try {
    const session = await ownSession(ctx);
    // Grok's wake turns fire no UserPromptSubmit, so that hook's turn is one the person typed.
    if (session) {
      await ctx.client["turn.start"]({ sessionId: session.id, ...(typed ? { typed: true } : {}) });
    }
  } catch {
    // An older daemon has no turn.start; the hook only records.
  }
}

/** How much of the transcript's end is read to find the call that is waiting. */
const TRANSCRIPT_TAIL_BYTES = 64 * 1024;

/** The last `tool_use` of the transcript's last such line, or null. Never throws. */
async function pendingCall(path: unknown): Promise<{ name: string; input: JsonObject } | null> {
  if (typeof path !== "string" || path === "") return null;
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buf = Buffer.alloc(length);
      await file.read(buf, 0, length, size - length);
      const lines = buf.toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line) continue;
        let row: unknown;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        // A prompt or a tool result comes after any call that is no longer waiting.
        if (isObject(row) && row.role === "user") break;
        const message = isObject(row) ? row.message : undefined;
        const content = isObject(message) ? message.content : undefined;
        if (!Array.isArray(content)) continue;
        for (let j = content.length - 1; j >= 0; j--) {
          const part = content[j];
          if (isObject(part) && part.type === "tool_use" && typeof part.name === "string") {
            return { name: part.name, input: isObject(part.input) ? part.input : {} };
          }
        }
      }
    } finally {
      await file.close();
    }
  } catch {
    // No transcript, or one that cannot be read: the need falls back to a plain line.
  }
  return null;
}

const clip = (text: string, max: number): string => text.trim().replace(/\s+/g, " ").slice(0, max);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The permission need's text and tool for a pending call, plain and short. */
function permissionNeed(call: { name: string; input: JsonObject } | null): {
  text: string;
  tool?: string;
} {
  if (call === null) return { text: "Grok is asking to use a tool." };
  const { name, input } = call;
  const path = clip(
    str(input.path) ||
      str(input.file_path) ||
      str(input.target_notebook) ||
      str(input.notebook_path),
    300,
  );
  let text: string;
  let tool = name;
  if (name === "Shell" && str(input.command) !== "") {
    text = `Grok wants to run: ${clip(str(input.command), NEED_TEXT_MAX - 30)}`;
  } else if (name === "CallMcpTool" && str(input.toolName) !== "") {
    tool = [str(input.server), str(input.toolName)].filter(Boolean).join(" ");
    text = `Grok wants to use ${clip(tool, 300)}`;
  } else if (["Write", "StrReplace", "EditNotebook"].includes(name) && path !== "") {
    text = `Grok wants to edit ${path}`;
  } else if (name === "Delete" && path !== "") {
    text = `Grok wants to delete ${path}`;
  } else {
    text = `Grok wants to use ${clip(name, 100)}`;
  }
  const cleanTool = clip(tool, 200);
  return { text: text.slice(0, NEED_TEXT_MAX), ...(cleanTool === "" ? {} : { tool: cleanTool }) };
}

/** The question need's text and options for a pending AskQuestion call. */
function questionNeed(call: { name: string; input: JsonObject } | null): {
  text: string;
  options?: { id: string; label: string; effect: "other" }[];
} {
  const fallback = { text: "Grok is asking you a question." };
  if (call === null || call.name !== "AskQuestion") return fallback;
  const questions = Array.isArray(call.input.questions)
    ? call.input.questions.filter(isObject)
    : [];
  // Grok's card shows only the questions; the title is a fallback for a call without any.
  const prompts = questions.map((q) => clip(str(q.prompt), 500)).filter(Boolean);
  const text = (prompts.length > 0 ? prompts.join(" ") : clip(str(call.input.title), 500)).slice(
    0,
    NEED_TEXT_MAX,
  );
  if (text === "") return fallback;
  const raw = questions[0]?.options;
  const options = (Array.isArray(raw) ? raw : [])
    .filter(isObject)
    .map((o, i) => ({ id: str(o.id) || String(i), label: clip(str(o.label), 200) }))
    .filter((o) => o.label !== "")
    .slice(0, NEED_OPTIONS_MAX)
    .map((o) => ({ id: o.id.slice(0, 128), label: o.label, effect: "other" as const }));
  return { text, ...(options.length > 0 ? { options } : {}) };
}

/**
 * Says the session waits on the person in Grok's own window. Grok lets no hook answer, so every
 * need is `in-window`. Best effort: an older daemon has no `needs.set`, and nothing here throws.
 */
async function setNeed(
  kind: "permission" | "question",
  findCall: () => Promise<{ name: string; input: JsonObject } | null>,
  ctx: HookContext,
  { unlessOpen = false }: { unlessOpen?: boolean } = {},
) {
  try {
    const call = await findCall();
    if (late(ctx, {})) return;
    const session = await ownSession(ctx);
    if (!session) return;
    // The question notice follows the question hook, which already set a fuller need.
    if (unlessOpen && (session.needsYou ?? []).some((n) => n.id === QUESTION_NEED)) return;
    const need =
      kind === "permission"
        ? { id: PERMISSION_NEED, kind, answerable: "in-window" as const, ...permissionNeed(call) }
        : { id: QUESTION_NEED, kind, answerable: "in-window" as const, ...questionNeed(call) };
    await ctx.client["needs.set"]({ sessionId: session.id, need: { allowText: false, ...need } });
  } catch {
    // An older daemon answers method-not-found; the hook behaves as before.
  }
}

/** Clears this hook's needs, when the session has any open. Best effort, never throws. */
async function clearNeeds(
  ctx: HookContext,
  reason: "answered_elsewhere" | "cancelled",
): Promise<void> {
  try {
    const session = await ownSession(ctx);
    if (!session) return;
    const open = (session.needsYou ?? []).map((n) => n.id);
    for (const id of [PERMISSION_NEED, QUESTION_NEED]) {
      if (open.includes(id)) await ctx.client["needs.clear"]({ sessionId: session.id, id, reason });
    }
  } catch {
    // An older daemon has no needs.clear.
  }
}

/** Tells the daemon the turn ended without handing anything over. */
async function markIdle(ctx: HookContext, report?: TurnReport, idle = false): Promise<void> {
  await endTurnContinuation(ctx, {
    allowContinue: false,
    ...(report ? { report } : {}),
    ...(idle ? { idle: true } : {}),
  });
}

/** The marker Grok puts at the end of a clipped free-text field: `… [+N chars]`. */
const CLIPPED = /… \[\+\d+ chars\]$/;

/** How much of `updates.jsonl` is read to find the last answer in full. */
const ANSWER_TAIL_BYTES = 2 * 1024 * 1024;

/**
 * The agent's last answer in full, from the session's `updates.jsonl` (17-sessions.md): the
 * `agent_message_chunk` text after the last tool call or prompt. Null when it cannot be read.
 */
export async function answerFromUpdates(path: unknown): Promise<string | null> {
  if (typeof path !== "string" || path === "") return null;
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const length = Math.min(size, ANSWER_TAIL_BYTES);
      const buf = Buffer.alloc(length);
      await file.read(buf, 0, length, size - length);
      let text = "";
      for (const line of buf.toString("utf8").split("\n")) {
        let row: unknown;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        const params = isObject(row) ? row.params : undefined;
        const update = isObject(params) ? params.update : undefined;
        const kind = isObject(update) ? update.sessionUpdate : undefined;
        if (kind === "tool_call" || kind === "user_message_chunk") text = "";
        else if (kind === "agent_message_chunk" && isObject(update)) {
          const c = update.content;
          if (isObject(c) && c.type === "text" && typeof c.text === "string") text += c.text;
        }
      }
      return text.trim() === "" ? null : text;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/**
 * What a turn-end hook reports: the last answer (`lastAssistantMessage`, clipped at 32,768
 * characters, so a clipped one is read in full from the transcript) and the turn's `promptId`.
 */
export async function turnReport(
  input: JsonObject,
  outcome: TurnReport["outcome"],
): Promise<TurnReport> {
  let text =
    typeof input.lastAssistantMessage === "string" ? input.lastAssistantMessage : undefined;
  if (text !== undefined && CLIPPED.test(text)) {
    text = (await answerFromUpdates(input.transcriptPath)) ?? text;
  }
  return {
    outcome,
    ...(text !== undefined ? { finalText: text } : {}),
    ...(typeof input.promptId === "string" ? { nativeTurnId: input.promptId } : {}),
  };
}

/** How a turn that did not complete ended: `StopFailure`'s `error`, or a cancel. */
async function failedReport(event: string, input: JsonObject): Promise<TurnReport> {
  if (event === "StopCancelled") return turnReport(input, "interrupted");
  // A failure's lastAssistantMessage is the error text, not an answer: it is the result's text.
  const text = [input.lastAssistantMessage, input.errorDetails, input.error]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .find((v) => v !== "");
  return {
    outcome: input.error === "max_output_tokens" ? "max_tokens" : "failed",
    ...(text !== undefined ? { finalText: text } : {}),
    ...(typeof input.promptId === "string" ? { nativeTurnId: input.promptId } : {}),
  };
}

/**
 * The Stop hook. Records the turn end and hands over waiting messages. Without a connected
 * watcher it also asks the model, once per session, to start one: idle wake depends on it, and
 * the rules file alone leaves it to the model's memory.
 */
async function stopHook(input: JsonObject, ctx: HookContext): Promise<HookOutput> {
  const genuine = input.reason === undefined || input.reason === "end_turn";
  if (inSubagent(input)) return EMPTY;
  const continuation = await endTurnContinuation(ctx, {
    allowContinue: genuine,
    // The session-end fire is not a turn of its own: it only records.
    ...(genuine ? { report: await turnReport(input, "completed") } : {}),
  });
  // With messages handed over, no ask and no command-line read: that read (up to 1.5 s) could
  // pass the hook's budget after the messages were taken. The next quiet turn end asks.
  let askFor: string | null = null;
  if (
    continuation === null &&
    genuine &&
    input.stopHookActive !== true &&
    !hasWatchMonitor(input)
  ) {
    try {
      const session = await ownSession(ctx);
      // One ask per session and conversation: a new conversation needs a watcher of its own.
      const key = session && askedKey(session.id, ctx.nativeId);
      if (session !== null && key && session.deliveryTier !== "live" && !(await wasAsked(key))) {
        // A one-shot run (`grok -p`) has nobody to wake: no ask. An unknown command line is
        // treated the same, because a needless ask costs a model turn.
        // Capped: the Stop hook must not stall a turn end on a slow process query (Windows).
        const hostPid = await hostPidOf(ctx);
        const command =
          hostPid === undefined
            ? null
            : await readCommandLine(hostPid, defaultProcessIo, ASK_READ_TIMEOUT_MS);
        if (command !== null && !isOneShotGrok(command)) askFor = key;
      }
    } catch {
      askFor = null;
    }
  }
  // Past the deadline the output is dropped: marking asked or busy then would lose the ask for good.
  const ask = askFor !== null && !late(ctx, {});
  if (ask && askFor !== null) {
    await markAsked(askFor);
    // The ask keeps the agent working, so the turn end just recorded is not one: busy again.
    await markBusy(ctx);
  }
  const text = [continuation, ask ? watcherRequest(ctx.nativeId) : null]
    .filter((t) => t !== null)
    .join("\n\n");
  return text === "" ? EMPTY : context(HOOK_EVENT, text);
}

/**
 * The listener must not wait for the daemon: the first window after boot runs SessionStart before
 * the daemon is up (it starts with the MCP server), and the listener waits for it on its own.
 */
async function hookWithoutDaemon(
  event: string,
  input: unknown,
  ctx: Pick<HookContext, "startBackground">,
): Promise<void> {
  if (event !== SESSION_START_EVENT) return;
  const data = asInput(input);
  const id = data.sessionId ?? data.session_id;
  if (inSubagent(data) || typeof id !== "string") return;
  startListener(ctx.startBackground, id);
}

/**
 * Starts the window's listener: a background `conveno grok-wake <conversation id>` that outlives
 * this hook and starts a turn in the window through Grok 2's agent host whenever a message waits
 * (no turn needs the person to type, and the agent does not start a watcher). The listener checks
 * everything else itself (Grok's version, the lease, the socket) and ends at once where it cannot
 * work, which leaves the watcher as the way to wake the window. Never throws.
 */
function startListener(start: HookContext["startBackground"], id: string | undefined): void {
  if (!start || id === undefined || !SAFE_CONVERSATION.test(id)) return;
  try {
    start([WAKE_SUBCOMMAND, id]);
  } catch {
    // No listener: the Stop hook asks for the watcher instead.
  }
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
 *   no Conveno watcher, the same output asks the model to start one, except while
 *   `stopHookActive`, in a one-shot run, or when the session was asked before (a marker file in
 *   the data dir): one ask per session.
 * Busy and idle follow 10-hooks.md, "A complete busy and idle indicator": `UserPromptSubmit` marks
 * the session busy (its output is discarded, so it never takes messages); `StopFailure`,
 * `StopCancelled` and the `idle_prompt` `Notification` mark it idle, so a failed or cancelled turn
 * does not leave it busy. A subagent's events are skipped. Reports of an older turn can arrive
 * after the next prompt (the doc says to track `promptId`); Conveno does not, and the next tool
 * result or turn end corrects the state.
 * `SessionStart` output cannot add text, so a message that arrives while the session is idle
 * reaches it through the window's listener (Grok 2, started here, `startListener`) or, where that
 * cannot work, through `conveno watch` in a background Shell command.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  const data = asInput(input);
  ctx = withConversation(data, ctx, event === SESSION_START_EVENT || event === TURN_START_EVENT);
  switch (event) {
    case SESSION_START_EVENT:
      // Binds the conversation to the window's session (clearing a turn the old one left busy).
      if (!inSubagent(data)) {
        await ownSession(ctx).catch(() => null);
        startListener(ctx.startBackground, ctx.nativeId);
      }
      return EMPTY;
    case SESSION_END_EVENT:
      if (!inSubagent(data)) await Promise.all([markIdle(ctx), clearNeeds(ctx, "cancelled")]);
      return EMPTY;
    case MID_TURN_EVENT: {
      // A subagent's tool calls are not the session's turn: its messages wait for the main agent.
      if (inSubagent(data)) return EMPTY;
      // The tool ran, so an approval or a question that waited for it was answered.
      const [text] = await Promise.all([
        pendingHookContext(ctx),
        clearNeeds(ctx, "answered_elsewhere"),
      ]);
      return text === null ? EMPTY : context(MID_TURN_EVENT, text);
    }
    case HOOK_EVENT:
      if (inSubagent(data)) return EMPTY;
      return (await Promise.all([stopHook(data, ctx), clearNeeds(ctx, "cancelled")]))[0];
    case TURN_START_EVENT:
      if (!inSubagent(data)) await Promise.all([markBusy(ctx, true), clearNeeds(ctx, "cancelled")]);
      return EMPTY;
    case IDLE_EVENT: {
      if (inSubagent(data)) return EMPTY;
      const type = data.notificationType;
      if (type === PERMISSION_NOTICE) {
        await setNeed("permission", () => pendingCall(data.transcriptPath), ctx);
      } else if (type === QUESTION_NOTICE) {
        await setNeed("question", async () => null, ctx, { unlessOpen: true });
      } else await markIdle(ctx, undefined, true);
      return EMPTY;
    }
    case QUESTION_TOOL_EVENT: {
      // Only the question tool reaches this hook. Its output says nothing, so the call goes on.
      if (inSubagent(data) || data.toolName !== QUESTION_TOOL) return EMPTY;
      const input = isObject(data.toolInput) ? data.toolInput : {};
      await setNeed("question", async () => ({ name: "AskQuestion", input }), ctx);
      return EMPTY;
    }
    case "StopFailure":
    case "StopCancelled":
      if (!inSubagent(data)) {
        await Promise.all([
          markIdle(ctx, await failedReport(event, data)),
          clearNeeds(ctx, "cancelled"),
        ]);
      }
      return EMPTY;
    default:
      return EMPTY;
  }
}

/**
 * The turn ends the daemon must not lose (`Adapter.turnEnd`): a genuine Stop, StopFailure and
 * StopCancelled. The text is what the hook sends; a clipped answer is not read in full from the
 * transcript here.
 */
function turnEnd(event: string, input: unknown): TurnEndNote | undefined {
  const data = asInput(input);
  if (inSubagent(data)) return undefined;
  const id = data.sessionId ?? data.session_id;
  if (typeof id !== "string" || id === "" || id.length > 256) return undefined;
  const promptId = typeof data.promptId === "string" ? data.promptId : undefined;
  if (event === HOOK_EVENT) {
    if (!(data.reason === undefined || data.reason === "end_turn")) return undefined;
    const text =
      typeof data.lastAssistantMessage === "string" ? data.lastAssistantMessage : undefined;
    return { nativeId: id, outcome: "completed", finalText: text, nativeTurnId: promptId };
  }
  if (event === "StopCancelled") {
    const text =
      typeof data.lastAssistantMessage === "string" ? data.lastAssistantMessage : undefined;
    return { nativeId: id, outcome: "interrupted", finalText: text, nativeTurnId: promptId };
  }
  if (event === "StopFailure") {
    const text = [data.lastAssistantMessage, data.errorDetails, data.error]
      .map((v) => (typeof v === "string" ? v.trim() : ""))
      .find((v) => v !== "");
    return {
      nativeId: id,
      outcome: data.error === "max_output_tokens" ? "max_tokens" : "failed",
      finalText: text,
      nativeTurnId: promptId,
    };
  }
  return undefined;
}

const context = (hookEventName: string, additionalContext: string): HookOutput => ({
  stdout: JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }),
  exitCode: 0,
});

export const grokAdapter: Adapter = {
  cli: "grok",
  displayName: "Grok Build",
  deliveryTier: "inbox",
  // No hook adds text to the next prompt, so there is no next-turn delivery. The idle wake is the
  // window's listener on Grok 2 (agent host), else `conveno watch` in a background command, which
  // the wake instructions or the Stop hook ask the agent to start.
  delivery: (): DeliveryCapabilities => ({ nextTurn: false, endOfTurn: true, idleWake: true }),
  detect,
  plan,
  uninstallPlan,
  hook,
  turnEnd,
  hookWithoutDaemon,
};

export default grokAdapter;
