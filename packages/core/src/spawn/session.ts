import { readFileSync, rmSync, statSync } from "node:fs";
import { CliKind, clipUnits, newSessionId, type Session, type SessionId } from "@conveno/protocol";
import type { ConvenoClient } from "../client.js";
import { resolveWorkerModel } from "../helper-models.js";
import { generateSessionName, validateRename } from "../naming.js";
import { dataPaths } from "../paths.js";
import { detectRepo } from "../repo.js";
import { DEFAULT_WORKER_ASK_TIMEOUT_SEC } from "../settings.js";
import type { Env, SpawnPlan } from "../win-spawn.js";
import { accessEnvFor, DEFAULT_WORKER_ACCESS, type WorkerAccess } from "./access.js";
import { adapterInstallCommand, adapterNpxCommand, resolveAcpProgram } from "./acp-adapter.js";
import { type AcpLaunchSpec, writeAcpLaunchFile } from "./acp-launch.js";
import { planProgram, SpawnError } from "./command.js";
import { MAX_SPAWN_DEPTH, MAX_TASK_CHARS, maxSpawned, resolveSpawnCwd } from "./guards.js";
import { type LaunchSpec, writeLaunchFile } from "./launch.js";
import {
  activeSpawnRecords,
  readSpawnRecord,
  spawnRecordPath,
  updateSpawnRecord,
  writeSpawnRecord,
} from "./registry.js";
import { ACP_CLIS, buildCliArgs, isSpawnCli, SPAWN_CLIS, SPAWN_TABLE } from "./table.js";
import { planTerminal, type TerminalPlan, windowBlock } from "./terminal.js";

export const DEFAULT_REGISTER_TIMEOUT_MS = 60_000;
/**
 * A first `npx` start downloads the adapter (the Codex one pulls @openai/codex) and can take
 * minutes. The host gets this long for `initialize` and `session/new`, and the spawner this long
 * (a little more) to see the session register.
 */
export const NPX_SETUP_TIMEOUT_MS = 300_000;
export const NPX_REGISTER_TIMEOUT_MS = 360_000;

/** A background helper (its ACP host) that was started: its pid, and a promise of its exit code. */
export interface BackgroundRun {
  pid: number;
  exit: Promise<number | null>;
}

/** Everything `spawnSession` touches outside its own logic. Tests pass fakes. */
export interface SpawnDeps {
  platform: string;
  env: Env;
  home: string;
  dataDir: string;
  client: Pick<ConvenoClient, "session.list" | "message.send">;
  /** Command that runs this install's conveno script: node, then the script. */
  runner: readonly string[];
  now(): number;
  sleep(ms: number): Promise<void>;
  isAlive(pid: number): boolean;
  isDir(path: string): boolean;
  /** Resolve links and junctions in a path. Default: the path as it is. */
  realpath?(path: string): string;
  /** Absolute path of a program on PATH, or undefined. */
  which(name: string): string | undefined;
  /** The user allowed ACP helpers to fetch the Codex and Claude adapters with npx. Default: no. */
  acpNpxConsent?(): boolean;
  /** The user's default helper access (`workerAccess` in the settings). Default: full. */
  workerAccess?(): WorkerAccess | undefined;
  /** The user's default model and effort per CLI (`workerModels` in the settings). */
  workerModels?(): Partial<Record<string, { model?: string; effort?: string }>> | undefined;
  /** The `workerUnanswered` setting. Default: deny. */
  workerUnanswered?(): "deny" | "allow";
  /** The `workerAskTimeoutSec` setting, in seconds. Default: 1800. */
  workerAskTimeoutSec?(): number;
  /** Does this git repository root exist above `dir`. Defaults to the real file system. */
  repoExists(path: string): boolean;
  launchTerminal(plan: TerminalPlan): Promise<void>;
  launchBackground(plan: SpawnPlan, opts: { cwd: string; logPath: string }): Promise<BackgroundRun>;
  killProcess(pid: number): void;
  /** Make the folder for logs and launch files. */
  prepareFiles(dataDir: string): {
    launchPath(name: string): string;
    logPath(name: string): string;
  };
}

