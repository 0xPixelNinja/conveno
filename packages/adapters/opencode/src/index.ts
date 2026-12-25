import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  type Adapter,
  type AdapterEnv,
  type ConfigChange,
  type ConvenoClient,
  type DeliveryCapabilities,
  type Detection,
  dataDir,
  endTurnContinuation,
  type HookContext,
  type HookOutput,
  hostAlive,
  openCodeWindowOpen,
  ownSession,
  parseCliVersion,
  startTurnContext,
  type TurnEndNote,
  type TurnReport,
  waitForWork,
  webUse,
} from "@conveno/core";
import {
  applyEdits,
  findNodeAtLocation,
  getNodeValue,
  modify,
  type Node,
  type ParseError,
  parse,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";
import { formNeed, type MappedNeed, type NeedAnswer, permissionNeed } from "./needs.js";
import { PLUGIN_MARKER_PREFIX, pluginSource, tuiPluginSource } from "./plugin.js";

const SERVER_NAME = "conveno";
const FORMAT = { insertSpaces: true, tabSize: 2, eol: "\n" } as const;

/**
 * Set or delete one key in the file's own text. Inserting or deleting a key with formatting on
 * reformats the whole line it sits on, so `format` is only for text we wrote: a new file or a
 * replaced entry. Everything else of the user's stays byte for byte.
 */
function editKey(text: string, path: string[], value: unknown, format: boolean): string {
  return applyEdits(text, modify(text, path, value, format ? { formattingOptions: FORMAT } : {}));
}

/** Delete `path`, then each parent left empty by it (they were only there for our entry). */
function removeKey(text: string, path: string[]): string {
  let out = editKey(text, path, undefined, false);
  for (let n = path.length - 1; n > 0; n--) {
    const parent = path.slice(0, n);
    const value = getNodeValue(findNodeAtLocation(parseTree(out) as Node, parent) as Node);
    if (Object.keys(value as object).length > 0) break;
    out = editKey(out, parent, undefined, false);
  }
  return out;
}

interface ConfigFile {
  path: string;
  /** Current text, or null when the file does not exist. */
  text: string | null;
}

interface ServerEntry {
  type: "local";
  command: string[];
}

/**
 * The oldest OpenCode Conveno supports: 2.2.1 is the first release with the `experimental.idle`
 * plugin hook (it is not in 2.2.0's `packages/plugin/src/promise/session.ts`). There were no 2.0.x
 * or 2.1.x releases; OpenCode 1 is not supported.
 */
export const MIN_VERSION: readonly [number, number, number] = [2, 2, 1];

/**
 * The global config directory: `OPENCODE_CONFIG_DIR` when it is an absolute path (OpenCode then
 * reads its config and plugins there instead, `packages/util/src/global.ts` at v2.4.5), else
 * `$XDG_CONFIG_HOME/opencode` when XDG_CONFIG_HOME is an absolute path, else `~/.config/opencode`.
 */
function configDir(env: AdapterEnv): string {
  const own = env.env.OPENCODE_CONFIG_DIR;
  if (own && isAbsolute(own)) return own;
  const xdg = env.env.XDG_CONFIG_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(env.home, ".config");
  return join(base, "opencode");
}

/** `OPENCODE_CONFIG` names one config file; when set it is the only file we touch. */
const customConfig = (env: AdapterEnv): string | undefined => env.env.OPENCODE_CONFIG || undefined;

/**
 * `OPENCODE_CONFIG` when set. Otherwise an existing opencode.jsonc, then opencode.json, else a
 * new opencode.json in the config directory.
 */
async function locateConfig(env: AdapterEnv): Promise<ConfigFile> {
  const custom = customConfig(env);
  if (custom) {
    try {
      return { path: custom, text: await readFile(custom, "utf8") };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      return { path: custom, text: null };
    }
  }
  const dir = configDir(env);
  for (const name of ["opencode.jsonc", "opencode.json"]) {
    const path = join(dir, name);
    try {
      return { path, text: await readFile(path, "utf8") };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  return { path: join(dir, "opencode.json"), text: null };
}

function parseConfig(file: ConfigFile): Record<string, unknown> {
  if (file.text === null || file.text.trim() === "") return {};
  const errors: ParseError[] = [];
  const value: unknown = parse(file.text, errors, { allowTrailingComma: true });
  const first = errors[0];
  if (first) {
    throw new Error(
      `Cannot read ${file.path}: ${printParseErrorCode(first.error)} at offset ${first.offset}. ` +
        "Fix the syntax or move the file aside, then run conveno again. The file was not changed.",
    );
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `Cannot read ${file.path}: the top level must be a JSON object. The file was not changed.`,
    );
  }
  return value as Record<string, unknown>;
}

function serverEntry(env: AdapterEnv): ServerEntry {
  return { type: "local", command: [...env.conveno.command, "mcp", "--cli", "opencode"] };
}

function parseVersion(text: string): [number, number, number] | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function atLeast(v: readonly [number, number, number], min: readonly [number, number, number]) {
  for (let i = 0; i < 3; i++) {
    if ((v[i] as number) !== (min[i] as number)) return (v[i] as number) > (min[i] as number);
  }
  return true;
}

const supported = (v: [number, number, number]): boolean => atLeast(v, MIN_VERSION);

async function installedVersion(env: AdapterEnv): Promise<[number, number, number] | undefined> {
  try {
    const res = await env.exec("opencode", ["--version"]);
    return res.code === 0 ? parseVersion(res.stdout) : undefined;
  } catch {
    return undefined;
  }
}

/** The entry an OpenCode 1 setup wrote directly under `mcp`. OpenCode 2 still reads it, so it is removed. */
function legacyEntry(config: Record<string, unknown>): unknown {
  const mcp = config.mcp;
  if (mcp === null || typeof mcp !== "object" || Array.isArray(mcp)) return undefined;
  return (mcp as Record<string, unknown>)[SERVER_NAME];
}

const ENTRY_PATH = ["mcp", "servers", SERVER_NAME];
const LEGACY_PATH = ["mcp", SERVER_NAME];

function sameEntry(found: unknown, want: ServerEntry): boolean {
  if (found === null || typeof found !== "object") return false;
  const f = found as { type?: unknown; command?: unknown; disabled?: unknown };
  return (
    f.type === want.type &&
    f.disabled !== true &&
    Array.isArray(f.command) &&
    f.command.length === want.command.length &&
    f.command.every((c, i) => c === want.command[i])
  );
}

function servers(config: Record<string, unknown>): Record<string, unknown> | undefined {
  const mcp = config.mcp;
  if (mcp === null || typeof mcp !== "object" || Array.isArray(mcp)) return undefined;
  const s = (mcp as Record<string, unknown>).servers;
  if (s === null || typeof s !== "object" || Array.isArray(s)) return undefined;
  return s as Record<string, unknown>;
}

async function detect(env: AdapterEnv): Promise<Detection> {
  // The file setup will edit: the one that exists, else the one it would create.
  const configPaths = [
    (await locateConfig(env).catch(() => undefined))?.path ?? join(configDir(env), "opencode.json"),
  ];
  try {
    const res = await env.exec("opencode", ["--version"]);
    if (res.code !== 0) return { installed: false, configPaths };
    const version = parseCliVersion(res.stdout);
    return { installed: true, binary: "opencode", configPaths, ...(version ? { version } : {}) };
  } catch {
    return { installed: false, configPaths };
  }
}

/* ---------- plugin ---------- */

/**
 * The first OpenCode where Conveno can open a session in a window that is on its home screen: the
 * terminal plugin (`tui.js`) is written for this version and newer, and live-tested on 2.4.5 and
 * 2.4.6. An older OpenCode gets the server plugin only. `compat.json` is left alone: 2.2.1 is
 * still the minimum for everything else.
 */
const WAKE_HOME_VERSION: readonly [number, number, number] = [2, 4, 5];

/** `<config dir>/plugins/`, the global plugin folder OpenCode loads. */
const pluginsDir = (env: AdapterEnv): string => join(configDir(env), "plugins");
/** Conveno's own folder in it: `index.js` for the server, `tui.js` for each terminal window. */
const pluginDir = (env: AdapterEnv): string => join(pluginsDir(env), "conveno");
const serverPath = (env: AdapterEnv): string => join(pluginDir(env), "index.js");
const tuiPath = (env: AdapterEnv): string => join(pluginDir(env), "tui.js");
/** The single file Conveno 0.2 and earlier wrote. A folder and this file would load twice. */
const oldPluginPath = (env: AdapterEnv): string => join(pluginsDir(env), "conveno.js");

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * `pruneEmptyDir` for a file Conveno writes into its own plugin folder: uninstall takes the folder
 * away again when it is empty, and the `plugins` folder too when Conveno made that as well.
 */
function pruneNew(env: AdapterEnv): { pruneEmptyDir: number } | Record<string, never> {
  if (existsSync(pluginDir(env))) return {};
  return { pruneEmptyDir: existsSync(pluginsDir(env)) ? 1 : 2 };
}

/**
 * One file of the plugin folder: written when it differs, never over a file Conveno did not write.
 * A file Conveno wrote for an OpenCode that cannot use it (`want` null) is removed.
 */
async function planFile(
  env: AdapterEnv,
  path: string,
  want: string | null,
  part: "server part" | "window part",
  what: string,
  folderIsNew: boolean,
): Promise<ConfigChange[]> {
  const before = await readText(path);
  if (before === want) return [];
  if (before !== null && !before.startsWith(PLUGIN_MARKER_PREFIX)) {
    throw new Error(
      `${path} exists and was not written by Conveno. Move or rename it, then run conveno again. The file was not changed.`,
    );
  }
  if (want === null) {
    return [
      {
        component: "hooks",
        kind: "update",
        parts: [{ name: "plugin file", kind: "update" }],
        path,
        before,
        after: "",
        deleteFile: true,
        description: `Remove the ${part} of the Conveno plugin for OpenCode, which this version cannot use.`,
      },
    ];
  }
  const kind = before === null ? "add" : "update";
  return [
    {
      component: "hooks",
      kind,
      parts: [{ name: "plugin file", kind }],
      path,
      before,
      after: want,
      ...(before === null && folderIsNew ? pruneNew(env) : {}),
      description: `${kind === "add" ? "Add" : "Update"} the ${part} of the Conveno plugin for OpenCode. ${what}.`,
    },
  ];
}

/**
 * The plugin, for a known supported version. An unknown version gets none rather than a file that
 * might not load. The single `plugins/conveno.js` an older Conveno wrote moves into the folder
 * (it goes first, so the plugin never loads twice); an OpenCode older than 2.4.5 gets no
 * terminal part.
 */
async function planPlugin(
  env: AdapterEnv,
  version: [number, number, number] | undefined,
): Promise<ConfigChange[]> {
  if (version === undefined) return [];
  const changes: ConfigChange[] = [];
  const old = await readText(oldPluginPath(env));
  if (old?.startsWith(PLUGIN_MARKER_PREFIX)) {
    changes.push({
      component: "hooks",
      kind: "update",
      parts: [{ name: "plugin file", kind: "update" }],
      path: oldPluginPath(env),
      before: old,
      after: "",
      deleteFile: true,
      description: "Move the Conveno plugin for OpenCode into its own folder.",
    });
  }
  const first = !existsSync(pluginDir(env));
  changes.push(
    ...(await planFile(
      env,
      serverPath(env),
      pluginSource(env.conveno.command),
      "server part",
      "It hands waiting messages to a session when its turn ends or while it is idle",
      first,
    )),
  );
  const tui = atLeast(version, WAKE_HOME_VERSION) ? tuiPluginSource(env.conveno.command) : null;
  changes.push(
    ...(await planFile(
      env,
      tuiPath(env),
      tui,
      "window part",
      "It opens a session when a message comes for a window that is still on its home screen",
      first,
    )),
  );
  return changes;
}

/** Removes the plugin: the folder's files, and the single file an older Conveno wrote. */
async function uninstallPlugin(env: AdapterEnv): Promise<ConfigChange[]> {
  const out: ConfigChange[] = [];
  for (const path of [serverPath(env), tuiPath(env), oldPluginPath(env)]) {
    const before = await readText(path);
    if (before === null || !before.startsWith(PLUGIN_MARKER_PREFIX)) continue;
    out.push({
      component: "hooks",
      kind: "remove",
      path,
      before,
      after: "",
      deleteFile: true,
      // The folder goes with its last file, and the plugins folder when that is empty too.
      ...(path === oldPluginPath(env) ? {} : { pruneEmptyDir: 2 }),
      description: "Remove the Conveno plugin for OpenCode.",
    });
  }
  return out;
}

async function plan(env: AdapterEnv): Promise<ConfigChange[]> {
  const version = await installedVersion(env);
  return [...(await planMcp(env)), ...(await planPlugin(env, version))];
}

async function uninstallPlan(env: AdapterEnv): Promise<ConfigChange[]> {
  return [...(await uninstallMcp(env)), ...(await uninstallPlugin(env))];
}

async function planMcp(env: AdapterEnv): Promise<ConfigChange[]> {
  const file = await locateConfig(env);
  const config = parseConfig(file);
  const want = serverEntry(env);
  const current = servers(config)?.[SERVER_NAME];
  const legacy = legacyEntry(config);
  if (sameEntry(current, want) && legacy === undefined) return [];
  const fresh = file.text === null || file.text.trim() === "";
  let text = fresh ? "{}\n" : (file.text as string);
  // Keep exactly one conveno entry: drop the one an OpenCode 1 setup wrote under `mcp`.
  if (legacy !== undefined) text = editKey(text, LEGACY_PATH, undefined, fresh);
  let after = editKey(text, ENTRY_PATH, want, fresh || current !== undefined);
  if (!after.endsWith("\n")) after += "\n";
  const kind = current !== undefined || legacy !== undefined ? "update" : "add";
  return [
    {
      component: "mcp",
      kind,
      parts: [{ name: "MCP server", kind }],
      path: file.path,
      before: file.text,
      after,
      description: `Add the conveno MCP server (mcp.servers.${SERVER_NAME}) to the OpenCode global config`,
    },
  ];
}

async function uninstallMcp(env: AdapterEnv): Promise<ConfigChange[]> {
  const file = await locateConfig(env);
  if (file.text === null) return [];
  const config = parseConfig(file);
  let text = file.text;
  const removed: string[] = [];
  if (servers(config)?.[SERVER_NAME] !== undefined) {
    text = removeKey(text, ENTRY_PATH);
    removed.push(`mcp.servers.${SERVER_NAME}`);
  }
  if (legacyEntry(config) !== undefined) {
    text = removeKey(text, LEGACY_PATH);
    removed.push(`mcp.${SERVER_NAME}`);
  }
  if (removed.length === 0) return [];
  return [
    {
      component: "mcp",
      kind: "remove",
      path: file.path,
      before: file.text,
      after: text,
      description: `Remove the conveno MCP server (${removed.join(", ")}) from the OpenCode global config`,
    },
  ];
}

const EMPTY: HookOutput = { stdout: "", exitCode: 0 };

/**
 * How long a listener looks for its session. OpenCode 2's background service has a server for every
 * folder it loaded, and a folder's session registers only while a window is open there and goes
 * offline when the last one closes, so a listener waits for the next window instead of giving up.
 */
const LISTEN_REGISTER_WAIT_MS = 24 * 60 * 60_000;
const LISTEN_REGISTER_POLL_MS = 3_000;
/** First wait before a listener that lost the daemon tries again; doubles up to a minute. */
const LISTEN_RECONNECT_MS = 5_000;

const webNotes = () => webUse(dataDir(process.platform, process.env, homedir()));

/**
 * The person sent a prompt. With no terminal window in the folder it came from OpenCode's web page
 * or another client: the note keeps the folder's session listed (see `webUse`).
 */
async function noteWebUse(hostPid: unknown, directory: unknown): Promise<void> {
  if (typeof hostPid !== "number" || typeof directory !== "string" || directory === "") return;
  const open = await openCodeWindowOpen(directory).catch(() => undefined);
  if (open === false) await webNotes().mark(hostPid, directory);
}

/** The first prompt after a restart can come before the folder's MCP server started the daemon. */
async function hookWithoutDaemon(event: string, input: unknown): Promise<void> {
  if (event !== "Start" || typeof input !== "object" || input === null) return;
  const { hostPid, directory } = input as { hostPid?: unknown; directory?: unknown };
  await noteWebUse(hostPid, directory);
}

/**
 * Run by the plugin, never by OpenCode itself. Each prints the prompt to send as plain text, which
 * the plugin sends to the session with `ctx.session.prompt`. The terminal plugin (`tui.js`) runs
 * the same events for its window and adds `tuiPid`, its own process id; the hook then finds the
 * window's session by it, whatever other windows share the folder.
 * - Window: the terminal plugin reports where its window is (`sessionID` when it shows a
 *   conversation, none on the home screen). Makes sure the window has a session of its own.
 * - Idle: the session's turn ended. With messages waiting, the prompt to continue with.
 * - Stopped: the turn failed or the user interrupted it. Records the end and never continues.
 * - Listen: the background listener. Waits for work while the session is idle.
 * - Rearm: Listen after a server restart or a plugin reload, for a recent session of the folder
 *   that a window already holds. It never gives a conversation to a window.
 * - Start: the user sent a prompt. The session is busy and a new chain of messages starts. What waits
 *   for a next turn (notices held on purpose) is printed, for the plugin to steer into the turn.
 * - Report: how far the messages (`ids`) got: `delivered` (OpenCode put the prompt in front of the
 *   agent), `held` (queued behind a running turn) or `unknown` (sending failed and may have landed).
 * - Ask: a permission request or form (`kind`, `request`, `canAnswer`) waits on the person. Sets a
 *   need; when Conveno's screen can answer it, waits for the answer and prints the reply as JSON.
 * - Settled: the need (`needId`) was answered in OpenCode or cancelled (`reason`); clears it.
 * - Requeue: the server refused the prompt, or the user removed it from the queue; puts the
 *   messages (`ids` in the input) back to queued.
 * - Deleted: the OpenCode session was deleted; records that its turn is over. The window's Conveno
 *   session stays: it follows whichever OpenCode session the user is in next.
 * - Title: prints the session's Conveno name, which the plugin sets as the OpenCode session title.
 */
async function hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput> {
  // The plugin sends its folder: one server process hosts every folder, so the pid alone is
  // ambiguous.
  const dir =
    typeof input === "object" && input !== null
      ? (input as { directory?: unknown }).directory
      : undefined;
  if (typeof dir === "string" && dir !== "") ctx = { ...ctx, cwd: dir };
  // The plugin runs in the server process that hosts the MCP servers and sends its pid.
  const hostPid =
    typeof input === "object" && input !== null
      ? (input as { hostPid?: unknown }).hostPid
      : undefined;
  if (typeof hostPid === "number" && Number.isInteger(hostPid) && hostPid > 0) {
    ctx = { ...ctx, hostPid };
  }
  // The terminal plugin runs in the window itself and names it. The daemon keeps one session per
  // window, so two windows of one folder stay apart, and the listener ends with the window.
  const tuiPid =
    typeof input === "object" && input !== null
      ? (input as { tuiPid?: unknown }).tuiPid
      : undefined;
  if (typeof tuiPid === "number" && Number.isInteger(tuiPid) && tuiPid > 0) {
    ctx = { ...ctx, cli: ctx.cli ?? "opencode", windowPid: tuiPid, hostPid: tuiPid };
  }
  // The plugin names the OpenCode session; the daemon matches it to the right Conveno session.
  const native =
    typeof input === "object" && input !== null
      ? (input as { sessionID?: unknown }).sessionID
      : undefined;
  // The window is one session that follows the conversation. A session that finished a turn
  // (Idle, Stopped), the one the user just prompted (Start) and the newest one after a restart
  // (Rearm) are the one the user is in, so those may move the window to it; the rest only reach the
  // session that already holds the conversation.
  if (typeof native === "string" && native !== "") {
    ctx = {
      ...ctx,
      cli: ctx.cli ?? "opencode",
      nativeId: native,
      turnStart: event === "Idle" || event === "Stopped" || event === "Start" || event === "Rearm",
    };
  }
  // Re-arming keeps a conversation a window already holds armed; it never takes one for a window.
  if (event === "Rearm") ctx = { ...ctx, holderOnly: true };
  if (event === "Deleted") {
    await release(ctx, input);
    return EMPTY;
  }
  if (event === "Window") {
    // The terminal plugin says where its window is. Only a window gets here; an older daemon
    // that cannot tell windows apart answers with the folder's session, which changes nothing.
    await ownSession(ctx).catch(() => null);
    return EMPTY;
  }
  if (event === "Requeue") {
    await requeue(ctx, input);
    return EMPTY;
  }
  if (event === "Start") {
    await noteWebUse(ctx.hostPid, ctx.cwd);
    // The turn the person started also gets what waits for a next turn (held notices), which OpenCode has no prompt hook to add: the plugin sends it as a
    // steered prompt.
    const started: string[] = [];
    const text = await startTurnContext(
      ctx.client ? { ...ctx, client: recordIds(ctx.client, started) } : ctx,
    );
    if (text === null) return EMPTY;
    return {
      stdout: started.length > 0 ? `#conveno-ids ${started.join(",")}\n${text}` : text,
      exitCode: 0,
    };
  }
  if (event === "Report") {
    await reportState(ctx, input);
    return EMPTY;
  }
  if (event === "Ask") return ask(ctx, input);
  if (event === "Settled") {
    await settle(ctx, input);
    return EMPTY;
  }
  // Remember which messages a call hands over, so the plugin can give them back if sending fails.
  const ids: string[] = [];
  if (ctx.client) ctx = { ...ctx, client: recordIds(ctx.client, ids) };
  let text: string | null = null;
  const report = turnReport(input);
  if ((event === "Idle" || event === "Stopped") && ctx.hostPid !== undefined && ctx.cwd) {
    await webNotes().touch(ctx.hostPid, ctx.cwd);
  }
  if (event === "Idle") text = await endTurnContinuation(ctx, report ? { report } : {});
  else if (event === "Stopped") {
    await endTurnContinuation(ctx, { allowContinue: false, ...(report ? { report } : {}) });
  } else if (event === "Listen" || event === "Rearm") {
    text = await waitForWork(ctx, {
      // After a server restart the plugin arms before the MCP server has registered, and a folder
      // without a window has no session until one opens.
      registerWaitMs: LISTEN_REGISTER_WAIT_MS,
      registerPollMs: LISTEN_REGISTER_POLL_MS,
      reconnectMs: LISTEN_RECONNECT_MS,
    });
  } else if (event === "Title") text = await sessionName(ctx);
  if (text === null) return EMPTY;
  return { stdout: ids.length > 0 ? `#conveno-ids ${ids.join(",")}\n${text}` : text, exitCode: 0 };
}

/** The turn ends the daemon must not lose (`Adapter.turnEnd`): Idle and Stopped with an outcome. */
function turnEnd(event: string, input: unknown): TurnEndNote | undefined {
  if (event !== "Idle" && event !== "Stopped") return undefined;
  const report = turnReport(input);
  const native = (input as { sessionID?: unknown } | null)?.sessionID;
  if (!report || typeof native !== "string" || native === "") return undefined;
  return { nativeId: native, ...report };
}

const OUTCOMES: readonly TurnReport["outcome"][] = [
  "completed",
  "interrupted",
  "failed",
  "refused",
  "max_tokens",
];

/**
 * How the turn ended and the agent's last answer, as the plugin sends them with `Idle` and
 * `Stopped` (`outcome`, `finalText`, and `turnID`, the assistant message's id). Undefined from an
 * older plugin, which sends none: the call then only records the end.
 */
export function turnReport(input: unknown): TurnReport | undefined {
  const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const outcome = OUTCOMES.find((x) => x === o.outcome);
  if (outcome === undefined) return undefined;
  return {
    outcome,
    ...(typeof o.finalText === "string" ? { finalText: o.finalText } : {}),
    ...(typeof o.turnID === "string" ? { nativeTurnId: o.turnID } : {}),
  };
}

/** The client, with the ids of every message `turn.end` and `turn.wake` return copied into `ids`. */
function recordIds(client: ConvenoClient, ids: string[]): ConvenoClient {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (
        (prop !== "turn.end" && prop !== "turn.wake" && prop !== "message.deliver") ||
        typeof value !== "function"
      )
        return value;
      return async (...args: unknown[]) => {
        const r = await value.apply(target, args);
        for (const m of (r as { messages?: Array<{ id: string }> })?.messages ?? []) ids.push(m.id);
        return r;
      };
    },
  });
}

