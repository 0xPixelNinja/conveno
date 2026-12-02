// What `conveno acp-host` needs to drive one worker over the Agent Client Protocol. Like a terminal
// launch file it travels in a file readable by the owner only, so the task never sits on a command
// line, and the host deletes it once read.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  DEFAULT_WORKER_ACCESS,
  MAX_ENV_ENTRIES,
  MAX_ENV_VALUE_CHARS,
  parseWorkerAccess,
  type WorkerAccess,
} from "./access.js";

export interface AcpLaunchSpec {
  /** The ACP server to start (after Windows shim resolution) and its arguments. */
  file: string;
  args: string[];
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
  /** Extra allow rules on top of `access` (see `parseAllowPatterns`). */
  allow: string[];
  /** The ACP session mode for `access`; set when the agent lists it. */
  mode?: string;
  /** Env vars to add to the agent process for this access (see `AcpCliSpec.accessEnv`). */
  env?: Record<string, string>;
  /** One line for the worker's log about `env`: what was set, or why not. Never the user's values. */
  envNote?: string;
  /**
   * The command that runs Conveno's MCP server, passed to the agent in `session/new` so the worker
   * can use send, inbox and the other tools even when the CLI's own config does not load it.
   */
  mcp?: { command: string; args: string[] };
  /** What a denied tool call gets when its spawner does not answer in time. Missing: deny. */
  unanswered?: "deny" | "allow";
  /** How long a denied tool call waits for its spawner's answer, in ms. Missing: 120000. */
  askTimeoutMs?: number;
  /** How long the agent gets to answer `initialize` and `session/new`. Longer for a cold npx fetch. */
  setupTimeoutMs?: number;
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
  if (!strings(o.allow)) throw new Error('The ACP launch file has no "allow".');
  let env: Record<string, string> | undefined;
  if (o.env !== undefined) {
    const e = o.env;
    const entries =
      typeof e === "object" && e !== null && !Array.isArray(e) ? Object.entries(e) : [];
    if (
      entries.length > MAX_ENV_ENTRIES ||
      entries.some(([k, x]) => k === "" || typeof x !== "string" || x.length > MAX_ENV_VALUE_CHARS)
    ) {
      throw new Error('The ACP launch file has a bad "env".');
    }
    if (entries.length > 0) env = Object.fromEntries(entries) as Record<string, string>;
  }
  const mcp = o.mcp as { command?: unknown; args?: unknown } | undefined;
  return {
    file: str("file"),
    args: o.args,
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
    allow: o.allow,
    ...(typeof o.mode === "string" && o.mode !== "" ? { mode: o.mode } : {}),
    ...(env ? { env } : {}),
    ...(typeof o.envNote === "string" && o.envNote !== ""
      ? { envNote: o.envNote.slice(0, 500) }
      : {}),
    ...(mcp && typeof mcp.command === "string" && strings(mcp.args)
      ? { mcp: { command: mcp.command, args: mcp.args } }
      : {}),
    askTimeoutMs:
      typeof o.askTimeoutMs === "number" && o.askTimeoutMs > 0 ? o.askTimeoutMs : 120_000,
    ...(o.unanswered === "allow" || o.unanswered === "deny" ? { unanswered: o.unanswered } : {}),
    ...(typeof o.setupTimeoutMs === "number" && o.setupTimeoutMs > 0
      ? { setupTimeoutMs: o.setupTimeoutMs }
      : {}),
  };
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