export interface SpawnRequest {
  cli: string;
  /** The directory the caller runs in. */
  callerCwd: string;
  cwd?: string | undefined;
  name?: string | undefined;
  task?: string | undefined;
  /**
   * Open the CLI in a visible terminal window. Default: a background helper, driven over ACP, that
   * stays alive and starts a new turn on each message.
   */
  window?: boolean | undefined;
  /** Background only: the access preset. Default: the settings' `workerAccess`, else full. */
  access?: WorkerAccess | undefined;
  /**
   * Model and effort as the CLI's own names. Each field missing falls back to the settings'
   * `workerModels[cli]`, then to the CLI's own default.
   */
  model?: string | undefined;
  effort?: string | undefined;
  /** The session that asked, when an agent did. It becomes the new session's `startedBy`. */
  requester?: Session | undefined;
  /** Hold an explicit cwd to the allowed folders too (the MCP tool does). */
  confineToHome: boolean;
  timeoutMs?: number;
  /** Called with a status line while waiting, for the CLI to print. */
  onProgress?(line: string): void;
}

export interface SpawnResult {
  name: string;
  id: SessionId;
  cli: string;
  cwd: string;
  /** The CLI runs in a terminal window; otherwise it is a background helper. */
  window: boolean;
  /** How the first task reached the session. `prompt`: the ACP host sent it as the first prompt. */
  task: "argument" | "message" | "prompt" | "none";
  logPath?: string;
  terminal?: string;
  /** Background only: what runs the server, such as `npx:@agentclientprotocol/codex-acp@2.12.0`. */
  adapter?: string;
}

/** Folders of the sessions the daemon knows, away or closed ones still kept, and the caller's own. */
async function openSessionFolders(deps: SpawnDeps, req: SpawnRequest): Promise<string[]> {
  const out = new Set<string>();
  if (req.requester?.cwd) out.add(req.requester.cwd);
  try {
    const { sessions } = await deps.client["session.list"]({ includeOffline: true });
    for (const s of sessions) if (s.cwd) out.add(s.cwd);
  } catch {
    // No daemon answer: only the home folder and the caller's own folder count.
  }
  return [...out];
}

const taskMessage = (from: string, text: string): string =>
  `First task, from ${from} (it started this session):\n\n${text}`;

/**
 * Start a new session of `cli`, wait for it to register, and return its name.
 *
 * By default the helper runs in the background: a detached `conveno acp-host` drives the CLI over
 * ACP, registers the session and starts a new turn on each message, with its output in a log. With
 * `window` a terminal opens and runs `conveno spawn-run <launch file>`, and the CLI's own MCP
 * server registers the session and finds the name to use in the spawn record written here.
 */