/**
 * `Deleted`: the OpenCode session is gone. If it is the one the window's session follows, its turn
 * (if any) is over. The window itself lives on, so the Conveno session is not removed.
 */
async function release(ctx: HookContext, input: unknown): Promise<void> {
  const id = (input as { sessionID?: unknown })?.sessionID;
  // Without the OpenCode session id the owner is ambiguous; never guess which one it was.
  if (typeof id !== "string" || id === "") return;
  await endTurnContinuation(ctx, { allowContinue: false });
}

const REPORT_STATES = new Set(["delivered", "held", "unknown"]);
const REPORT_DETAIL: Record<string, string> = {
  held: "OpenCode shows it at its next step",
  unknown: "OpenCode did not answer",
};

/** `Report`: how far messages handed to OpenCode got (PROTOCOL.md 5.11). */
async function reportState(ctx: HookContext, input: unknown): Promise<void> {
  try {
    const { ids, state } = (input ?? {}) as { ids?: unknown; state?: unknown };
    if (!Array.isArray(ids) || ids.length === 0 || typeof state !== "string") return;
    if (!REPORT_STATES.has(state)) return;
    const session = await ownSession(ctx);
    if (!session) return;
    const detail = REPORT_DETAIL[state];
    await ctx.client["message.report"]({
      sessionId: session.id,
      ids: ids.slice(0, 100) as never,
      state: state as "delivered" | "held" | "unknown",
      ...(detail ? { detail } : {}),
    });
  } catch {
    // An older daemon has no delivery states.
  }
}

