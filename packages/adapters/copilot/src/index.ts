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
  ownSession,
  parseCliVersion,
  pendingHookContext,
  putInList,
  requeueOwnMessages,
  sameJson,
  waitForWorkBatch,
} from "@conveno/core";
import { EXTENSION_MARKER_PREFIX, extensionSource } from "./extension.js";

export const SERVER_NAME = "conveno";
/**
 * `sessionStart` adds context for the model; `userPromptSubmitted` marks the turn started (Copilot
 * drops its output); `permissionRequest` allows Conveno's own MCP tools without a prompt;
 * `postToolUse` adds waiting messages in the middle of a turn; `agentStop` ends a turn and
 * continues with waiting messages.
 */
export const HOOK_EVENTS = [
  "sessionStart",
  "userPromptSubmitted",
  "permissionRequest",
  "postToolUse",
  "agentStop",
] as const;
/** Events an older Conveno wrote and this one removes: `preToolUse` failed closed for every tool. */
const LEGACY_EVENTS = ["preToolUse"] as const;
/** The extension's listener: `conveno hook copilot Listen`. Not a Copilot hook event, so not in the hook file. */
export const LISTEN_EVENT = "Listen";
/** The extension's call when `session.send` failed after Listen handed it messages. */
export const REQUEUE_EVENT = "Requeue";
/** First line of Listen's output: the ids of the handed-over messages. The extension strips it. */
export const IDS_LEAD = "#conveno-ids";
/** The listener gives up on its own after this long; the extension starts a new one at the next idle. */
export const LISTEN_MAX_MS = 6 * 3600 * 1000;
/** How long Listen looks for its session: the extension can start before the MCP server registers it. */
export const LISTEN_REGISTER_WAIT_MS = 60_000;
const LISTEN_REGISTER_POLL_MS = 1_000;
/** Asked by `conveno init` before the extension and `experimental` are set up. Default no. */
export const IDLE_WAKE_OPTION = "copilot-idle-wake";
export const IDLE_WAKE_QUESTION =
  "Copilot idle wake needs Copilot's experimental mode, which also turns on its other experimental features. Turn it on?";
type HookEvent = (typeof HOOK_EVENTS)[number];
/** Seconds. The default is 30; hooks run before the model turn, so keep this short. */
export const HOOK_TIMEOUT_SECONDS = 5;
/** Our own hook file inside `~/.copilot/hooks/`, which Copilot reads as every `*.json` there. */
export const HOOK_FILE = "conveno.json";

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/** `COPILOT_HOME` moves every Copilot CLI file; it defaults to `~/.copilot`. */
function paths(env: AdapterEnv): {
  mcp: string;
  hooks: string;
  settings: string;
  extension: string;
  marker: string;
} {
  const dir = env.env.COPILOT_HOME || join(env.home, ".copilot");
  const extDir = join(dir, "extensions", "conveno");
  return {
    mcp: join(dir, "mcp-config.json"),
    hooks: join(dir, "hooks", HOOK_FILE),
    // `experimental` lives in settings.json (Copilot CLI 1.0.92 and later), not config.json.
    settings: join(dir, "settings.json"),
    extension: join(extDir, "extension.mjs"),
    marker: join(extDir, EXPERIMENTAL_MARKER_FILE),
  };
}

/**
 * Written next to the extension when Conveno turned `experimental` on, so uninstall turns it off
 * again only then. A user who had it on already keeps it.
 */
export const EXPERIMENTAL_MARKER_FILE = "set-experimental";
const MARKER_TEXT =
  "Conveno turned on the experimental setting of Copilot CLI so the Conveno extension loads. `conveno uninstall` turns it off again and removes this file.\n";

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
 * `permissionRequest` carries a matcher, so it runs only for Conveno's own tools.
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
    ...(event === "permissionRequest" ? { matcher: OWN_TOOL_MATCHER } : {}),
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
  /(^|\s)hook copilot (sessionStart|userPromptSubmitted|permissionRequest|preToolUse|postToolUse|agentStop)$/.test(
    cmd.trim(),
  );

const isOurEntry = (e: unknown): boolean =>
  isObject(e) && [e.bash, e.powershell, e.command].some(isOurCommand);

