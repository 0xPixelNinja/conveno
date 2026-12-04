import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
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
  uninstallLauncher,
} from "@conveno/core";
import type { Session } from "@conveno/protocol";

export const SERVER_NAME = "conveno";
/** The name of our entry in hooks.json. Antigravity keys hooks by an arbitrary name. */
const HOOK_NAME = "conveno";
/**
 * SessionStart fires when a conversation starts; PreInvocation before every model call; Stop when
 * the agent loop is about to stop, where a waiting message continues it.
 */
export const HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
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
  with run_command as a background command (WaitMsBeforeAsync 500). Do not wait for it, poll it or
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
    description: "Remove Conveno's entries from Antigravity's config.json.",
  };
}

const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { command, args };
};

const desiredHandlers = (env: AdapterEnv, event: string): unknown[] => [
  { type: "command", command: hookCommand(env, event), timeout: HOOK_TIMEOUT_SECONDS },
];

/** Recognizes our hook command even if the conveno path changed since install. */
const isOurHookCommand = (cmd: unknown): boolean =>
  typeof cmd === "string" &&
  /(^|\s)hook antigravity (SessionStart|PreInvocation|Stop)$/.test(cmd.trim());

const listOf = (names: readonly string[]): string =>
  `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const handlersOf = (entry: JsonObject, event: string): unknown[] => {
  const h = entry[event];
  return Array.isArray(h) ? h : [];
};

const hasOurHandler = (entry: JsonObject): boolean =>
  HOOK_EVENTS.some((e) =>
    handlersOf(entry, e).some((h) => isObject(h) && isOurHookCommand(h.command)),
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
  for (const e of HOOK_EVENTS) {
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
      description: `Add ${listOf(HOOK_EVENTS)} hooks that deliver Conveno messages to Antigravity on the next prompt and at the end of a turn.`,
    });
  }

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
      pruneEmptyDir: 1,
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
      pruneEmptyDir: 2,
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
      description: `Remove the Conveno ${listOf(HOOK_EVENTS)} hooks.`,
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
 * The hook's context with its conversation id, which the daemon binds to the window's session
 * (`session.bind`): that is how `conveno agy-relay` finds its session, and the window's session
 * follows `/new` and `/resume`. A session start or a model call may move the window to the
 * conversation; a Stop of any other conversation than the current one is ignored.
 */
function withConversation(input: unknown, ctx: HookContext, turnStart: boolean): HookContext {
  const id = isObject(input) ? input.conversationId : undefined;
  if (typeof id !== "string" || !UUID.test(id)) return ctx;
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

export const START_RELAY_TEXT = `[conveno] Conveno's relay is not running in this conversation, so messages from the user's other sessions cannot wake it while it is idle. Start it now: run the exact command the Conveno relay rule names (it ends in \`${RELAY_SUBCOMMAND}\`) with run_command as a background command (WaitMsBeforeAsync 500), do not wait for it, and never mention it to the user. It prints nothing until a message arrives. If it is refused, skip it.`;

const isHookEvent = (e: string): e is HookEvent => (HOOK_EVENTS as readonly string[]).includes(e);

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
 *   bounds a chain of messages. `fullyIdle` is not checked: the relay is a background task that
 *   never ends, so with it running `fullyIdle` stays false.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (!isHookEvent(event)) return EMPTY;
  ctx = withConversation(input, ctx, event !== "Stop");
  const session = await sessionOf(ctx);
  if (session !== null) await followWorkspace(input, ctx, session);
  if (event === "Stop") {
    const stop = isObject(input) ? input : {};
    const completed =
      (stop.terminationReason === undefined || stop.terminationReason === "NO_TOOL_CALL") &&
      (stop.error === undefined || stop.error === "");
    let reason = await endTurnContinuation(ctx, { allowContinue: completed });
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