/**
 * One `needs.wait`; the hook asks again until the need is answered or cleared. It stays under the
 * client's 5 s request timeout, or every wait would fail on the client side.
 */
const NEED_WAIT_MS = 4_000;
/** Wait before setting a need again after the daemon went away (it keeps needs in memory only). */
const NEED_RETRY_MS = 5_000;

function mapNeed(input: unknown): MappedNeed | undefined {
  const { kind, request, canAnswer } = (input ?? {}) as {
    kind?: unknown;
    request?: unknown;
    canAnswer?: unknown;
  };
  const answerable = canAnswer === true;
  if (kind === "permission") return permissionNeed(request, answerable);
  if (kind === "form") return formNeed(request, answerable);
  return undefined;
}

/**
 * `Ask`: show the request on Conveno's screen. Only a person answers it there; this hook never
 * decides anything itself. Prints the OpenCode reply when the person answered, else nothing.
 */
async function ask(ctx: HookContext, input: unknown): Promise<HookOutput> {
  const mapped = mapNeed(input);
  if (!mapped) return EMPTY;
  const session = await ownSession(ctx).catch(() => null);
  if (!session) return EMPTY;
  const set = () => ctx.client["needs.set"]({ sessionId: session.id, need: mapped.need });
  try {
    await set();
  } catch {
    // An older daemon has no needs; the request stays in OpenCode's own window.
    return EMPTY;
  }
  if (mapped.need.answerable !== "here") return EMPTY;
  // After a lost connection a "cleared" may mean the daemon restarted and forgot the need (needs
  // live in memory), so it is set again. Setting it in any other case would drop a given answer.
  let lost = false;
  for (;;) {
    if (!(await hostAlive(ctx))) return EMPTY;
    let r: { outcome: "answered" | "timeout" | "cleared"; answer?: NeedAnswer };
    try {
      r = await ctx.client["needs.wait"]({
        sessionId: session.id,
        id: mapped.need.id,
        timeoutMs: NEED_WAIT_MS,
      });
    } catch {
      lost = true;
      await new Promise((res) => setTimeout(res, NEED_RETRY_MS));
      continue;
    }
    if (r.outcome === "cleared" && lost) {
      lost = false;
      try {
        await set();
        continue;
      } catch {
        return EMPTY;
      }
    }
    lost = false;
    if (r.outcome === "timeout") continue;
    if (r.outcome !== "answered" || !r.answer) return EMPTY;
    const reply = mapped.reply(r.answer);
    if (!reply) return EMPTY;
    return { stdout: JSON.stringify(reply), exitCode: 0 };
  }
}

