// Ask a CLI's ACP server which models and effort levels it offers, without sending a prompt:
// start it the way a helper starts, `initialize`, `session/new`, read `configOptions`, stop it.
import { Readable, Writable } from "node:stream";
import {
  PROTOCOL_VERSION as ACP_PROTOCOL_VERSION,
  client as acpClient,
  methods,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import {
  findOnPath,
  type ModelMenu,
  menuFromConfigOptions,
  NPX_SETUP_TIMEOUT_MS,
  planProgram,
  resolveAcpProgram,
  SPAWN_TABLE,
} from "@conveno/core";
import { type AgentProcess, startAgentProcess } from "./process.js";

/** How long the CLI gets to answer `initialize` and `session/new` when it starts from a PATH program. */
export const PROBE_TIMEOUT_MS = 60_000;

export interface ProbeOptions {
  cli: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: string;
  /** The user's home folder: the probe's session is created there. */
  home: string;
  /** The user allowed ACP helpers to fetch adapters with npx. */
  npxConsent: boolean;
  which?: (name: string) => string | undefined;
  now?: () => Date;
  /** Replaces the default timeout. */
  timeoutMs?: number;
  /** Stops the probe: the CLI and everything it started are killed, and the result is "Cancelled.". */
  signal?: AbortSignal;
  /** Test hook: the command to start instead of the CLI's ACP server. */
  command?: { file: string; args: string[] };
}

export type ProbeResult = { ok: true; menu: ModelMenu } | { ok: false; message: string };

/** An agent that throws gets "Internal error" from the SDK, with its own words in `data.details`. */
const errText = (e: unknown): string => {
  const details = (e as { data?: { details?: unknown } } | null)?.data?.details;
  if (typeof details === "string" && details.trim() !== "") return details.trim();
  return e instanceof Error ? e.message : String(e);
};

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s.`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Start `cli`'s ACP server, read the models and efforts it offers, and stop it (with everything it
 * started). Never throws: a failure comes back as a message fit to show.
 */
export async function probeModelMenu(opts: ProbeOptions): Promise<ProbeResult> {
  const platform = opts.platform;
  const spec = SPAWN_TABLE[opts.cli]?.acp;
  let launch: { file: string; args: string[]; windowsVerbatimArguments?: true };
  let extraEnv: Record<string, string> | undefined;
  let timeout = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  if (opts.command) {
    launch = { file: opts.command.file, args: opts.command.args };
  } else {
    if (!spec) return { ok: false, message: `${opts.cli} cannot run in the background.` };
    const res = resolveAcpProgram(opts.cli, spec, {
      env: opts.env,
      which: opts.which ?? ((name) => findOnPath(name, opts.env, platform)),
      npxConsent: opts.npxConsent,
    });
    if (!res.ok) {
      return {
        ok: false,
        message:
          res.reason === "no-npx"
            ? `${opts.cli} needs npx to start, and npx was not found. Install Node.js.`
            : `${opts.cli} is not installed for background helpers. Run conveno setup to set it up.`,
      };
    }
    if (res.run.source.startsWith("npx:") && opts.timeoutMs === undefined) {
      timeout = NPX_SETUP_TIMEOUT_MS;
    }
    extraEnv = res.run.env;
    launch = planProgram(res.run.program, [...res.run.args, ...spec.args], {
      platform,
      env: opts.env as NodeJS.ProcessEnv,
    });
  }

  const CANCELLED = "Cancelled.";
  if (opts.signal?.aborted) return { ok: false, message: CANCELLED };
  let agent: AgentProcess | undefined;
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => {
      agent?.killTree();
      reject(new Error(CANCELLED));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
  cancelled.catch(() => undefined);
  try {
    agent = await startAgentProcess({
      file: launch.file,
      args: launch.args,
      cwd: opts.home,
      env: { ...(opts.env as NodeJS.ProcessEnv), ...extraEnv },
      platform,
      stderr: new Writable({ write: (_c, _e, done) => done() }),
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    if (opts.signal?.aborted) return { ok: false, message: CANCELLED };
    const gone = agent.exited.then(({ code, signal }) => {
      throw new Error(`${opts.cli} stopped before it answered (${signal ?? `exit ${code}`}).`);
    });
    gone.catch(() => undefined);
    const conn = acpClient({ name: "conveno" }).connect(
      ndJsonStream(
        Writable.toWeb(agent.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(agent.stdout) as ReadableStream<Uint8Array>,
      ),
    );
    const step = <T>(p: Promise<T>, what: string): Promise<T> =>
      Promise.race([withTimeout(p, timeout, what), gone, cancelled]);
    await step(
      conn.agent.request(methods.agent.initialize, {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "conveno", version: "probe" },
      }),
      "initialize",
    );
    const created = await step(
      conn.agent.request(methods.agent.session.new, { cwd: opts.home, mcpServers: [] }),
      "session/new",
    );
    const at = (opts.now?.() ?? new Date()).toISOString();
    return { ok: true, menu: menuFromConfigOptions(created.configOptions, at) };
  } catch (e) {
    return { ok: false, message: opts.signal?.aborted ? CANCELLED : errText(e) };
  } finally {
    if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
    agent?.killTree();
  }
}