export async function spawnSession(deps: SpawnDeps, req: SpawnRequest): Promise<SpawnResult> {
  const { cli } = req;
  const kind = CliKind.safeParse(cli);
  if (!isSpawnCli(cli) || !kind.success) {
    throw new SpawnError(
      `"${cli}" is not a CLI Conveno can start.`,
      `Known: ${SPAWN_CLIS.join(", ")}.`,
    );
  }
  const spec = SPAWN_TABLE[cli];
  if (!spec) throw new SpawnError(`"${cli}" is not a CLI Conveno can start.`);
  const task = req.task === undefined || req.task.trim() === "" ? undefined : req.task;
  if (task !== undefined && task.length > MAX_TASK_CHARS) {
    throw new SpawnError(
      `The task is ${task.length} characters; the limit is ${MAX_TASK_CHARS}.`,
      "Put the details in a file in the project and name that file in a short task.",
    );
  }
  // The folder is checked before anything about the CLI, so a refused folder is always reported.
  const openFolders = await openSessionFolders(deps, req);
  const cwd = resolveSpawnCwd({
    openFolders,
    ...(deps.realpath ? { realpath: deps.realpath } : {}),
    cwd: req.cwd,
    callerCwd: req.callerCwd,
    home: deps.home,
    platform: deps.platform,
    isDir: deps.isDir,
    confineToHome: req.confineToHome,
  });

  const window = req.window === true;
  const access = req.access ?? deps.workerAccess?.() ?? DEFAULT_WORKER_ACCESS;
  const acpResolved = spec.acp
    ? resolveAcpProgram(cli, spec.acp, {
        env: deps.env,
        which: deps.which,
        npxConsent: deps.acpNpxConsent?.() === true,
      })
    : undefined;
  const acpRun = acpResolved?.ok ? acpResolved.run : undefined;
  if (!window && !spec.acp) {
    throw new SpawnError(
      `${cli} has no ACP server Conveno knows of, so it cannot run in the background.`,
      `Background works with: ${ACP_CLIS.join(", ")}. Use --window to open ${cli} in a terminal.`,
    );
  }
  if (!window && spec.acp && !acpRun) {
    const pkg = spec.acp.adapterPackage;
    if (pkg && acpResolved?.ok === false && acpResolved.reason === "no-npx") {
      throw new SpawnError(
        `${cli}'s ACP adapter is set to run with npx, but npx was not found on PATH.`,
        `Install Node.js, or install the adapter yourself: ${adapterInstallCommand(pkg)}`,
        "no-npx",
      );
    }
    throw new SpawnError(
      `${cli}'s ACP server is not installed (looked for ${spec.acp.binaries.join(" or ")} on PATH).`,
      pkg
        ? `Run conveno setup to let Conveno fetch it with npx, or install it: ${adapterInstallCommand(pkg)} (npx form: ${adapterNpxCommand(pkg)}). Or use --window.`
        : spec.acp.note || "Install it, or check that its folder is on PATH.",
      pkg ? "adapter-missing" : "acp-missing",
    );
  }
  if (req.requester && req.requester.spawnDepth >= MAX_SPAWN_DEPTH) {
    throw new SpawnError(
      `This session is already ${req.requester.spawnDepth} spawns deep; the limit is ${MAX_SPAWN_DEPTH}.`,
      "Do the work in this session, or ask the user to start another one.",
    );
  }
  const viaMessage = window && task !== undefined && !spec.interactivePrompt;
  if (viaMessage && !req.requester) {
    throw new SpawnError(
      `${cli} cannot take a first task on its command line, and with no session asking there is nobody to send it from.`,
      "Start it without --task, or drop --window to run it in the background.",
    );
  }

  const program = !window
    ? acpRun?.program
    : spec.binaries.map((b) => deps.which(b)).find((p) => p !== undefined);
  if (!program) {
    throw new SpawnError(
      `${cli} is not installed (looked for ${spec.binaries.join(" or ")} on PATH).`,
      "Install it, or check that its folder is on PATH.",
    );
  }

  if (window) {
    const blocked = windowBlock(deps.platform, deps.env);
    if (blocked)
      throw new SpawnError(blocked, "Drop --window to run it in the background.", "no-window");
  }

  const limit = maxSpawned(deps.env);
  const active = activeSpawnRecords(deps.dataDir, deps.isAlive, deps.now());
  if (active.length >= limit) {
    throw new SpawnError(
      `${active.length} spawned sessions are already running; the limit is ${limit}.`,
      "End one first, or raise the limit with CONVENO_SPAWN_MAX.",
    );
  }

  // The name is settled here, so the new session can register under it and be found by it.
  const { sessions } = await deps.client["session.list"]({ includeOffline: true });
  const named = [
    ...sessions.map((s) => ({ id: s.id, name: s.name, status: s.status })),
    ...active.map((r) => ({ id: newSessionId(), name: r.name, status: "idle" as const })),
  ];
  const repo = await detectRepo(cwd, { exists: deps.repoExists });
  const name =
    req.name !== undefined
      ? validateRename(newSessionId(), req.name, named)
      : generateSessionName(kind.data, repo.basename, named);

  const chosen = resolveWorkerModel(
    { model: req.model, effort: req.effort },
    deps.workerModels?.()?.[cli],
  );
  if (window && [chosen.model, chosen.effort].some((v) => v?.startsWith("-"))) {
    throw new SpawnError(
      "A model or effort name cannot start with a dash in a window, the CLI would read it as a flag.",
    );
  }
  const cliArgs = window
    ? buildCliArgs(cli, task, chosen)
    : [...(acpRun?.args ?? []), ...(spec.acp?.args ?? [])];
  const plan = planProgram(program, cliArgs, { platform: deps.platform, env: deps.env });

  const files = deps.prepareFiles(deps.dataDir);
  const recordPath = spawnRecordPath(deps.dataDir, name);
  writeSpawnRecord(recordPath, {
    name,
    cli,
    startedAt: new Date(deps.now()).toISOString(),
    cwd,
    ...(req.requester ? { spawnedBy: req.requester.id } : {}),
    // A window that gets its task as a message has it in its mail already.
    ...(task !== undefined && !viaMessage ? { task } : {}),
    ...(!window ? { acp: true } : {}),
    ...(!window && acpRun ? { adapter: acpRun.source } : {}),
  });

  let run: BackgroundRun | undefined;
  let logPath: string | undefined;
  /** Where this run's output starts in the log: a name that is used again appends to the old one. */
  let logStart = 0;
  let terminal: string | undefined;
  try {
    if (!window) {
      logPath = files.logPath(name);
      logStart = sizeOf(logPath);
      const launchPath = files.launchPath(name);
      const [node, ...script] = deps.runner;
      if (node === undefined) throw new SpawnError("No runner to start conveno acp-host with.");
      const byAccess = accessEnvFor(spec.acp?.accessEnv, access, deps.env);
      const launchEnv =
        acpRun?.env || Object.keys(byAccess).length > 0
          ? { ...acpRun?.env, ...byAccess }
          : undefined;
      const launch: AcpLaunchSpec = {
        file: plan.file,
        args: plan.args,
        ...(launchEnv ? { env: launchEnv } : {}),
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
        cwd,
        cli,
        name,
        record: recordPath,
        ...(task !== undefined ? { task } : {}),
        ...(req.requester ? { spawnedBy: req.requester.id } : {}),
        from: req.requester?.name ?? "the user",
        access,
        ...(spec.acp?.modes?.[access] ? { mode: spec.acp.modes[access] } : {}),
        ...(spec.acp?.sessionMeta ? { sessionMeta: { ...spec.acp.sessionMeta } } : {}),
        mcp: { command: node, args: [...script, "mcp", "--cli", cli] },
        unanswered: deps.workerUnanswered?.() === "allow" ? "allow" : "deny",
        askTimeoutMs: (deps.workerAskTimeoutSec?.() ?? DEFAULT_WORKER_ASK_TIMEOUT_SEC) * 1000,
        ...(chosen.model ? { model: chosen.model } : {}),
        ...(chosen.effort ? { effort: chosen.effort } : {}),
        modelMenuPath: dataPaths(deps.platform, deps.dataDir).workerModels,
        ...(acpRun?.source.startsWith("npx:") ? { setupTimeoutMs: NPX_SETUP_TIMEOUT_MS } : {}),
      };
      writeAcpLaunchFile(launchPath, launch);
      run = await deps.launchBackground(
        { file: node, args: [...script, "acp-host", launchPath] },
        { cwd, logPath },
      );
      updateSpawnRecord(recordPath, { pid: run.pid });
    } else {
      const launchPath = files.launchPath(name);
      const launch: LaunchSpec = {
        file: plan.file,
        args: plan.args,
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
        cwd,
        title: name,
        record: recordPath,
        ...(spec.windowTokenEnv ? { tokenEnv: spec.windowTokenEnv } : {}),
      };
      writeLaunchFile(launchPath, launch);
      const opened = planTerminal({
        platform: deps.platform,
        env: deps.env,
        cwd,
        title: name,
        runner: [...deps.runner, "spawn-run", launchPath],
        which: deps.which,
      });
      if (!opened.ok) throw new SpawnError(opened.message, undefined, "no-window");
      terminal = opened.plan.terminal;
      await deps.launchTerminal(opened.plan);
    }
  } catch (e) {
    cleanup(recordPath);
    throw e;
  }

  req.onProgress?.(
    window
      ? `Opened ${terminal}. Waiting for ${cli} to connect.`
      : `Started ${cli} in the background. Waiting for it to connect.`,
  );
  const viaNpx = !window && acpRun?.source.startsWith("npx:") === true;
  if (viaNpx) {
    req.onProgress?.(`Starting the ${cli} add-on with npx (only the first run downloads it).`);
  }
  const session = await waitForRegistration(deps, {
    name,
    cli,
    run,
    timeoutMs: viaNpx ? Math.max(req.timeoutMs ?? 0, NPX_REGISTER_TIMEOUT_MS) : req.timeoutMs,
  });
  if (typeof session === "string") {
    // End what this spawn started: the process it launched, and for a terminal the runner the
    // window stamped into the record, so a timeout leaves no CLI running in a window nobody
    // answers. A terminal that has not opened yet, or whose runner is gone, has nothing to end.
    const rec = readSpawnRecord(recordPath);
    const live = [...new Set([run?.pid, rec?.pid, rec?.agentPid])].filter(
      (pid): pid is number => pid !== undefined && deps.isAlive(pid),
    );
    for (const pid of live) deps.killProcess(pid);
    cleanup(recordPath);
    const reason = logPath ? failureReason(logPath, logStart) : undefined;
    const where = logPath ? `The output is in ${logPath}.` : undefined;
    // Windows Terminal keeps a tab whose process was ended open, and Codex's shared server may
    // finish a turn the window started: only the person can close the window.
    const closing = window
      ? live.length > 0
        ? " Conveno ended it. Close its window if it is still open."
        : " Close its window yourself."
      : "";
    throw new SpawnError(
      reason ? `${session}${closing} ${reason}` : `${session}${closing}`,
      reason && /authentication required|sign.?in|log.?in|credential/i.test(reason)
        ? `Sign in to ${cli} on its own first (run ${cli} and sign in), then spawn again.${where ? ` ${where}` : ""}`
        : where,
    );
  }

  if (viaMessage && task !== undefined && req.requester) {
    await deps.client["message.send"]({
      sessionId: req.requester.id,
      kind: "text",
      body: { text: taskMessage(req.requester.name, task) },
      to: name,
      urgent: false,
    } as Parameters<ConvenoClient["message.send"]>[0]);
  }
  return {
    name: session.name,
    id: session.id,
    cli,
    cwd,
    window,
    task: task === undefined ? "none" : viaMessage ? "message" : window ? "argument" : "prompt",
    ...(logPath ? { logPath } : {}),
    ...(terminal ? { terminal } : {}),
    ...(!window && acpRun ? { adapter: acpRun.source } : {}),
  };
}