const SETTLE_REASONS = new Set(["answered_elsewhere", "expired", "cancelled"]);

/** `Settled`: the request was answered in OpenCode's window or went away, so the need is over. */
async function settle(ctx: HookContext, input: unknown): Promise<void> {
  try {
    const { needId, reason } = (input ?? {}) as { needId?: unknown; reason?: unknown };
    if (typeof needId !== "string" || needId === "") return;
    const session = await ownSession(ctx);
    if (!session) return;
    await ctx.client["needs.clear"]({
      sessionId: session.id,
      id: needId,
      reason:
        typeof reason === "string" && SETTLE_REASONS.has(reason)
          ? (reason as "answered_elsewhere" | "expired" | "cancelled")
          : "cancelled",
    });
  } catch {
    // An older daemon has no needs.
  }
}

/** `Requeue`: sending the prompt failed, so the messages go back to queued for the next turn. */
async function requeue(ctx: HookContext, input: unknown): Promise<void> {
  try {
    const ids = (input as { ids?: unknown })?.ids;
    if (!Array.isArray(ids) || ids.length === 0) return;
    const session = await ownSession(ctx);
    if (!session) return;
    await ctx.client["message.requeue"]({ sessionId: session.id, ids: ids as never });
  } catch {
    // Nothing more to do; the daemon's own recovery covers a stuck message.
  }
}

