import { readFile } from "node:fs/promises";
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
  parseCliVersion,
  putInList,
  sameJson,
} from "@conveno/core";
import {
  addConfig,
  hasRule,
  matchesSpec,
  parseToml,
  RULE_PATTERN,
  removeConfig,
  SERVER_NAME,
  type ServerSpec,
  serverOf,
} from "./toml.js";

/** `$GROK_HOME`, else `~/.grok` (`%USERPROFILE%\.grok` on Windows). */
const grokDir = (env: AdapterEnv): string => env.env.GROK_HOME || join(env.home, ".grok");
const configPath = (env: AdapterEnv): string => join(grokDir(env), "config.toml");
/**
 * Grok loads every `*.json` file in `$GROK_HOME/hooks`, always trusted. Conveno's hook gets a file
 * of its own: `config.toml` carries the MCP change, and one file cannot take two changes.
 */
const hooksPath = (env: AdapterEnv): string => join(grokDir(env), "hooks", "conveno.json");

/** The one hook event Conveno uses: the agent is about to end its turn. */
export const HOOK_EVENT = "Stop";
/** Seconds. Grok's own default for `Stop` is 600, but Conveno's hook answers at once. */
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

const hookCommand = (env: AdapterEnv): string =>
  [...env.conveno.command, "hook", "grok", HOOK_EVENT]
    .map((w) => quoteHookWord(w, env.platform))
    .join(" ");

/** The matcher group in the hook file. `Stop` ignores a matcher, so there is none. */
const desiredGroup = (env: AdapterEnv): JsonObject => ({
  hooks: [{ type: "command", command: hookCommand(env), timeout: HOOK_TIMEOUT_SECONDS }],
});

/** Recognizes our hook command even if the conveno path changed since install. */
const isOurHookCommand = (cmd: unknown): boolean =>
  typeof cmd === "string" && /(^|\s)hook grok Stop$/.test(cmd.trim());

const isOurGroup = (g: unknown): boolean =>
  isObject(g) &&
  Array.isArray(g.hooks) &&
  g.hooks.some((h) => isObject(h) && isOurHookCommand(h.command));

/** The `hooks` object of the hook file, and its `Stop` list when there is one. */
function stopOf(
  file: JsonObject,
  path: string,
): { hooks: JsonObject | undefined; stop: unknown[] | undefined } {
  const hooks = file.hooks;
  if (hooks !== undefined && !isObject(hooks)) {
    throw new Error(
      `"hooks" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  const stop = hooks?.[HOOK_EVENT];
  if (stop !== undefined && !Array.isArray(stop)) {
    throw new Error(
      `"hooks.${HOOK_EVENT}" in ${path} must be a list. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return { hooks, stop };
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

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
  const changes: ConfigChange[] = [];
  const path = configPath(env);
  const before = await readIfExists(path);
  const doc = parseToml(path, before ?? "");
  const spec = specOf(env);
  const server = serverOf(doc);
  if (!matchesSpec(server, spec) || !hasRule(doc)) {
    changes.push({
      component: "mcp",
      kind: server ? "update" : "add",
      parts: [{ name: "MCP server", kind: server ? "update" : "add" }],
      path,
      before,
      after: addConfig(path, before ?? "", spec),
      description: `Register the "${SERVER_NAME}" MCP server (conveno mcp --cli grok) and allow its tools (permission rule MCPTool(${RULE_PATTERN})).`,
    });
  }

  const hp = hooksPath(env);
  const hookFile = await loadJson(hp);
  const { hooks, stop } = stopOf(hookFile.value, hp);
  const want = desiredGroup(env);
  if (!stop?.some((g) => sameJson(g, want))) {
    const edits: JsonEdit[] =
      hooks === undefined
        ? [{ path: ["hooks"], value: { [HOOK_EVENT]: [want] } }]
        : putInList(stop, ["hooks", HOOK_EVENT], want, isOurGroup);
    changes.push({
      component: "hooks",
      kind: stop?.some(isOurGroup) ? "update" : "add",
      parts: [{ name: `${HOOK_EVENT} hook`, kind: stop?.some(isOurGroup) ? "update" : "add" }],
      path: hp,
      before: hookFile.raw,
      after: editJson(hookFile, edits),
      description: `Add a ${HOOK_EVENT} hook that, in auto mode, continues the agent with waiting Conveno messages at the end of a turn.`,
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
    if (serverOf(doc) || hasRule(doc)) {
      changes.push({
        component: "mcp",
        kind: "remove",
        path,
        before,
        after: removeConfig(path, before),
        description: `Remove the "${SERVER_NAME}" MCP server and its permission rule.`,
      });
    }
  }

  const hp = hooksPath(env);
  const hookFile = await loadJson(hp);
  const { hooks, stop } = stopOf(hookFile.value, hp);
  if (hookFile.raw === null || !stop?.some(isOurGroup)) return changes;
  const base = baseline?.get(hp);
  const onlyOurs =
    stop.every(isOurGroup) &&
    Object.keys(hooks ?? {}).length === 1 &&
    Object.keys(hookFile.value).length === 1;
  const description = `Remove the Conveno ${HOOK_EVENT} hook.`;
  // A file Conveno made, holding only its own hook, goes. One the user had before stays.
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
    changes.push({
      component: "hooks",
      kind: "remove",
      path: hp,
      before: hookFile.raw,
      after: editJson(
        hookFile,
        dropFromList(stop, ["hooks", HOOK_EVENT], isOurGroup, {
          keepEmpty: existedBefore(base, ["hooks", HOOK_EVENT]),
        }),
      ),
      description,
    });
  }
  return changes;
}

/**
 * Grok has no hook that can add text to the next prompt: `UserPromptSubmit` and `SessionStart`
 * output cannot inject context. Messages reach a Grok session through the `inbox` tool, and in
 * auto mode at the end of a turn:
 * - Stop: records the turn end. In auto mode with messages waiting, after a genuine turn end
 *   (`reason` `end_turn`), `{"decision":"block","reason":"<text>"}`, which Grok feeds to the model
 *   as a user message and runs another round. The session-end fire (`channel_closed`, `shutdown`)
 *   only records. Grok has no idle wake, so this also runs while `stopHookActive` is set; Grok
 *   overrides the hook after 8 continuations in a turn, and Conveno's auto-mode limit bounds the
 *   chain before that.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (event !== HOOK_EVENT) return EMPTY;
  const reason = isObject(input) ? input.reason : undefined;
  const text = await endTurnContinuation(ctx, {
    allowContinue: reason === undefined || reason === "end_turn",
  });
  if (text === null) return EMPTY;
  return { stdout: JSON.stringify({ decision: "block", reason: text }), exitCode: 0 };
}

export const grokAdapter: Adapter = {
  cli: "grok",
  displayName: "Grok",
  deliveryTier: "inbox",
  // No hook adds text to the next prompt, so there is no next-turn delivery.
  delivery: (): DeliveryCapabilities => ({ nextTurn: false, endOfTurn: true, idleWake: false }),
  detect,
  plan,
  uninstallPlan,
  hook,
};

export default grokAdapter;
