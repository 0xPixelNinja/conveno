import { readFileSync, rmSync, statSync } from "node:fs";
import { CliKind, newSessionId, type Session, type SessionId } from "@conveno/protocol";
import type { ConvenoClient } from "../client.js";
import { generateSessionName, validateRename } from "../naming.js";
import { detectRepo } from "../repo.js";
import type { Env, SpawnPlan } from "../win-spawn.js";
import { adapterInstallCommand, adapterNpxCommand, resolveAcpProgram } from "./acp-adapter.js";
import { type AcpLaunchSpec, writeAcpLaunchFile } from "./acp-launch.js";
import { beyondAgentReach, formatAllowRule, parseAllowPatterns } from "./allow.js";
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
import { planTerminal, type TerminalPlan } from "./terminal.js";

export const DEFAULT_REGISTER_TIMEOUT_MS = 60_000;
/**
 * A first `npx` start downloads the adapter (the Codex one pulls @openai/codex) and can take
 * minutes. The host gets this long for `initialize` and `session/new`, and the spawner this long
 * (a little more) to see the session register.
 */
export const NPX_SETUP_TIMEOUT_MS = 300_000;
export const NPX_REGISTER_TIMEOUT_MS = 360_000;

/** A headless CLI that was started: its pid, and a promise of its exit code. */
export interface HeadlessRun {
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
  /** Absolute path of a program on PATH, or undefined. */
  which(name: string): string | undefined;
  /** The user allowed ACP workers to fetch the Codex and Claude adapters with npx. Default: no. */
  acpNpxConsent?(): boolean;
  /** Does this git repository root exist above `dir`. Defaults to the real file system. */
  repoExists(path: string): boolean;
  launchTerminal(plan: TerminalPlan): Promise<void>;
  launchHeadless(plan: SpawnPlan, opts: { cwd: string; logPath: string }): Promise<HeadlessRun>;
  killProcess(pid: number): void;
  /** Make the folder for logs and launch files. */
  prepareFiles(dataDir: string): {
    launchPath(name: string): string;
    logPath(name: string): string;
    /** Where an ACP host keeps the worker's recent turns. */
    turnsPath(name: string): string;
  };
}

export interface SpawnRequest {
  cli: string;
  /** The directory the caller runs in. */
  callerCwd: string;
  cwd?: string | undefined;
  name?: string | undefined;
  task?: string | undefined;
  headless: boolean;
  /**
   * Drive the CLI over ACP. `require`: fail when the CLI has no ACP server or it is not installed.
   * `prefer`: with `headless`, use ACP when it can, else the one-shot mode. Absent: never.
   */
  acp?: "require" | "prefer" | undefined;
  /** ACP only: tool calls the worker may make without asking (`--allow`). Default: none. */
  allow?: readonly string[] | undefined;
  /** The session that asked, when an agent did. It becomes the new session's `spawnedBy`. */
  requester?: Session | undefined;
  /** Hold an explicit cwd to the home folder (the MCP tool does). */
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
  mode: "visible" | "headless" | "acp";
  /** How the first task reached the session. `prompt`: the ACP host sent it as the first prompt. */
  task: "argument" | "message" | "prompt" | "none";
  logPath?: string;
  terminal?: string;
  /** ACP only: what runs the server, such as `npx:@agentclientprotocol/codex-acp@2.10.0`. */
  adapter?: string;
}

const taskMessage = (from: string, text: string): string =>
  `First task, from ${from} (it started this session):\n\n${text}`;