function entriesOf(hooks: JsonObject, event: string): unknown[] {
  const g = hooks[event];
  return Array.isArray(g) ? g : [];
}

function hasExactHook(hooks: JsonObject, event: HookEvent, want: JsonObject): boolean {
  return entriesOf(hooks, event).some(
    (e) =>
      isObject(e) &&
      e.bash === want.bash &&
      e.powershell === want.powershell &&
      e.matcher === want.matcher,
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
  const configPaths = [p.mcp, p.hooks, p.settings, p.extension];
  try {
    const r = await env.exec("copilot", ["--version"]);
    if (r.code !== 0) return { installed: false, configPaths };
    const version = versionOf(r.stdout);
    return { installed: true, binary: "copilot", ...(version ? { version } : {}), configPaths };
  } catch {
    return { installed: false, configPaths };
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** The extension file, and `experimental` with the marker that says Conveno set it. */
async function planExtension(env: AdapterEnv): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const want = extensionSource(env.conveno.command);
  const before = await readText(p.extension);
  if (before !== want) {
    if (before !== null && !before.startsWith(EXTENSION_MARKER_PREFIX)) {
      throw new Error(
        `${p.extension} exists and was not written by Conveno. Move or rename it, then run conveno again. The file was not changed.`,
      );
    }
    changes.push({
      component: "hooks",
      kind: before === null ? "add" : "update",
      parts: [{ name: "extension file", kind: before === null ? "add" : "update" }],
      path: p.extension,
      before,
      after: want,
      pruneEmptyDir: true,
      description: `${before === null ? "Add" : "Update"} the Conveno extension for Copilot CLI. It wakes an idle session when a message arrives.`,
    });
  }

  const settings = await loadJson(p.settings);
  if (settings.value.experimental !== true) {
    changes.push({
      component: "hooks",
      kind: "update",
      parts: [{ name: "experimental setting", kind: "update" }],
      path: p.settings,
      before: settings.raw,
      after: editJson(settings, [{ path: ["experimental"], value: true }]),
      description:
        "Turn on Copilot CLI's experimental mode (\"experimental\": true). Copilot loads extensions only in that mode. It also enables Copilot's other experimental features. `conveno uninstall` turns it off again.",
    });
    // The marker records that Conveno, not the user, turned it on.
    if ((await readText(p.marker)) === null) {
      changes.push({
        component: "hooks",
        kind: "add",
        parts: [{ name: "experimental marker", kind: "add" }],
        path: p.marker,
        before: null,
        after: MARKER_TEXT,
        pruneEmptyDir: true,
        description:
          "Note that Conveno turned on experimental mode, so uninstall turns it off again.",
      });
    }
  }
  return changes;
}

async function uninstallExtension(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]> {
  const p = paths(env);
  const changes: ConfigChange[] = [];

  const ext = await readText(p.extension);
  if (ext?.startsWith(EXTENSION_MARKER_PREFIX)) {
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.extension,
      before: ext,
      after: "",
      deleteFile: true,
      pruneEmptyDir: true,
      description: "Remove the Conveno extension for Copilot CLI.",
    });
  }

  const marker = await readText(p.marker);
  if (marker !== null) {
    const settings = await loadJson(p.settings);
    // Only when Conveno set it (the marker) and the user has not turned it on before that.
    const userHadIt = existedBefore(baseline?.get(p.settings), ["experimental"]);
    if (settings.value.experimental === true && !userHadIt) {
      const rest = { ...settings.value };
      delete rest.experimental;
      const wasAbsent = baseline?.get(p.settings) === null;
      const emptied = Object.keys(rest).length === 0 && wasAbsent;
      changes.push({
        component: "hooks",
        kind: "remove",
        path: p.settings,
        before: settings.raw,
        after: emptied ? "" : editJson(settings, [{ path: ["experimental"], value: undefined }]),
        ...(emptied ? { deleteFile: true as const } : {}),
        description:
          'Turn off Copilot CLI\'s experimental mode, which Conveno turned on ("experimental": false by removing the key).',
      });
    }
    changes.push({
      component: "hooks",
      kind: "remove",
      path: p.marker,
      before: marker,
      after: "",
      deleteFile: true,
      pruneEmptyDir: true,
      description: "Remove the note that Conveno turned on experimental mode.",
    });
  }
  return changes;
}

