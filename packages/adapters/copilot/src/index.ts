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
  pendingHookContext,
  putInList,
  sameJson,
  startTurnContext,
} from "@conveno/core";

export const SERVER_NAME = "conveno";
/**
 * `sessionStart` and `userPromptSubmitted` add context for the model; `agentStop` ends a turn and,
 * in auto mode, continues with waiting messages.
 */
export const HOOK_EVENTS = ["sessionStart", "userPromptSubmitted", "agentStop"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
/** Seconds. The default is 30; hooks run before the model turn, so keep this short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/** Our own hook file inside `~/.copilot/hooks/`, which Copilot reads as every `*.json` there. */
export const HOOK_FILE = "conveno.json";

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/** `COPILOT_HOME` moves every Copilot CLI file; it defaults to `~/.copilot`. */
function paths(env: AdapterEnv): { mcp: string; hooks: string } {
  const dir = env.env.COPILOT_HOME || join(env.home, ".copilot");
  return { mcp: join(dir, "mcp-config.json"), hooks: join(dir, "hooks", HOOK_FILE) };
}

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * Quote one word for the hook's `bash` field: POSIX single quotes. Windows paths use forward
 * slashes, which every shell and Windows API accepts.
 */
function bashWord(arg: string): string {
  const word = arg.replace(/\\/g, "/");
  return SAFE_WORD.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Quote one word for the hook's `powershell` field: single quotes, doubled inside. */
function powershellWord(arg: string): string {
  const word = arg.replace(/\\/g, "/");
  return SAFE_WORD.test(word) ? word : `'${word.replace(/'/g, "''")}'`;
}

/**
 * The hook entry. Copilot runs `bash` on macOS and Linux and `powershell` on Windows, and takes
 * the command as one string, so both are written whatever the platform of this install: the file
 * then stays right if the home directory is shared with a Windows machine through WSL.
 */
function hookEntry(env: AdapterEnv, event: HookEvent): JsonObject {
  const words = [...env.conveno.command, "hook", "copilot", event];
  const ps = words.map(powershellWord);
  // PowerShell parses a line that starts with a quoted string as an expression; `&` runs it.
  const call = /^'/.test(ps[0] ?? "") ? "& " : "";
  return {
    type: "command",
    bash: words.map(bashWord).join(" "),
    powershell: call + ps.join(" "),
    timeoutSec: HOOK_TIMEOUT_SECONDS,
  };
}

const mcpArgs = (env: AdapterEnv): string[] => [...env.conveno.command, "mcp", "--cli", "copilot"];

/** The same shape `copilot mcp add` writes. */
const desiredServer = (env: AdapterEnv): JsonObject => {
  const [command = "conveno", ...args] = mcpArgs(env);
  return { tools: ["*"], type: "local", command, args };
};

/** Recognizes our hook command even if the conveno path changed since install. */
const isOurCommand = (cmd: unknown): boolean =>
  typeof cmd === "string" &&
  /(^|\s)hook copilot (sessionStart|userPromptSubmitted|agentStop)$/.test(cmd.trim());

const isOurEntry = (e: unknown): boolean =>
  isObject(e) && [e.bash, e.powershell, e.command].some(isOurCommand);

function entriesOf(hooks: JsonObject, event: string): unknown[] {
  const g = hooks[event];
  return Array.isArray(g) ? g : [];
}

function hasExactHook(hooks: JsonObject, event: HookEvent, want: JsonObject): boolean {
  return entriesOf(hooks, event).some(
    (e) => isObject(e) && e.bash === want.bash && e.powershell === want.powershell,
  );
}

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

/** `copilot --version` prints "GitHub Copilot CLI 1.0.117." with a full stop after the number. */
const versionOf = (stdout: string): string | undefined =>
  parseCliVersion(stdout)?.replace(/\.+$/, "");

async function detect(env: AdapterEnv): Promise<Detection> {
  const p = paths(env);
  const configPaths = [p.mcp, p.hooks];
  try {
    const r = await env.exec("copilot", ["--version"]);
    if (r.code !== 0) return { installed: false, configPaths };
    const version = versionOf(r.stdout);
    return { installed: true, binary: "copilot", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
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
      description: `Register the "${SERVER_NAME}" MCP server for Copilot CLI (conveno mcp --cli copilot).`,
      viaCommand: ["copilot", "mcp", "add", SERVER_NAME, "--", ...mcpArgs(env)],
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
      description: `Add ${missing.join(", ")} hooks that deliver Conveno messages to Copilot CLI on the next turn and, in auto mode, at the end of a turn.`,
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
      viaCommand: ["copilot", "mcp", "remove", SERVER_NAME],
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
      description: "Remove the Conveno sessionStart, userPromptSubmitted and agentStop hooks.",
    });
  }
  return changes;
}

const isHookEvent = (e: string): e is HookEvent => (HOOK_EVENTS as readonly string[]).includes(e);

/**
 * - sessionStart, userPromptSubmitted: `{ "additionalContext": "<text>" }`. `sessionStart` adds it
 *   as a first message of the session; `userPromptSubmitted` adds it to the prompt being submitted
 *   and marks the turn started.
 * - agentStop: records the turn end. In auto mode with messages waiting, `decision: "block"` with
 *   the framed messages as `reason`, which Copilot runs as another turn. Like Codex, Copilot has no
 *   idle wake, so this also happens when `stop_hook_active` is set; Copilot ends the chain after 8
 *   blocks in a row, and Conveno's auto-mode limit bounds it before that.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
async function hook(event: string, _input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (!isHookEvent(event)) return EMPTY;
  if (event === "agentStop") {
    const reason = await endTurnContinuation(ctx);
    if (reason === null) return EMPTY;
    return { stdout: JSON.stringify({ decision: "block", reason }), exitCode: 0 };
  }
  const additionalContext =
    event === "sessionStart" ? await pendingHookContext(ctx) : await startTurnContext(ctx);
  if (additionalContext === null) return EMPTY;
  return { stdout: JSON.stringify({ additionalContext }), exitCode: 0 };
}

export const copilotAdapter: Adapter = {
  cli: "copilot",
  displayName: "GitHub Copilot CLI",
  deliveryTier: "next_turn",
  delivery: (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: false }),
  detect,
  plan,
  uninstallPlan,
  hook,
};

export default copilotAdapter;