const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/**
 * Why a helper stopped, from what this run wrote to its log: the last "failed: <reason>" an ACP
 * helper reports, else the last line of output. Undefined when it wrote nothing.
 */
function failureReason(logPath: string, from: number): string | undefined {
  try {
    const text = readFileSync(logPath, "utf8").slice(from).slice(-4_000);
    const failed = [...text.matchAll(/\bfailed: (.+)$/gm)].at(-1)?.[1]?.trim().replace(/\.+$/, "");
    if (failed) return `It failed: ${failed}.`;
    const last = text
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .at(-1)
      ?.trim();
    return last ? `Its last output: ${clipUnits(last, 300)}` : undefined;
  } catch {
    return undefined;
  }
}

/** Drop the record of a spawn that failed. A launch file deletes itself when it runs. */
function cleanup(recordPath: string): void {
  rmSync(recordPath, { force: true });
}

async function waitForRegistration(
  deps: SpawnDeps,
  w: { name: string; cli: string; run: BackgroundRun | undefined; timeoutMs: number | undefined },
): Promise<Session | string> {
  const timeout = w.timeoutMs ?? DEFAULT_REGISTER_TIMEOUT_MS;
  const end = deps.now() + timeout;
  const state: { exited?: number | null } = {};
  w.run?.exit.then((code) => {
    state.exited = code;
  });
  for (;;) {
    const { sessions } = await deps.client["session.list"]({ includeOffline: false });
    const hit = sessions.find((s) => s.name === w.name && s.cli === w.cli);
    if (hit) return hit;
    if (state.exited !== undefined) {
      return `${w.cli} exited (code ${state.exited ?? "none"}) before it registered with Conveno.`;
    }
    if (deps.now() >= end) {
      return `${w.cli} did not register within ${Math.round(timeout / 1000)} s.${
        w.run
          ? ""
          : " It may have been waiting for you in the new terminal, for example to sign in or trust the folder."
      }`;
    }
    await deps.sleep(250);
  }
}