/**
 * Is the idle-wake extension set up? Then `plan` keeps it up to date and `conveno init` does not
 * ask again.
 */
async function idleWakeEnabled(env: AdapterEnv): Promise<boolean> {
  return (await readText(paths(env).extension))?.startsWith(EXTENSION_MARKER_PREFIX) === true;
}

/**
 * `accept` lists the optional parts the user said yes to (`IDLE_WAKE_OPTION`). Without it the
 * extension and `experimental` are left out, unless the extension is already there.
 */
async function plan(
  env: AdapterEnv,
  opts: { accept?: readonly string[] } = {},
): Promise<ConfigChange[]> {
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
  const legacy = LEGACY_EVENTS.filter((e) => entriesOf(hooks, e).some(isOurEntry));
  if (missing.length > 0 || legacy.length > 0) {
    const edits: JsonEdit[] = [];
    if (hookFile.value.version === undefined) edits.push({ path: ["version"], value: 1 });
    for (const e of missing) {
      edits.push(...putInList(hooks[e], ["hooks", e], hookEntry(env, e), isOurEntry));
    }
    for (const e of legacy) edits.push(...dropFromList(hooks[e], ["hooks", e], isOurEntry));
    const installed = [...HOOK_EVENTS, ...LEGACY_EVENTS].some((e) =>
      entriesOf(hooks, e).some(isOurEntry),
    );
    changes.push({
      component: "hooks",
      kind: installed ? "update" : "add",
      parts: [...missing, ...legacy].map((e) => ({
        name: `${e} hook`,
        kind: installed ? "update" : "add",
      })),
      path: p.hooks,
      before: hookFile.raw,
      after: editJson(hookFile, edits),
      description:
        missing.length > 0
          ? `Add ${missing.join(", ")} hooks that deliver Conveno messages to Copilot CLI on the next turn and at the end of a turn.`
          : `Remove the old ${legacy.join(", ")} hook, which blocked every tool when conveno could not run.`,
    });
  }
  const extension =
    opts.accept?.includes(IDLE_WAKE_OPTION) === true || (await idleWakeEnabled(env));
  return [...changes, ...(extension ? await planExtension(env) : [])];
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
  for (const e of [...HOOK_EVENTS, ...LEGACY_EVENTS]) {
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
      description:
        "Remove the Conveno sessionStart, userPromptSubmitted, permissionRequest, postToolUse and agentStop hooks.",
    });
  }
  return [...changes, ...(await uninstallExtension(env, baseline))];
}

const isHookEvent = (e: string): e is HookEvent => (HOOK_EVENTS as readonly string[]).includes(e);

/** The tools Conveno's MCP server offers (packages/mcp). */
const OWN_TOOLS = [
  "whoami",
  "list_sessions",
  "send",
  "inbox",
  "ack",
  "rename",
  "set_status",
  "become_lead",
  "orchestrate",
  "handoff",
  "spawn_session",
] as const;

/**
 * The `permissionRequest` matcher: Conveno's own MCP tools. Copilot names an MCP tool there
 * `<server>/<tool>` and anchors the matcher as `^(?:...)$`, so another server whose name starts
 * with "conveno" never matches (docs hooks-reference "permissionRequest decision control";
 * the 1.0.63 bundle builds the name as `${t.serverName}/${toolName}` for `kind: "mcp"`).
 */
export const OWN_TOOL_MATCHER = `${SERVER_NAME}/(${OWN_TOOLS.join("|")})`;
const OWN_TOOL_RE = new RegExp(`^(?:${OWN_TOOL_MATCHER})$`);

const isOwnTool = (name: unknown): boolean => typeof name === "string" && OWN_TOOL_RE.test(name);

/**
 * If Copilot sets `COPILOT_HOOK_DEPTH` on a run started from inside another hook or extension, that
 * run's hooks deliver nothing: those messages belong to the outer session. Depth 1 is the session
 * itself. Not found in the Copilot 1.0.63 bundle, so this guard may never fire.
 */
const nested = (): boolean => Number(process.env.COPILOT_HOOK_DEPTH ?? 0) > 1;