async function sessionName(ctx: HookContext): Promise<string | null> {
  try {
    const session = await ownSession(ctx);
    return session?.name ? session.name : null;
  } catch {
    return null;
  }
}

/** Only the plugin delivers, from OpenCode 2.2.1; it adds nothing to a prompt the user types. */
function delivery(detection: Detection): DeliveryCapabilities {
  const v = detection.version === undefined ? undefined : parseVersion(detection.version);
  const ok = v !== undefined && supported(v);
  return { nextTurn: false, endOfTurn: ok, idleWake: ok };
}

/** The first OpenCode where a plugin can answer a question or a permission request for Conveno. */
const ANSWER_VERSION: readonly [number, number, number] = [2, 4, 5];

/**
 * OpenCode older than 2.4.5 shows questions only in its own window, and cannot open a session for
 * a message that comes while a window is still on its home screen. A message to such a window
 * waits for the first prompt, as before.
 */
async function doctorNotes(env: AdapterEnv): Promise<string[]> {
  const v = await installedVersion(env);
  if (v === undefined || atLeast(v, ANSWER_VERSION)) return [];
  return [
    `OpenCode ${v.join(".")} cannot answer questions from Conveno. They show in OpenCode's own window. Update to ${ANSWER_VERSION.join(".")} or newer to answer them from Conveno.`,
    `OpenCode ${v.join(".")} cannot wake a window that has no session yet: a message waits for the first prompt. Update to ${WAKE_HOME_VERSION.join(".")} or newer to wake it.`,
  ];
}

export const opencodeAdapter: Adapter = {
  cli: "opencode",
  displayName: "OpenCode",
  deliveryTier: "inbox",
  detect,
  plan,
  doctorNotes,
  uninstallPlan,
  hook,
  hookWithoutDaemon,
  turnEnd,
  listenEvents: ["Listen", "Rearm", "Ask"],
  delivery,
};

export default opencodeAdapter;
