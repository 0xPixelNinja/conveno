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
  type HookContext,
  type HookOutput,
  isObject,
  type JsonEdit,
  type JsonObject,
  loadJson,
  ownSession,
  parseCliVersion,
  pendingHookContext,
  sameJson,
} from "@conveno/core";
import { recordConversation } from "./conversations.js";

export { conversationOf, conversationsDir, recordConversation } from "./conversations.js";

export const SERVER_NAME = "conveno";
/** The name of our entry in hooks.json. Antigravity keys hooks by an arbitrary name. */
export const HOOK_NAME = "conveno";
/**
 * SessionStart fires when a conversation starts; PreInvocation before every model call; Stop when
 * the agent loop is about to stop, where a waiting message continues it.
 */
export const HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
/** Seconds. Antigravity's own default is 30; hooks run in front of the model call, so keep ours short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/**
 * Antigravity runs a sidecar (a background process it starts, restarts and stops with itself) from
 * `~/.gemini/config/sidecars/<id>/sidecar.json`, but only when `~/.gemini/config/config.json`
 * enables the id. Ours wakes idle conversations: `conveno sidecar antigravity`.
 */
export const SIDECAR_ID = "conveno";
/** The permission rule that lets the agent call our tools without asking. */
export const PERMISSION_RULE = `mcp(${SERVER_NAME}/*)`;

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/** Everything Antigravity CLI keeps for the user lives under `~/.gemini`. */
function paths(env: AdapterEnv): {
  mcp: string;
  settings: string;
  hooks: string;
  sidecar: string;
  config: string;
} {
  const root = join(env.home, ".gemini");
  return {
    sidecar: join(root, "config", "sidecars", SIDECAR_ID, "sidecar.json"),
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
  return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, "\\$1")}"`;
}

const hookCommand = (env: AdapterEnv, event: string): string =>
  [...env.conveno.command, "hook", "antigravity", event]
    .map((w) => quoteHookWord(w, env.platform))
    .join(" ");

const mcpArgs = (env: AdapterEnv): string[] => [
  ...env.conveno.command,
  "mcp",
  "--cli",
  "antigravity",
];

/** The sidecar manifest. Antigravity starts it from the sidecar's folder with its own environment. */
const desiredSidecar = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = [...env.conveno.command, "sidecar", "antigravity"];
  return {
    display_name: "Conveno",
    description: "Wakes idle Antigravity conversations when another session sends them a message.",
    command,
    args,
    restart_policy: "always",
  };
};