/**
 * Start a new session of `cli`, wait for it to register, and return its name.
 *
 * Visible mode opens a terminal that runs `conveno spawn-run <launch file>`; headless mode starts
 * the CLI's one-shot mode detached with its output in a log. Either way the CLI's own MCP server
 * registers the session, and finds the name to use in the spawn record written here.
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
  const allow = parseAllowPatterns(req.allow ?? []);
  if (!allow.ok) throw new SpawnError(allow.message, "Fix the --allow patterns.");
  if (req.requester) {
    const beyond = beyondAgentReach(allow.rules);
    if (beyond.length > 0) {
      throw new SpawnError(
        `An agent may only allow read, search and think for a worker; ${beyond.map(formatAllowRule).join(", ")} needs the user.`,
        "Ask the user to start the worker with conveno spawn --allow.",
      );
    }
  }
  const acpResolved = spec.acp
    ? resolveAcpProgram(cli, spec.acp, {
        env: deps.env,
        which: deps.which,
        npxConsent: deps.acpNpxConsent?.() === true,
      })
    : undefined;
  const acpRun = acpResolved?.ok ? acpResolved.run : undefined;
  if (req.acp === "require" && !spec.acp) {
    throw new SpawnError(
      `${cli} has no ACP server Conveno knows of.`,
      `ACP works with: ${ACP_CLIS.join(", ")}.`,
    );
  }
  if (req.acp === "require" && spec.acp && !acpRun) {
    const pkg = spec.acp.adapterPackage;
    if (pkg && acpResolved?.ok === false && acpResolved.reason === "no-npx") {
      throw new SpawnError(
        `${cli}'s ACP adapter is set to run with npx, but npx was not found on PATH.`,
        `Install Node.js, or install the adapter yourself: ${adapterInstallCommand(pkg)}`,
      );
    }
    throw new SpawnError(
      `${cli}'s ACP server is not installed (looked for ${spec.acp.binaries.join(" or ")} on PATH).`,
      pkg
        ? `Run conveno init to let Conveno fetch it with npx, or install it: ${adapterInstallCommand(pkg)} (npx form: ${adapterNpxCommand(pkg)}).`
        : spec.acp.note || "Install it, or check that its folder is on PATH.",
    );
  }
  const useAcp =
    acpRun !== undefined && (req.acp === "require" || (req.acp === "prefer" && req.headless));
  if (!useAcp && allow.rules.length > 0) {
    throw new SpawnError(
      "--allow only applies to a session driven over ACP.",
      "Add --acp, or drop --allow.",
    );
  }
  if (req.headless && !useAcp && task === undefined) {
    throw new SpawnError(
      "A headless session runs one task and exits, so it needs a task.",
      "Pass --task or --task-file, or drop --headless to open the interactive CLI.",
    );
  }
  if (req.headless && !useAcp && !spec.headless("x", { outsideGit: false })) {
    throw new SpawnError(`${cli} has no documented non-interactive mode.`, "Drop --headless.");
  }
  if (req.requester && req.requester.spawnDepth >= MAX_SPAWN_DEPTH) {
    throw new SpawnError(
      `This session is already ${req.requester.spawnDepth} spawns deep; the limit is ${MAX_SPAWN_DEPTH}.`,
      "Do the work in this session, or ask the user to start another one.",
    );
  }
  const viaMessage = !req.headless && !useAcp && task !== undefined && !spec.interactivePrompt;
  if (viaMessage && !req.requester) {
    throw new SpawnError(
      `${cli} cannot take a first task on its command line, and with no session asking there is nobody to send it from.`,
      "Start it without --task, or use --headless.",
    );
  }

  const cwd = resolveSpawnCwd({
    cwd: req.cwd,
    callerCwd: req.callerCwd,
    home: deps.home,
    platform: deps.platform,
    isDir: deps.isDir,
    confineToHome: req.confineToHome,
  });

  const program = useAcp
    ? acpRun?.program
    : spec.binaries.map((b) => deps.which(b)).find((p) => p !== undefined);
  if (!program) {
    throw new SpawnError(
      `${cli} is not installed (looked for ${spec.binaries.join(" or ")} on PATH).`,
      "Install it, or check that its folder is on PATH.",
    );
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

  const mode = useAcp ? "acp" : req.headless ? "headless" : "visible";
  const cliArgs =
    mode === "acp"
      ? [...(acpRun?.args ?? []), ...(spec.acp?.args ?? [])]
      : buildCliArgs(cli, mode === "headless" ? "headless" : "interactive", task, {
          outsideGit: repo.root === null,
        });
  const plan = planProgram(program, cliArgs, { platform: deps.platform, env: deps.env });

  const files = deps.prepareFiles(deps.dataDir);
  const recordPath = spawnRecordPath(deps.dataDir, name);
  writeSpawnRecord(recordPath, {
    name,
    cli,
    startedAt: new Date(deps.now()).toISOString(),
    headless: mode !== "visible",
    ...(req.requester ? { spawnedBy: req.requester.id } : {}),
    ...(mode === "acp" ? { acp: true } : {}),
    ...(mode === "acp" && acpRun ? { adapter: acpRun.source } : {}),
  });

  let run: HeadlessRun | undefined;
  let logPath: string | undefined;
  /** Where this run's output starts in the log: a name that is used again appends to the old one. */
  let logStart = 0;
  let terminal: string | undefined;
  try {
    if (mode === "acp") {
      logPath = files.logPath(name);
      logStart = sizeOf(logPath);
      const launchPath = files.launchPath(name);
      const [node, ...script] = deps.runner;
      if (node === undefined) throw new SpawnError("No runner to start conveno acp-host with.");
      const launch: AcpLaunchSpec = {
        file: plan.file,
        args: plan.args,
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
        cwd,
        cli,
        name,
        record: recordPath,
        ...(task !== undefined ? { task } : {}),
        ...(req.requester ? { spawnedBy: req.requester.id } : {}),
        from: req.requester?.name ?? "the user",
        allow: allow.rules.map(formatAllowRule),
        mcp: { command: node, args: [...script, "mcp", "--cli", cli] },
        ...(acpRun?.source.startsWith("npx:") ? { setupTimeoutMs: NPX_SETUP_TIMEOUT_MS } : {}),
        turnsPath: files.turnsPath(name),
      };
      writeAcpLaunchFile(launchPath, launch);
      run = await deps.launchHeadless(
        { file: node, args: [...script, "acp-host", launchPath] },
        { cwd, logPath },
      );
      updateSpawnRecord(recordPath, { pid: run.pid });
    } else if (req.headless) {
      logPath = files.logPath(name);
      logStart = sizeOf(logPath);
      run = await deps.launchHeadless(plan, { cwd, logPath });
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
      if (!opened.ok) throw new SpawnError(opened.message);
      terminal = opened.plan.terminal;
      await deps.launchTerminal(opened.plan);
    }
  } catch (e) {
    cleanup(recordPath);
    throw e;
  }

  req.onProgress?.(
    mode === "acp"
      ? `Started ${cli} over ACP in the background (host pid ${run?.pid}). Waiting for it to register.`
      : req.headless
        ? `Started ${cli} in the background (pid ${run?.pid}). Waiting for it to register.`
        : `Opened ${terminal}. Waiting for ${cli} to register.`,
  );
  const viaNpx = mode === "acp" && acpRun?.source.startsWith("npx:") === true;
  if (viaNpx) {
    req.onProgress?.(
      `Fetching the ${cli} adapter with npx (first run downloads it and can take a few minutes).`,
    );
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
    // answers. A terminal that has not opened yet has no pid, and there is nothing to end.
    const rec = readSpawnRecord(recordPath);
    const pids = new Set([run?.pid, rec?.pid, rec?.agentPid]);
    for (const pid of pids) if (pid !== undefined) deps.killProcess(pid);
    cleanup(recordPath);
    const reason = logPath ? failureReason(logPath, logStart) : undefined;
    const where = logPath ? `The output is in ${logPath}.` : undefined;
    throw new SpawnError(
      reason ? `${session} ${reason}` : session,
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
    mode,
    task:
      task === undefined ? "none" : viaMessage ? "message" : mode === "acp" ? "prompt" : "argument",
    ...(logPath ? { logPath } : {}),
    ...(terminal ? { terminal } : {}),
    ...(mode === "acp" && acpRun ? { adapter: acpRun.source } : {}),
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
 * Why a worker stopped, from what this run wrote to its log: the last "failed: <reason>" an ACP
 * worker reports, else the last line of output. Undefined when it wrote nothing.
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
    return last ? `Its last output: ${last.slice(0, 300)}` : undefined;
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
  w: { name: string; cli: string; run: HeadlessRun | undefined; timeoutMs: number | undefined },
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
          : " It may have been waiting for you in the new terminal, for example to sign in or trust the folder. Conveno closed it."
      }`;
    }
    await deps.sleep(250);
  }
}
