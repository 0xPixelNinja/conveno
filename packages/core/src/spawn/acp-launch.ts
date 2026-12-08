// What `conveno acp-host` needs to drive one worker over the Agent Client Protocol. Like a terminal
// launch file it travels in a file readable by the owner only, so the task never sits on a command
// line, and the host deletes it once read.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { cleanModelName } from "../worker-models.js";
import { DEFAULT_WORKER_ACCESS, parseWorkerAccess, type WorkerAccess } from "./access.js";

export interface AcpLaunchSpec {
  /** The ACP server to start (after Windows shim resolution) and its arguments. */
  file: string;
  args: string[];
  /** Variables added to the server's environment (`AcpProgram.env`). */
  env?: Record<string, string>;
  windowsVerbatimArguments?: true;
  cwd: string;
  cli: string;
  /** The session name chosen by the spawner. */
  name: string;
  /** Spawn record to stamp with the session id and the server's pid. */
  record: string;
  /** The first prompt, if any. */
  task?: string;
  /** Session id of the agent that asked, if one did. */
  spawnedBy?: string;
  /** Name of who asked, for framing the first task: a session name, or "the user". */
  from: string;
  /** The access preset: what the worker may do without asking. */
  access: WorkerAccess;
  /** The ACP session mode for `access`; set when the agent lists it. */
  mode?: string;
  /** `_meta` for `session/new` (`AcpCliSpec.sessionMeta`). */
  sessionMeta?: Record<string, boolean | string>;
  /**
   * The command that runs Conveno's MCP server, passed to the agent in `session/new` so the worker
   * can use send, inbox and the other tools even when the CLI's own config does not load it.
   */
  mcp?: { command: string; args: string[] };
  /** What a denied tool call gets when its spawner does not answer in time. Missing: deny. */
  unanswered?: "deny" | "allow";
  /** How long a denied tool call waits for its spawner's answer, in ms. `0`: until it is answered. Missing: 1800000. */
  askTimeoutMs?: number;
  /** How long the agent gets to answer `initialize` and `session/new`. Longer for a cold npx fetch. */
  setupTimeoutMs?: number;
  /** Model and effort to set after `session/new`, as the CLI's own names. Missing: the CLI's default. */
  model?: string;
  effort?: string;
  /** Where to remember the model menu the CLI offers (`dataPaths(...).workerModels`). */
  modelMenuPath?: string;
}

export const encodeAcpLaunchSpec = (s: AcpLaunchSpec): string => `${JSON.stringify(s)}\n`;

const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((a) => typeof a === "string");

export function decodeAcpLaunchSpec(text: string): AcpLaunchSpec {
  const v: unknown = JSON.parse(text);
  if (typeof v !== "object" || v === null) throw new Error("The ACP launch file is not an object.");
  const o = v as Record<string, unknown>;
  const str = (k: string): string => {
    const x = o[k];
    if (typeof x !== "string" || x === "") throw new Error(`The ACP launch file has no "${k}".`);
    return x;
  };
  if (!strings(o.args)) throw new Error('The ACP launch file has no "args".');
  const mcp = o.mcp as { command?: unknown; args?: unknown } | undefined;
  return {
    file: str("file"),
    args: o.args,
    ...(envRecord(o.env) ? { env: envRecord(o.env) as Record<string, string> } : {}),
    ...(o.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true as const } : {}),
    cwd: str("cwd"),
    cli: str("cli"),
    name: str("name"),
    record: str("record"),
    ...(typeof o.task === "string" && o.task !== "" ? { task: o.task } : {}),
    ...(typeof o.spawnedBy === "string" ? { spawnedBy: o.spawnedBy } : {}),
    from: str("from"),
    access:
      (typeof o.access === "string" ? parseWorkerAccess(o.access) : undefined) ??
      DEFAULT_WORKER_ACCESS,
    ...(typeof o.mode === "string" && o.mode !== "" ? { mode: o.mode } : {}),
    ...(metaRecord(o.sessionMeta) ? { sessionMeta: metaRecord(o.sessionMeta) } : {}),
    ...(mcp && typeof mcp.command === "string" && strings(mcp.args)
      ? { mcp: { command: mcp.command, args: mcp.args } }
      : {}),
    askTimeoutMs:
      typeof o.askTimeoutMs === "number" && o.askTimeoutMs >= 0 ? o.askTimeoutMs : 1_800_000,
    ...(o.unanswered === "allow" || o.unanswered === "deny" ? { unanswered: o.unanswered } : {}),
    ...(typeof o.setupTimeoutMs === "number" && o.setupTimeoutMs > 0
      ? { setupTimeoutMs: o.setupTimeoutMs }
      : {}),
    ...(cleanModelName(o.model) ? { model: cleanModelName(o.model) as string } : {}),
    ...(cleanModelName(o.effort) ? { effort: cleanModelName(o.effort) as string } : {}),
    ...(typeof o.modelMenuPath === "string" && o.modelMenuPath !== ""
      ? { modelMenuPath: o.modelMenuPath }
      : {}),
  };
}

/** A non-empty `{ NAME: value }` of strings, or undefined. */
function envRecord(v: unknown): Record<string, string> | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const entries = Object.entries(v).filter(
    (e): e is [string, string] => /^[A-Za-z_][A-Za-z0-9_]*$/.test(e[0]) && typeof e[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Write an ACP launch file readable by the owner only. */
export function writeAcpLaunchFile(path: string, spec: AcpLaunchSpec): void {
  writeFileSync(path, encodeAcpLaunchSpec(spec), { mode: 0o600 });
}

/** Read an ACP launch file and delete it: it holds the task. */
export function takeAcpLaunchFile(path: string): AcpLaunchSpec {
  const spec = decodeAcpLaunchSpec(readFileSync(path, "utf8"));
  rmSync(path, { force: true });
  return spec;
}

/** A `sessionMeta` of string and boolean values; anything else is dropped. */
function metaRecord(v: unknown): Record<string, boolean | string> | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const out: Record<string, boolean | string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === "string" || typeof x === "boolean") out[k] = x;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