/** The `sidecars` object of config.json, or an empty one. */
function sidecarsOf(config: JsonObject, path: string): JsonObject {
  const s = config.sidecars;
  if (s === undefined) return {};
  if (!isObject(s)) {
    throw new Error(
      `"sidecars" in ${path} must be an object. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return s;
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

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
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
  if (!allow?.includes(PERMISSION_RULE)) {
    const edit: JsonEdit =
      setFile.value.permissions === undefined
        ? { path: ["permissions"], value: { allow: [PERMISSION_RULE] } }
        : allow === undefined
          ? { path: ["permissions", "allow"], value: [PERMISSION_RULE] }
          : { path: ["permissions", "allow", allow.length], value: PERMISSION_RULE, insert: true };
    changes.push({
      component: "mcp",
      kind: "add",
      parts: [{ name: "tools permission", kind: "add" }],
      path: p.settings,
      before: setFile.raw,
      after: editJson(setFile, [edit]),
      description: `Allow the agent to call Conveno's tools without asking (${PERMISSION_RULE}). They only exchange messages between your own sessions.`,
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

  const sidecarFile = await loadJson(p.sidecar);
  const wantSidecar = desiredSidecar(env);
  if (!sameJson(sidecarFile.value, wantSidecar)) {
    const had = sidecarFile.raw !== null;
    changes.push({
      component: "hooks",
      kind: had ? "update" : "add",
      parts: [{ name: "wake sidecar", kind: had ? "update" : "add" }],
      path: p.sidecar,
      before: sidecarFile.raw,
      after: `${JSON.stringify(wantSidecar, null, 2)}\n`,
      description: `Add the Conveno sidecar, which wakes an idle Antigravity conversation when a message arrives (conveno sidecar antigravity).`,
    });
  }
  const cfgFile = await loadJson(p.config);
  const sidecars = sidecarsOf(cfgFile.value, p.config);
  const ours = sidecars[SIDECAR_ID];
  if (!isObject(ours) || ours.enabled !== true) {
    const edit: JsonEdit =
      cfgFile.value.sidecars === undefined
        ? { path: ["sidecars"], value: { [SIDECAR_ID]: { enabled: true } } }
        : isObject(ours)
          ? { path: ["sidecars", SIDECAR_ID, "enabled"], value: true }
          : { path: ["sidecars", SIDECAR_ID], value: { enabled: true } };
    changes.push({
      component: "hooks",
      kind: ours === undefined ? "add" : "update",
      parts: [{ name: "enable wake sidecar", kind: ours === undefined ? "add" : "update" }],
      path: p.config,
      before: cfgFile.raw,
      after: editJson(cfgFile, [edit]),
      description: `Turn on the Conveno sidecar in Antigravity's config (sidecars.${SIDECAR_ID}.enabled).`,
    });
  }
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
    (r) => r === PERMISSION_RULE,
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
      description: `Remove the ${PERMISSION_RULE} permission.`,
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

  const sidecarFile = await loadJson(p.sidecar);
  if (sidecarFile.raw !== null) {
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.sidecar,
      before: sidecarFile.raw,
      after: "",
      deleteFile: true,
      description: "Remove the Conveno wake sidecar.",
    });
  }
  const cfgFile = await loadJson(p.config);
  const sidecars = sidecarsOf(cfgFile.value, p.config);
  if (SIDECAR_ID in sidecars) {
    const onlyOurs =
      Object.keys(sidecars).length === 1 && !existedBefore(baseline?.get(p.config), ["sidecars"]);
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.config,
      before: cfgFile.raw,
      after: editJson(cfgFile, [
        { path: onlyOurs ? ["sidecars"] : ["sidecars", SIDECAR_ID], value: undefined },
      ]),
      description: "Turn off the Conveno sidecar in Antigravity's config.",
    });
  }
  return changes;
}

/** Tell the wake sidecar which conversation this session is. Never throws. */
async function noteConversation(input: unknown, ctx: HookContext): Promise<void> {
  try {
    const id = isObject(input) ? input.conversationId : undefined;
    if (typeof id !== "string") return;
    const session = await ownSession(ctx);
    if (session) await recordConversation(session.id, id);
  } catch {
    // never fail a hook over this
  }
}

const isHookEvent = (e: string): e is HookEvent => (HOOK_EVENTS as readonly string[]).includes(e);

/**
 * - SessionStart, PreInvocation: both accept `injectSteps`. An injected system message stays in the
 *   conversation, so a step is added only when a message is waiting.
 * - Stop: records the turn end. With messages waiting, after a turn that ended on its
 *   own (`terminationReason` `model_stop`, no `error`), `{"decision":"continue","reason":"<text>"}`
 *   re-enters the loop and `reason` becomes a system message. The input has no loop-guard flag and
 *   Antigravity has no idle wake, so a message that arrives during a continued turn is delivered
 *   at its end; Conveno's auto-mode limit bounds the chain. While background tasks still run
 *   (`fullyIdle` false) the agent is not done, so nothing is recorded or delivered yet: another
 *   Stop follows when they finish.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (!isHookEvent(event)) return EMPTY;
  await noteConversation(input, ctx);
  if (event === "Stop") {
    const stop = isObject(input) ? input : {};
    if (stop.fullyIdle === false) return EMPTY;
    const completed =
      (stop.terminationReason === undefined || stop.terminationReason === "model_stop") &&
      (stop.error === undefined || stop.error === "");
    const reason = await endTurnContinuation(ctx, { allowContinue: completed });
    if (reason === null) return EMPTY;
    return { stdout: JSON.stringify({ decision: "continue", reason }), exitCode: 0 };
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
  delivery: (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true }),
  detect,
  plan,
  uninstallPlan,
  hook,
};

export default antigravityAdapter;
