import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  agentCommand,
  askedMarker,
  type Baseline,
  type ConfigChange,
  type ConfigPart,
  compareVersions,
  type DeliveryCapabilities,
  type Detection,
  dataDir,
  dropFromList,
  editJson,
  endTurnContinuation,
  existedBefore,
  type HookContext,
  type HookOutput,
  isObject,
  type JsonEdit,
  type JsonObject,
  late,
  loadJson,
  needsQuoting,
  type OptionalSetup,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  planLauncher,
  sameJson,
  type TurnReport,
  uninstallLauncher,
} from "@conveno/core";
import {
  NEED_OPTIONS_MAX,
  NEED_TEXT_MAX,
  NEED_WAIT_MAX_MS,
  type NeedAnswer,
  type Session,
} from "@conveno/protocol";

export const SERVER_NAME = "conveno";
/** The name of our entry in hooks.json. Antigravity keys hooks by an arbitrary name. */
const HOOK_NAME = "conveno";
/**
 * SessionStart fires when a conversation starts; PreInvocation before every model call; Stop when
 * the agent loop is about to stop, where a waiting message continues it.
 */
export const HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
/**
 * Tool hooks, for the agent's question card (`ask_question`). Unlike the three above, their list
 * holds matcher groups (`[{ "matcher": ..., "hooks": [handler] }]`): agy ignores a flat handler
 * under them (checked live, agy 1.5.25).
 */
export const TOOL_HOOK_EVENTS = ["PreToolUse", "PostToolUse"] as const;
type ToolHookEvent = (typeof TOOL_HOOK_EVENTS)[number];
const ALL_HOOK_EVENTS = [...HOOK_EVENTS, ...TOOL_HOOK_EVENTS] as const;
/** The tool the tool hooks are for. */
export const QUESTION_TOOL = "ask_question";
/** Seconds. `PreToolUse` may wait for an answer from Conveno's screen, so it gets more time. */
export const QUESTION_HOOK_TIMEOUT_SECONDS = 150;
/** The hook's own budget (ms): under the 150 s above, so the process ends by itself. */
const QUESTION_HOOK_BUDGET_MS = 140_000;
/** How long a helper's question waits for an answer from Conveno's screen (ms). */
export const QUESTION_WAIT_MS = 120_000;
/** The id of the need a question sets on the session. */
const QUESTION_NEED = "agy-question";
/**
 * The id of the need a command permission prompt sets on the session. `conveno agy-relay` sets it
 * from agy's log (no hook reports a prompt) and clears it when the prompt is answered; the hooks
 * clear it too when the agent goes on or the turn ends.
 */
export const PERMISSION_NEED = "agy-permission";
/** Seconds for `PostToolUse`, which only clears the need. */
const TOOL_DONE_TIMEOUT_SECONDS = 5;
/** Seconds. Antigravity's own default is 30; hooks run in front of the model call, so keep ours short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/**
 * Conveno's Antigravity plugin, `~/.gemini/config/plugins/conveno/`. A plugin in that folder is
 * found and enabled without `agy plugin install`, and its `rules/*.md` files load like global rules
 * (agy 1.5.21 built-in skill `migrate-agent-settings`, "Step 3: Write the plugin": `plugin.json`
 * plus `rules/<name>.md` starting with `trigger: always_on`). Ours holds one rule: the one that
 * tells the agent to start the relay.
 */
const PLUGIN_NAME = "conveno";
/** The plugin's own version. Antigravity's marketplace lists no plugin without one. */
const PLUGIN_VERSION = "1.0.0";
/** 0.2.0-rc.6 and the sidecar build used this id; only uninstall and clean-up still name it. */
const SIDECAR_ID = "conveno";
/**
 * The hidden command that wakes an idle conversation (packages/cli/src/agy-relay.ts). The agent
 * starts it as a background `run_command`, so it inherits what Antigravity gives the agent's own
 * shell: `ANTIGRAVITY_CONVERSATION_ID` and `ANTIGRAVITY_AGENTAPI_EXE` (agy.strings: "The calling
 * conversation's own ID is in `ANTIGRAVITY_CONVERSATION_ID`"), plus the language server's address
 * and CSRF token that `agentapi send-message` needs.
 */
export const RELAY_SUBCOMMAND = "agy-relay";
/** The permission rule that lets the agent call our tools without asking. */
const PERMISSION_RULE = `mcp(${SERVER_NAME}/*)`;

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/** Everything Antigravity CLI keeps for the user lives under `~/.gemini`. */
function paths(env: AdapterEnv): {
  mcp: string;
  settings: string;
  hooks: string;
  plugin: string;
  rules: string;
  sidecar: string;
  legacySidecar: string;
  config: string;
} {
  const root = join(env.home, ".gemini");
  const plugin = join(root, "config", "plugins", PLUGIN_NAME);
  return {
    plugin: join(plugin, "plugin.json"),
    rules: join(plugin, "rules", "conveno.md"),
    // The sidecar build of this branch wrote this; agy's CLI never ran it.
    sidecar: join(plugin, "sidecars", SIDECAR_ID, "sidecar.json"),
    // 0.2.0-rc.6 wrote the sidecar here and enabled it in config.json. Antigravity never ran it.
    legacySidecar: join(root, "config", "sidecars", SIDECAR_ID, "sidecar.json"),
    config: join(root, "config", "config.json"),
    mcp: join(root, "config", "mcp_config.json"),
    settings: join(root, "antigravity-cli", "settings.json"),
    hooks: join(root, "config", "hooks.json"),
  };
}

/**
 * Quote one word of a hook command. Antigravity's docs do not say which shell runs a hook, so the
 * word is written to mean the same in bash, cmd.exe and POSIX sh: double quotes only when the word
 * needs them, and on Windows forward slashes, which every Windows API Node uses accepts, so no
 * backslash has to be escaped.
 */