const field = (input: unknown, ...keys: string[]): unknown =>
  isObject(input) ? keys.map((k) => input[k]).find((v) => v !== undefined) : undefined;

/** Copilot's own id for the session: `sessionId` in every hook input and in the extension's. */
const copilotSessionId = (input: unknown): string | undefined => {
  const id = field(input, "sessionId", "session_id");
  return typeof id === "string" && id !== "" ? id : undefined;
};

/**
 * A hook runs under the Copilot process that hosts the session, so its pid finds the session. Record
 * Copilot's session id on it, so the extension's Listen and Requeue, which run under the extension's
 * own process, find it by that id. Best effort.
 */
async function recordSessionId(ctx: HookContext, id: string | undefined): Promise<void> {
  if (id === undefined) return;
  try {
    const session = await ownSession(ctx);
    if (session && session.nativeId !== id) {
      await ctx.client["session.setNative"]({ sessionId: session.id, nativeId: id });
    }
  } catch {
    // Never break the CLI.
  }
}

/**
 * Listen's session: the one that holds Copilot's session id. Until a hook has recorded that id, the
 * session is found by `copilotPid`, the CLI the extension was forked from, and the id is recorded
 * then. Looks again until the MCP server has registered the session or `LISTEN_REGISTER_WAIT_MS`
 * passes. False when there is none.
 */
async function claimSession(ctx: HookContext, id: string, copilotPid: unknown): Promise<boolean> {
  const until = Date.now() + LISTEN_REGISTER_WAIT_MS;
  for (;;) {
    try {
      if (await ownSession({ ...ctx, nativeId: id })) return true;
      if (typeof copilotPid === "number" && Number.isInteger(copilotPid) && copilotPid > 0) {
        const { nativeId: _, ...byPid } = ctx;
        const session = await ownSession({ ...byPid, hostPid: copilotPid });
        if (session) {
          await ctx.client["session.setNative"]({ sessionId: session.id, nativeId: id });
          return true;
        }
      }
    } catch {
      return false;
    }
    if (Date.now() + LISTEN_REGISTER_POLL_MS > until) return false;
    if (ctx.isAlive && !ctx.isAlive(ctx.hostPid)) return false;
    await new Promise((r) => setTimeout(r, LISTEN_REGISTER_POLL_MS));
  }
}

/**
 * - sessionStart: waiting messages as `{ "additionalContext": "<text>" }`, added as a first message
 *   of the session.
 * - userPromptSubmitted: marks the turn started. Nothing is delivered: Copilot drops the output of
 *   command `userPromptSubmitted` hooks (docs hooks-reference, `userPromptSubmitted` note), so a
 *   message taken there would be lost.
 * - permissionRequest: `{ "behavior": "allow" }` for Conveno's own MCP tools, so a session never
 *   waits on a prompt to read or send a message. Its matcher keeps it to those tools, and a failing
 *   `permissionRequest` hook falls through to the normal prompt (only exit 2 denies).
 * - postToolUse: waiting messages as `additionalContext`, which Copilot appends to the tool result
 *   so the model sees them on the same turn (10 KB cap).
 * - agentStop: records the turn end. With messages waiting, `decision: "block"` with
 *   the framed messages as `reason`, which Copilot runs as another turn. Like Codex, Copilot has no
 *   idle wake, so this also happens when `stop_hook_active` is set; Copilot ends the chain after 8
 *   blocks in a row, and Conveno's auto-mode limit bounds it before that.
 * - Listen: the extension's idle-wake listener. Waits for work and prints `#conveno-ids <id>,<id>`
 *   and then the framed messages (plain text, exit 0); the extension strips the first line and sends
 *   the rest with `session.send`. Nothing when it stops for any other reason.
 * - Requeue: the extension's `session.send` failed; puts the messages (`ids` in the input) back to queued.
 * The hooks record Copilot's `sessionId` on the session; Listen and Requeue run under the
 * extension's process, not Copilot's, so they find the session by that id.
 * Never throws and never writes to stderr: any failure means "deliver nothing this time".
 */
/**
 * Copilot caps a hook's `additionalContext` at 10 KB (docs hooks-reference, `postToolUse`). The
 * budget counts characters, so 4,500 keeps text of up to two UTF-8 bytes a character under it.
 * Messages past it stay queued for the next tool call or turn end.
 */
const CONTEXT_MAX_CHARS = 4_500;

async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  if (nested()) return EMPTY;
  const id = copilotSessionId(input);
  if (event === LISTEN_EVENT) {
    if (id === undefined) return EMPTY;
    if (!(await claimSession(ctx, id, field(input, "copilotPid")))) return EMPTY;
    const r = await waitForWorkBatch({ ...ctx, nativeId: id }, { maxMs: LISTEN_MAX_MS });
    if (r === null) return EMPTY;
    const ids = r.batch.messages.map((m) => m.id);
    const head = ids.length > 0 ? `${IDS_LEAD} ${ids.join(",")}\n` : "";
    return { stdout: head + r.batch.text, exitCode: 0 };
  }
  if (event === REQUEUE_EVENT) {
    if (id !== undefined) await requeue({ ...ctx, nativeId: id }, input);
    return EMPTY;
  }
  if (!isHookEvent(event)) return EMPTY;
  if (event === "permissionRequest") {
    if (!isOwnTool(field(input, "toolName", "tool_name"))) return EMPTY;
    return { stdout: JSON.stringify({ behavior: "allow" }), exitCode: 0 };
  }
  await recordSessionId(ctx, id);
  if (event === "userPromptSubmitted") {
    await startTurn(ctx);
    return EMPTY;
  }
  if (event === "agentStop") {
    const reason = await endTurnContinuation(ctx);
    if (reason === null) return EMPTY;
    return { stdout: JSON.stringify({ decision: "block", reason }), exitCode: 0 };
  }
  const additionalContext = await pendingHookContext(ctx, { maxChars: CONTEXT_MAX_CHARS });
  if (additionalContext === null) return EMPTY;
  return { stdout: JSON.stringify({ additionalContext }), exitCode: 0 };
}

/** A typed prompt starts a turn: the session is busy, and what it sends starts a new chain. */
async function startTurn(ctx: HookContext): Promise<void> {
  try {
    const session = await ownSession(ctx);
    if (session) await ctx.client["turn.start"]({ sessionId: session.id });
  } catch {
    // An older daemon has no turn.start.
  }
}

/**
 * `Requeue`: sending failed, so the messages go back to queued for the next turn. Copilot may be
 * exiting and have unregistered the session already, so a session that just went offline counts.
 */
async function requeue(ctx: HookContext, input: unknown): Promise<void> {
  const ids = field(input, "ids");
  if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string")) return;
  await requeueOwnMessages(ctx, ids as never);
}

/**
 * Things `conveno doctor` should tell the user about the idle-wake extension: Copilot asks once
 * before it starts an extension (docs cli-command-reference, extensions: "Each extension requires
 * approval before it launches"), and with `extensions.enabled` false in settings.json (docs
 * cli-config-dir-reference, `extensions/`) it never starts. Empty without the extension.
 */
async function doctorNotes(env: AdapterEnv): Promise<string[]> {
  if (!(await idleWakeEnabled(env))) return [];
  const notes = [
    "Copilot asks once to approve the Conveno extension. Approve it, or idle sessions do not wake.",
  ];
  try {
    const settings = (await loadJson(paths(env).settings)).value;
    const ext = settings.extensions;
    if (isObject(ext) && ext.enabled === false) {
      notes.push(
        'Copilot extensions are off ("extensions": { "enabled": false } in settings.json), so idle sessions do not wake. Turn them on with /extensions in Copilot.',
      );
    }
  } catch {
    // A settings file Copilot cannot read is Copilot's to report.
  }
  return notes;
}

export const copilotAdapter: Adapter & Required<Pick<Adapter, "optional" | "doctorNotes">> = {
  cli: "copilot",
  displayName: "GitHub Copilot CLI",
  deliveryTier: "next_turn",
  delivery: (): DeliveryCapabilities => ({ nextTurn: true, endOfTurn: true, idleWake: true }),
  detect,
  plan,
  uninstallPlan,
  hook,
  listenEvents: [LISTEN_EVENT],
  optional: [{ id: IDLE_WAKE_OPTION, question: IDLE_WAKE_QUESTION, enabled: idleWakeEnabled }],
  doctorNotes,
};

export default copilotAdapter;