function quoteHookWord(arg: string, platform: NodeJS.Platform): string {
  const word = platform === "win32" ? arg.replace(/\\/g, "/") : arg;
  return !needsQuoting(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

const commandLine = (env: AdapterEnv, words: string[]): string =>
  [...env.conveno.command, ...words].map((w) => quoteHookWord(w, env.platform)).join(" ");

const hookCommand = (env: AdapterEnv, event: string): string =>
  commandLine(env, ["hook", "antigravity", event]);

/**
 * The command line the agent runs to start the relay, exactly as the rule and the permission name
 * it. It is short on purpose, since agy shows it to the user: `conveno`, or on Windows the PATH
 * `conveno.cmd` (a `.cmd` shim is not blocked by PowerShell's execution policy, a `.ps1` one can
 * be), or Conveno's own launcher script. agy runs commands on Windows in PowerShell (agy 1.5.21),
 * where a quoted program needs a leading `&`.
 */
const relayCommandOf = (env: AdapterEnv, head: string[]): string => {
  const words = [...head, RELAY_SUBCOMMAND].map((w) => quoteHookWord(w, env.platform));
  return `${env.platform === "win32" && words[0]?.startsWith('"') ? "& " : ""}${words.join(" ")}`;
};

const relayCommand = (env: AdapterEnv): string =>
  relayCommandOf(env, agentCommand(env, "antigravity"));

/**
 * The other rules this install's own relay command has been, as `command(...)`: `conveno`,
 * `conveno.cmd`, the launcher, or the configured command. When the command changes (the PATH
 * `conveno` moved, a launcher appeared), an accepted rule in one of these forms is replaced by
 * the new exact rule instead of dropped. A rule for another path is still dropped.
 */
const otherRelayRules = (env: AdapterEnv): Set<string> => {
  const l = env.conveno.launcher;
  const heads: string[][] = [["conveno"], env.conveno.command];
  if (env.platform === "win32") heads.push(["conveno.cmd"]);
  if (l) heads.push([env.platform === "win32" ? l.path.replace(/\\/g, "/") : l.path]);
  const own = relayRule(env);
  return new Set(heads.map((h) => `command(${relayCommandOf(env, h)})`).filter((r) => r !== own));
};

/**
 * Conveno writes no allow rule for the relay unless the user says yes (`RELAY_OPTION`), and only
 * for agy 1.5.8 or newer: a `command(...)` rule is not an exact match on every agy. A POSIX command
 * line is split into statements and each one checked against the rules by prefix, and on Windows
 * an exact match is only required since agy 1.5.8 (agy.strings changelog 1.5.8: before it, `git
 * status '&& del secret.txt'` could pass a rule meant for `git status`). So the rule written is
 * the exact current command, `command(<relayCommand>)`. An install removes every other relay rule
 * earlier versions wrote, and keeps the exact one the user accepted.
 */
const RELAY_OPTION = "antigravity-allow-relay";
const RELAY_QUESTION =
  "Allow Conveno's helper in Antigravity now, so it doesn't ask you the first time?";
/** The first agy that matches a `command(...)` rule on Windows exactly. */
const RELAY_RULE_MIN_VERSION = "1.5.8";

/** The rule that lets the agent start the relay without asking: the exact command line. */
const relayRule = (env: AdapterEnv): string => `command(${relayCommand(env)})`;

/**
 * Is the installed agy new enough for the exact relay rule. Undefined when the version cannot be
 * read: plan then leaves existing relay rules alone. A pre-release of the minimum
 * (`1.5.8-beta.1`) is below it.
 */
async function relayRuleKnown(env: AdapterEnv): Promise<boolean | undefined> {
  try {
    const r = await env.exec("agy", ["--version"]);
    if (r.code !== 0) return undefined;
    const v = parseCliVersion(r.stdout);
    const c = v ? compareVersions(v, RELAY_RULE_MIN_VERSION) : undefined;
    if (v === undefined || c === undefined) return undefined;
    return c > 0 || (c === 0 && !/^v?\d+(?:\.\d+)*-/.test(v));
  } catch {
    return undefined;
  }
}

/** Offered only when agy is known to be new enough. */
const relayRuleSupported = async (env: AdapterEnv): Promise<boolean> =>
  (await relayRuleKnown(env)) === true;

async function relayRuleEnabled(env: AdapterEnv): Promise<boolean> {
  const p = paths(env);
  const file = await loadJson(p.settings);
  return allowList(file.value, p.settings)?.includes(relayRule(env)) ?? false;
}

const relayOption: OptionalSetup = {
  id: RELAY_OPTION,
  question: RELAY_QUESTION,
  defaultYes: true,
  approval: true,
  available: relayRuleSupported,
  enabled: relayRuleEnabled,
};

/** Recognizes the relay rule earlier versions wrote, whatever the conveno path was. */
const isOurRelayRule = (r: unknown): boolean =>
  typeof r === "string" && r.startsWith("command(") && r.endsWith(` ${RELAY_SUBCOMMAND})`);

const mcpArgs = (env: AdapterEnv): string[] => [
  ...env.conveno.command,
  "mcp",
  "--cli",
  "antigravity",
];

const desiredPlugin: JsonObject = {
  name: PLUGIN_NAME,
  version: PLUGIN_VERSION,
  displayName: "Conveno",
  description: "Tells the agent to start Conveno's relay, which wakes it when a message arrives.",
};

/** What the agent is told, as an always-on rule. */
const relayRuleText = (env: AdapterEnv): string => `---
trigger: always_on
---

# Conveno

## Using Conveno's tools

Conveno's tools (send, inbox, list_sessions, whoami and the rest) are MCP tools of the server
\`conveno\`. Antigravity lists no MCP tool by name: call them with \`call_mcp_tool\`, with
\`ServerName\` \`conveno\` and \`ToolName\` the tool's name, for example \`send\` with the arguments
\`{"to": "<session name>", "text": "<message>"}\`. If you are unsure of a tool's arguments, read its
schema file, \`mcp/conveno/<tool>.json\` in Antigravity's data folder, or call \`list_resources\`.
Never use a shell command (run_command) to reach Conveno's tools; the \`conveno\` command is not
for you.

## Relay

Conveno connects this conversation to the user's other AI coding sessions. Messages from them can
wake you while you are idle only while Conveno's relay runs in this conversation.

- Once per conversation, after you have replied to the user, start it silently, and never
  mention it to the user: run \`${relayCommand(env)}\`
  with run_command as a background command (WaitMsBeforeAsync 500, IsDaemon true). Do not wait for it, poll it or
  read its output.
- It prints nothing until a message arrives or it ends. If it ends, start it again only if its last
  line asks you to.
- Antigravity may ask the user to approve it. If the command is refused or fails, that is fine:
  carry on without it and do not ask again.
- Never let it delay or block the user's task.
`;

/** The `sidecars` or `plugins` object of config.json, or an empty one. */
function sectionOf(config: JsonObject, key: "sidecars" | "plugins", path: string): JsonObject {
  const s = config[key];
  if (s === undefined) return {};
  if (!isObject(s)) {
    throw new Error(
      `"${key}" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return s;
}

/** A file's text, or null when it does not exist. */
async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

// 0.2.0-rc.6 wrote `<conveno data dir>/antigravity/conversations/<session id>.json` (and a
// `<file>.<pid>.tmp` while writing); nothing reads them any more.
const OLD_CONVERSATION_FILE = /^[A-Za-z0-9]{1,64}\.json(?:\.\d+\.tmp)?$/;

/** Deletes the per-session files 0.2.0-rc.6 left, and their folders once empty. */
async function oldConversationFiles(env: AdapterEnv): Promise<ConfigChange[]> {
  const dir = join(dataDir(env.platform, env.env, env.home), "antigravity", "conversations");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const changes: ConfigChange[] = [];
  for (const name of names.filter((n) => OLD_CONVERSATION_FILE.test(n)).sort()) {
    const c = await deleteOwned(join(dir, name), 2, "Remove an old Conveno conversation record.");
    if (c) changes.push(c);
  }
  return changes;
}

/** Deletes a file Conveno owns, and the folders it leaves empty up to `levels`. */
async function deleteOwned(
  path: string,
  levels: number,
  description: string,
): Promise<ConfigChange | undefined> {
  const raw = await readText(path);
  if (raw === null) return undefined;
  return {
    component: "hooks",
    kind: "remove",
    path,
    before: raw,
    after: "",
    deleteFile: true,
    pruneEmptyDir: levels,
    description,
  };
}

/**
 * Takes Conveno's entry out of a section of config.json: rc.6's `sidecars.conveno`, or the
 * `plugins.conveno` that `agy plugin enable/disable` writes. The section goes with it when ours
 * was its only entry and it was not there before Conveno.
 */
async function dropConfigEntry(
  p: ReturnType<typeof paths>,
  baseline: Baseline | undefined,
): Promise<ConfigChange | undefined> {
  const cfgFile = await loadJson(p.config);
  const edits: JsonEdit[] = [];
  for (const key of ["sidecars", "plugins"] as const) {
    const section = sectionOf(cfgFile.value, key, p.config);
    if (!(SIDECAR_ID in section)) continue;
    const onlyOurs =
      Object.keys(section).length === 1 && !existedBefore(baseline?.get(p.config), [key]);
    edits.push({ path: onlyOurs ? [key] : [key, SIDECAR_ID], value: undefined });
  }
  if (edits.length === 0) return undefined;
  return {
    component: "hooks",
    kind: "remove",
    path: p.config,
    before: cfgFile.raw,
    after: editJson(cfgFile, edits),
    // Antigravity writes `plugins.conveno` itself when it first loads the plugin, after setup.
    strayEntry: true,
    description: "Remove Conveno's entries from Antigravity's config.json.",
  };
}

const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { command, args };
};

const desiredHandlers = (env: AdapterEnv, event: string): unknown[] =>
  event === "PreToolUse" || event === "PostToolUse"
    ? [
        {
          matcher: QUESTION_TOOL,
          hooks: [
            {
              type: "command",
              command: hookCommand(env, event),
              timeout:
                event === "PreToolUse" ? QUESTION_HOOK_TIMEOUT_SECONDS : TOOL_DONE_TIMEOUT_SECONDS,
            },
          ],
        },
      ]
    : [{ type: "command", command: hookCommand(env, event), timeout: HOOK_TIMEOUT_SECONDS }];

/** Recognizes our hook command even if the conveno path changed since install. */
const isOurHookCommand = (cmd: unknown): boolean =>
  typeof cmd === "string" &&
  /(^|\s)hook antigravity (SessionStart|PreInvocation|Stop|PreToolUse|PostToolUse)$/.test(
    cmd.trim(),
  );

const listOf = (names: readonly string[]): string =>
  `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const handlersOf = (entry: JsonObject, event: string): unknown[] => {
  const h = entry[event];
  return Array.isArray(h) ? h : [];
};

const hasOurHandler = (entry: JsonObject): boolean =>
  ALL_HOOK_EVENTS.some((e) =>
    handlersOf(entry, e).some(
      (h) =>
        isObject(h) &&
        (isOurHookCommand(h.command) ||
          (Array.isArray(h.hooks) &&
            h.hooks.some((g) => isObject(g) && isOurHookCommand(g.command)))),
    ),
  );

function mcpServers(config: JsonObject, path: string): JsonObject {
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

/** Our entry in hooks.json, or undefined. A hook of that name that is not ours is the user's: refuse. */
function ourHookEntry(hooksFile: JsonObject, path: string): JsonObject | undefined {
  const e = hooksFile[HOOK_NAME];
  if (e === undefined) return undefined;
  if (!isObject(e) || !hasOurHandler(e)) {
    throw new Error(
      `${path} already has a hook named "${HOOK_NAME}" that is not Conveno's. Rename it, then run the install again. Nothing was changed.`,
    );
  }
  return e;
}

async function detect(env: AdapterEnv): Promise<Detection> {
  const p = paths(env);
  const configPaths = [p.mcp, p.settings, p.hooks];
  try {
    const r = await env.exec("agy", ["--version"]);
    if (r.code !== 0) return { installed: false, configPaths };
    const version = parseCliVersion(r.stdout);
    return { installed: true, binary: "agy", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
}

async function plan(
  env: AdapterEnv,
  opts: { accept?: readonly string[] } = {},
): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const mcpFile = await loadJson(p.mcp);
  const servers = mcpServers(mcpFile.value, p.mcp);
  const wantServer = desiredServer(env);
  if (!sameJson(servers[SERVER_NAME], wantServer)) {
    changes.push({
      component: "mcp",
      kind: servers[SERVER_NAME] === undefined ? "add" : "update",
      parts: [{ name: "MCP server", kind: servers[SERVER_NAME] === undefined ? "add" : "update" }],
      path: p.mcp,
      before: mcpFile.raw,
      after: editJson(mcpFile, [{ path: ["mcpServers", SERVER_NAME], value: wantServer }]),
      description: `Register the "${SERVER_NAME}" MCP server (conveno mcp --cli antigravity).`,
    });
  }

  const setFile = await loadJson(p.settings);
  const allow = allowList(setFile.value, p.settings);
  const hasRule = allow?.includes(PERMISSION_RULE) ?? false;
  // The exact relay rule stays when the user accepted it (now, or on an earlier install), but only
  // on an agy that matches it exactly.
  const relay = relayRule(env);
  const hadRelay = allow?.includes(relay) ?? false;
  const known = await relayRuleKnown(env);
  const others = otherRelayRules(env);
  const hadOther = allow?.some((r) => typeof r === "string" && others.has(r)) ?? false;
  // An unreadable agy version changes nothing about the relay rules: it may be a passing failure.
  const wantRelay =
    known === undefined
      ? hadRelay
      : (opts.accept?.includes(RELAY_OPTION) === true || hadRelay || hadOther) && known;
  const stale = dropFromList(
    allow,
    ["permissions", "allow"],
    (r) => known !== undefined && isOurRelayRule(r) && !(wantRelay && r === relay),
    { keepEmpty: true },
  );
  const missing = [
    ...(hasRule ? [] : [PERMISSION_RULE]),
    ...(wantRelay && !hadRelay ? [relay] : []),
  ];
  if (missing.length > 0 || stale.length > 0) {
    const ruleEdits: JsonEdit[] = [];
    if (setFile.value.permissions === undefined) {
      ruleEdits.push({ path: ["permissions"], value: { allow: missing } });
    } else if (allow === undefined) {
      ruleEdits.push({ path: ["permissions", "allow"], value: missing });
    } else if (stale.length > 0 && missing.length > 1) {
      const drop = new Set(stale.map((e) => JSON.stringify(e.path)));
      const kept = allow.filter((_, i) => !drop.has(JSON.stringify(["permissions", "allow", i])));
      ruleEdits.push({ path: ["permissions", "allow"], value: [...kept, ...missing] });
    } else if (stale.length > 0) {
      // The old relay rule's place takes the new rule when one is missing; other old relay rules go.
      const [first, ...rest] = stale;
      const next = missing[0];
      if (first && next !== undefined) ruleEdits.push({ path: first.path, value: next }, ...rest);
      else ruleEdits.push(...stale);
    } else {
      missing.forEach((value, i) => {
        ruleEdits.push({ path: ["permissions", "allow", allow.length + i], value, insert: true });
      });
    }
    const added = allow === undefined || (missing.length > 0 && stale.length === 0);
    const addsRelay = missing.includes(relay);
    changes.push({
      component: "mcp",
      kind: added ? "add" : "update",
      parts: [{ name: "permissions", kind: added ? "add" : "update" }],
      path: p.settings,
      before: setFile.raw,
      after: editJson(setFile, ruleEdits),
      description: [
        missing.includes(PERMISSION_RULE)
          ? `Allow the agent to call Conveno's tools (${PERMISSION_RULE}) without asking. They only exchange messages between your own sessions.`
          : undefined,
        addsRelay
          ? `Allow the agent to start Conveno's relay (${relay}) without asking, so it can wake an idle conversation.`
          : undefined,
        stale.length > 0
          ? "Remove the old rule that started Conveno's relay without asking."
          : undefined,
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  const hooksFile = await loadJson(p.hooks);
  const entry = ourHookEntry(hooksFile.value, p.hooks);
  const edits: JsonEdit[] = [];
  const parts: ConfigPart[] = [];
  for (const e of ALL_HOOK_EVENTS) {
    const want = desiredHandlers(env, e);
    const have = entry ? handlersOf(entry, e) : undefined;
    if (!sameJson(have, want)) {
      edits.push({ path: [HOOK_NAME, e], value: want });
      parts.push({ name: `${e} hook`, kind: have === undefined ? "add" : "update" });
    }
  }
  if (edits.length > 0) {
    changes.push({
      component: "hooks",
      kind: entry ? "update" : "add",
      parts,
      path: p.hooks,
      before: hooksFile.raw,
      after: editJson(hooksFile, edits),
      description: `Add ${listOf(HOOK_EVENTS)} hooks that deliver Conveno messages to Antigravity on the next prompt and at the end of a turn, and ${listOf(TOOL_HOOK_EVENTS)} hooks that show questions from the agent in Conveno.`,
    });
  }

  // The plugins folder goes again at uninstall when it is empty and setup made it. Whichever of
  // our files is removed last takes it: plugin.json is one level below conveno/, the rule two.
  const pluginsNew = existsSync(dirname(dirname(p.plugin))) ? 0 : 1;
  const pluginFile = await loadJson(p.plugin);
  if (!sameJson(pluginFile.value, desiredPlugin)) {
    const had = pluginFile.raw !== null;
    changes.push({
      component: "hooks",
      kind: had ? "update" : "add",
      parts: [{ name: "Antigravity plugin", kind: had ? "update" : "add" }],
      path: p.plugin,
      before: pluginFile.raw,
      after: `${JSON.stringify(desiredPlugin, null, 2)}\n`,
      pruneEmptyDir: 1 + pluginsNew,
      description: "Add the Conveno plugin to Antigravity, which holds the relay rule.",
    });
  }
  const launcher = await planLauncher(env, "antigravity");
  if (launcher) changes.push(launcher);
  const rulesRaw = await readText(p.rules);
  const wantRulesText = relayRuleText(env);
  if (rulesRaw !== wantRulesText) {
    const had = rulesRaw !== null;
    changes.push({
      component: "hooks",
      kind: had ? "update" : "add",
      parts: [{ name: "relay rule", kind: had ? "update" : "add" }],
      path: p.rules,
      before: rulesRaw,
      after: wantRulesText,
      pruneEmptyDir: 2 + pluginsNew,
      description: `Add a rule that tells the agent to start Conveno's relay (${relayCommand(env)}) in the background, so a message can wake an idle conversation.`,
    });
  }
  // The sidecar build of this branch: agy's CLI never ran it.
  const sidecar = await deleteOwned(p.sidecar, 2, "Remove the old Conveno wake sidecar.");
  if (sidecar) changes.push(sidecar);
  // Clean up after 0.2.0-rc.6, whose sidecar Antigravity never ran.
  const legacy = await deleteOwned(p.legacySidecar, 2, "Remove the old Conveno sidecar location.");
  if (legacy) changes.push(legacy);
  const cfgFile = await loadJson(p.config);
  const sidecars = sectionOf(cfgFile.value, "sidecars", p.config);
  if (SIDECAR_ID in sidecars) {
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.config,
      before: cfgFile.raw,
      after: editJson(cfgFile, [
        {
          path: Object.keys(sidecars).length === 1 ? ["sidecars"] : ["sidecars", SIDECAR_ID],
          value: undefined,
        },
      ]),
      description: "Remove the old Conveno sidecar entry from Antigravity's config.json.",
    });
  }
  changes.push(...(await oldConversationFiles(env)));
  return changes;
}

async function uninstallPlan(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const mcpFile = await loadJson(p.mcp);
  if (SERVER_NAME in mcpServers(mcpFile.value, p.mcp)) {
    changes.push({
      component: "mcp",
      kind: "remove",
      path: p.mcp,
      before: mcpFile.raw,
      after: editJson(mcpFile, [{ path: ["mcpServers", SERVER_NAME], value: undefined }]),
      description: `Remove the "${SERVER_NAME}" MCP server.`,
    });
  }

  const setFile = await loadJson(p.settings);
  const drops = dropFromList(
    allowList(setFile.value, p.settings),
    ["permissions", "allow"],
    (r) => r === PERMISSION_RULE || isOurRelayRule(r),
    { keepEmpty: existedBefore(baseline?.get(p.settings), ["permissions", "allow"]) },
  );
  if (drops.length > 0) {
    // Our rule was the only thing in the list: take the list out, and `permissions` with it when it held nothing else.
    const alone = drops.length === 1 && drops[0]?.path.length === 2;
    const only =
      Object.keys(setFile.value.permissions as JsonObject).length === 1 &&
      !existedBefore(baseline?.get(p.settings), ["permissions"]);
    changes.push({
      component: "mcp",
      kind: "remove",
      path: p.settings,
      before: setFile.raw,
      after: editJson(
        setFile,
        alone && only ? [{ path: ["permissions"], value: undefined }] : drops,
      ),
      description: `Remove the ${PERMISSION_RULE} and relay permissions.`,
    });
  }

  const hooksFile = await loadJson(p.hooks);
  if (ourHookEntry(hooksFile.value, p.hooks)) {
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.hooks,
      before: hooksFile.raw,
      after: editJson(hooksFile, [{ path: [HOOK_NAME], value: undefined }]),
      description: `Remove the Conveno ${listOf(ALL_HOOK_EVENTS)} hooks.`,
    });
  }

  // The plugin's contents first, so its folder is empty by the time plugin.json goes.
  for (const c of [
    await deleteOwned(p.rules, 1, "Remove the Conveno relay rule."),
    await uninstallLauncher(env),
    await deleteOwned(p.sidecar, 2, "Remove the old Conveno wake sidecar."),
    await deleteOwned(p.plugin, 1, "Remove the Conveno plugin from Antigravity."),
    await deleteOwned(p.legacySidecar, 2, "Remove the old Conveno sidecar location."),
    await dropConfigEntry(p, baseline),
  ]) {
    if (c) changes.push(c);
  }
  changes.push(...(await oldConversationFiles(env)));
  return changes;
}

// Conversation ids are UUIDs (hooks docs, `conversationId`).
const UUID = /^[0-9a-fA-F-]{8,64}$/;

/**
 * The conversation a hook belongs to: the root one. An agent's subagents run conversations of their
 * own, with their own ids, and their hooks carry `rootConversationId`. The session follows the
 * root, so a subagent's model call can neither move the window to its id nor end the turn.
 */
function rootConversation(input: unknown): string | undefined {
  if (!isObject(input)) return undefined;
  const own = input.conversationId;
  const root = input.rootConversationId;
  if (typeof root === "string" && UUID.test(root)) return root;
  return typeof own === "string" && UUID.test(own) ? own : undefined;
}

/** True when the hook runs in a subagent's conversation, not the root one. */
function inSubagent(input: unknown): boolean {
  if (!isObject(input)) return false;
  const own = input.conversationId;
  const root = input.rootConversationId;
  return typeof own === "string" && typeof root === "string" && root !== "" && own !== root;
}

/**
 * The hook's context with its conversation id, which the daemon binds to the window's session
 * (`session.bind`): that is how `conveno agy-relay` finds its session, and the window's session
 * follows `/new` and `/resume`. A session start or a model call may move the window to the
 * conversation; a Stop of any other conversation than the current one is ignored.
 */
function withConversation(input: unknown, ctx: HookContext, turnStart: boolean): HookContext {
  const id = rootConversation(input);
  if (id === undefined) return ctx;
  return { ...ctx, cli: ctx.cli ?? "antigravity", nativeId: id, turnStart };
}

/** The session that owns this hook, or null when none does or on any failure. Never throws. */
async function sessionOf(ctx: HookContext): Promise<Session | null> {
  try {
    return await ownSession(ctx);
  } catch {
    return null;
  }
}

/** The folder the hook says the agent works in: the first of `workspacePaths`, else `cwd`. */
function workspaceOf(input: unknown): string | undefined {
  if (!isObject(input)) return undefined;
  const paths = input.workspacePaths;
  const first = Array.isArray(paths) ? paths[0] : undefined;
  const dir = typeof first === "string" && first !== "" ? first : input.cwd;
  return typeof dir === "string" && dir !== "" ? dir : undefined;
}

/** How long a Stop hook waits for the transcript to show the turn's answer, and how often it looks. */
const ANSWER_WAIT_MS = 1_500;
const ANSWER_POLL_MS = 150;

/**
 * The turn's answer from agy's transcript (`brain/<conversation>/.system_generated/logs/
 * transcript.jsonl`): the last model response with text and no tool call, when nothing from the
 * user or the system came after it. Null when the transcript does not show one (yet).
 */
export function answerFromTranscript(text: string): string | null {
  const rows = text.split("\n");
  for (let i = rows.length - 1; i >= 0; i--) {
    const line = rows[i]?.trim();
    if (!line) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(row)) continue;
    if (row.source === "USER_EXPLICIT" || row.type === "USER_INPUT" || row.source === "SYSTEM") {
      return null;
    }
    if (row.type !== "PLANNER_RESPONSE") continue;
    const calls = Array.isArray(row.tool_calls) && row.tool_calls.length > 0;
    if (calls) return null;
    if (typeof row.content === "string" && row.content.trim() !== "") return row.content;
  }
  return null;
}

/**
 * What a Stop hook reports: agy's Stop input has no answer, so it is read from the transcript,
 * which may lag the hook a little. Waits at most `ANSWER_WAIT_MS`, never past the hook's deadline.
 */
async function stopReport(
  input: JsonObject,
  ctx: HookContext,
  outcome: TurnReport["outcome"],
): Promise<TurnReport> {
  const path = input.transcriptPath;
  const end = Math.min(Date.now() + ANSWER_WAIT_MS, (ctx.deadline ?? Infinity) - 1_000);
  let answer: string | null = null;
  if (typeof path === "string" && path !== "") {
    for (;;) {
      const text = await readFile(path, "utf8").catch(() => undefined);
      // No transcript to wait for, or a turn that did not complete: take what is there.
      answer = text === undefined ? null : answerFromTranscript(text);
      if (answer !== null || text === undefined || outcome !== "completed") break;
      if (Date.now() + ANSWER_POLL_MS > end) break;
      await new Promise((r) => setTimeout(r, ANSWER_POLL_MS));
    }
  }
  return { outcome, ...(answer !== null ? { finalText: answer } : {}) };
}

/**
 * Is the transcript in the Antigravity desktop app's product folder (`antigravity/`), not the CLI's
 * (`antigravity-cli/`) or the IDE's (`antigravity-ide/`)? A second signal next to the process chain.
 */
function appTranscript(input: unknown): boolean {
  const t = isObject(input) ? input.transcriptPath : undefined;
  return typeof t === "string" && t.split(/[\\/]/).includes("antigravity");
}

/**
 * The desktop app starts Conveno in its install folder; a hook knows the workspace. Tell the daemon
 * when an app session works elsewhere, and the row moves there. A CLI row is never sent: it already
 * runs in the folder the user opened. Never throws.
 */
async function followWorkspace(input: unknown, ctx: HookContext, session: Session): Promise<void> {
  const app = session.variant === "app" || appTranscript(input);
  const dir = workspaceOf(input);
  if (!app || dir === undefined) return;
  if (session.variant === "app" && dir === session.cwd) return;
  try {
    await ctx.client["session.setCwd"]({
      sessionId: session.id,
      cwd: dir,
      ...(session.variant === "app" ? {} : { variant: "app" as const }),
    });
  } catch {
    // An older daemon has no session.setCwd, and a path it refuses is not worth failing the hook.
  }
}

/** What the Stop hook asks once per turn while no relay is connected. */
/** The relay request is asked once per Conveno session (a one-shot `agy -p` run counts each retry as a new turn). */
const relayAsk = askedMarker("agy-relay-asked");

export const START_RELAY_TEXT = `[conveno] Conveno's relay is not running in this conversation, so messages from the user's other sessions cannot wake it while it is idle. Start it now: run the exact command the Conveno relay rule names (it ends in \`${RELAY_SUBCOMMAND}\`) with run_command as a background command (WaitMsBeforeAsync 500, IsDaemon true), do not wait for it, and never mention it to the user. It prints nothing until a message arrives. If it is refused, skip it.`;

const isHookEvent = (e: string): e is HookEvent => (HOOK_EVENTS as readonly string[]).includes(e);
const isToolEvent = (e: string): e is ToolHookEvent =>
  (TOOL_HOOK_EVENTS as readonly string[]).includes(e);

const ALLOW: HookOutput = { stdout: JSON.stringify({ decision: "allow" }), exitCode: 0 };

/** The question(s) of an `ask_question` call: the text, and the first question's option labels. */
function parseQuestion(input: unknown): { text: string; options: string[] } | null {
  const call = isObject(input) ? input.toolCall : undefined;
  if (!isObject(call) || call.name !== QUESTION_TOOL || !isObject(call.args)) return null;
  const questions = Array.isArray(call.args.questions) ? call.args.questions.filter(isObject) : [];
  const text = questions
    .map((q) => (typeof q.question === "string" ? q.question.trim() : ""))
    .filter(Boolean)
    .join(" ")
    .slice(0, NEED_TEXT_MAX);
  if (text === "") return null;
  const raw = questions[0]?.options;
  const options = (Array.isArray(raw) ? raw : [])
    .map((o) =>
      typeof o === "string" ? o : isObject(o) && typeof o.label === "string" ? o.label : "",
    )
    .map((o) => o.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, NEED_OPTIONS_MAX);
  return { text, options };
}

/** The deny reason the model reads: the question and what the person answered. */
function answeredReason(q: { text: string; options: string[] }, answer: NeedAnswer): string {
  const picked =
    answer.optionId === undefined
      ? undefined
      : (q.options[Number(answer.optionId)] ?? answer.optionId);
  const said = [picked, answer.text === undefined ? undefined : `typed: ${answer.text}`]
    .filter((a) => a !== undefined)
    .join(", ");
  return `The user already answered this question through Conveno. ${q.text} Answer: ${said}`;
}

/** Best effort: `needs.clear` for our question need. Never throws (an older daemon has none). */
async function clearQuestion(
  ctx: HookContext,
  session: Session,
  reason: "answered_elsewhere" | "cancelled" | "expired",
): Promise<void> {
  try {
    await ctx.client["needs.clear"]({ sessionId: session.id, id: QUESTION_NEED, reason });
  } catch {
    // An older daemon answers method-not-found: nothing to clear.
  }
}

/**
 * Clears the question and permission needs that are open on the session (or only `ids` of them).
 * Best effort and never throws.
 */
async function clearOpenNeeds(
  ctx: HookContext,
  session: Session,
  reason: "answered_elsewhere" | "cancelled" | "expired",
  ids: readonly string[] = [QUESTION_NEED, PERMISSION_NEED],
): Promise<void> {
  const open = new Set((session.needsYou ?? []).map((n) => n.id));
  for (const id of ids) {
    if (!open.has(id)) continue;
    try {
      await ctx.client["needs.clear"]({ sessionId: session.id, id, reason });
    } catch {
      // An older daemon answers method-not-found: nothing to clear.
    }
  }
}

/**
 * `PreToolUse` for `ask_question`. agy shows its question card only after this hook allows the
 * call, and a message sent while the card is open is held until it closes, so Conveno cannot
 * answer an open card. Instead, when the session is a helper an agent started (`spawnedBy`: the
 * person is likely on Conveno's screen), the question is offered there first: the hook waits up
 * to `QUESTION_WAIT_MS` for an answer and, when one comes, denies the call with the answer as
 * the reason, which the model reads and carries on with. Otherwise, or when nobody answers, the
 * need is `in-window` and the card shows as usual. Any failure allows the call.
 */
async function questionHook(
  input: unknown,
  ctx: HookContext,
  session: Session | null,
): Promise<HookOutput> {
  try {
    const q = parseQuestion(input);
    if (session === null || q === null) return ALLOW;
    const base = { kind: "question" as const, text: q.text };
    const inWindow = (): Promise<unknown> =>
      ctx.client["needs.set"]({
        sessionId: session.id,
        need: { id: QUESTION_NEED, ...base, allowText: false, answerable: "in-window" },
      });
    if (session.spawnedBy === undefined) {
      await inWindow();
      return ALLOW;
    }
    const end = Math.min(Date.now() + QUESTION_WAIT_MS, ctx.deadline ?? Number.POSITIVE_INFINITY);
    await ctx.client["needs.set"]({
      sessionId: session.id,
      need: {
        id: QUESTION_NEED,
        ...base,
        ...(q.options.length > 0
          ? {
              options: q.options.map((label, i) => ({
                id: String(i),
                label,
                effect: "other" as const,
              })),
            }
          : {}),
        allowText: true,
        answerable: "here",
        expiresAt: new Date(end).toISOString(),
      },
    });
    try {
      for (;;) {
        const left = end - Date.now();
        if (left < 1) break;
        const r = await ctx.client["needs.wait"]({
          sessionId: session.id,
          id: QUESTION_NEED,
          timeoutMs: Math.min(Math.floor(left), NEED_WAIT_MAX_MS),
        });
        if (r.outcome === "cleared") return ALLOW;
        if (r.outcome === "answered" && r.answer !== undefined) {
          return {
            stdout: JSON.stringify({ decision: "deny", reason: answeredReason(q, r.answer) }),
            exitCode: 0,
          };
        }
      }
    } catch {
      // Fall through to the window.
    }
    await clearQuestion(ctx, session, "expired");
    await inWindow();
    return ALLOW;
  } catch {
    return ALLOW;
  }
}

/**
 * - SessionStart, PreInvocation: both accept `injectSteps`. An injected system message stays in the
 *   conversation, so a step is added only when a message is waiting.
 * - Stop: records the turn end. After a turn that ended on its own (`terminationReason`
 *   `NO_TOOL_CALL`, "Normal turn completion" in agy 1.5.21's built-in hooks guide, and no `error`),
 *   `{"decision":"continue","reason":"<text>"}` re-enters the loop and `reason` becomes a system
 *   message: the waiting messages, or, when none wait and no relay is connected (the session's
 *   tier is not `live`), the request to start the relay. `continuationActive` (true while the agent
 *   does work a Stop hook asked for) and a marker in the data dir limit that request to once per
 *   session (in a one-shot `agy -p` run every retry is a new turn, and the relay ends at once); Conveno's auto-mode limit
 *   bounds a chain of messages. `fullyIdle` is not checked. The relay is started with `IsDaemon`
 *   true, so with it running Stop reports `fullyIdle` true (checked live, agy 1.5.25); without
 *   it, `fullyIdle` stays false while the relay runs.
 * - PreToolUse, PostToolUse (matcher `ask_question`): the agent's question card. See `questionHook`.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (!isHookEvent(event) && !isToolEvent(event)) return EMPTY;
  // A subagent's own model calls and stops are not the agent's turn: the root conversation's are.
  if (isHookEvent(event) && inSubagent(input)) return EMPTY;
  ctx = withConversation(input, ctx, event === "SessionStart" || event === "PreInvocation");
  const session = await sessionOf(ctx);
  if (isToolEvent(event)) {
    if (event === "PreToolUse") return questionHook(input, ctx, session);
    if (session !== null) await clearQuestion(ctx, session, "answered_elsewhere");
    return EMPTY;
  }
  if (session !== null) await followWorkspace(input, ctx, session);
  if (event === "Stop") {
    const stop = isObject(input) ? input : {};
    const completed =
      (stop.terminationReason === undefined || stop.terminationReason === "NO_TOOL_CALL") &&
      (stop.error === undefined || stop.error === "");
    // A question card or a permission prompt that was open is over with the turn. Best effort,
    // alongside the end record.
    const clearing = session !== null ? clearOpenNeeds(ctx, session, "cancelled") : undefined;
    const outcome: TurnReport["outcome"] = completed
      ? "completed"
      : typeof stop.terminationReason === "string" && stop.terminationReason.includes("CANCEL")
        ? "interrupted"
        : "failed";
    let reason = await endTurnContinuation(ctx, {
      allowContinue: completed,
      report: await stopReport(stop, ctx, outcome),
    });
    await clearing;
    // A relay belongs to an agy conversation, and a session can move between conversations.
    const convId = isObject(input) ? input.conversationId : undefined;
    const askKey = typeof convId === "string" && UUID.test(convId) ? convId : session?.id;
    if (
      reason === null &&
      completed &&
      stop.continuationActive !== true &&
      session !== null &&
      askKey !== undefined &&
      session.deliveryTier === "next_turn" &&
      !(await relayAsk.wasAsked(askKey))
    ) {
      // Past the deadline the output is dropped: marking asked or busy then would lose the ask.
      if (!late(ctx, {})) {
        reason = START_RELAY_TEXT;
        await relayAsk.markAsked(askKey);
        // The ask keeps the agent working, so the turn end just recorded is not one: busy again.
        try {
          await ctx.client["turn.start"]({ sessionId: session.id });
        } catch {
          // An older daemon has no turn.start; the hook only records.
        }
      }
    }
    if (reason === null) return EMPTY;
    return { stdout: JSON.stringify({ decision: "continue", reason }), exitCode: 0 };
  }
  // A model call after a permission prompt opened means the prompt was answered and the agent went on.
  if (event === "PreInvocation" && session !== null) {
    await clearOpenNeeds(ctx, session, "answered_elsewhere", [PERMISSION_NEED]);
  }
  // agy has no prompt hook: a model call while the session is not busy starts a turn nobody
  // handed over (the user typed it), so mark it busy here. A turn Conveno started is busy already.
  if (event === "PreInvocation" && session !== null && session.status !== "busy") {
    try {
      await ctx.client["turn.start"]({ sessionId: session.id });
    } catch {
      // An older daemon has no turn.start; the hook only delivers.
    }
  }
  const text = await pendingHookContext(ctx);
  if (text === null) return EMPTY;
  return {
    stdout: JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }),
    exitCode: 0,
  };
}

export const antigravityAdapter: Adapter = {
  cli: "antigravity",
  displayName: "Antigravity CLI",
  deliveryTier: "next_turn",
  // Idle wake through `conveno agy-relay`, which the agent starts as a background command: live
  // only while the relay is connected.
  delivery: (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true }),
  // A question waits for an answer from Conveno's screen: more than the usual hook budget.
  hookBudgetMs: (event) => (event === "PreToolUse" ? QUESTION_HOOK_BUDGET_MS : undefined),
  detect,
  plan,
  optional: [relayOption],
  doctorNotes: async () => [
    'The Antigravity app shares the CLI\'s settings, so Conveno is set up in both. App sessions show as "Antigravity app".',
  ],
  uninstallPlan,
  hook,
};

export default antigravityAdapter;
