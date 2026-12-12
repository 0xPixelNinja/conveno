import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  cleanModelName,
  type GiveToken,
  parseWorkerAccess,
  realSpawnDeps,
  runLaunchFile,
  SPAWN_CLIS,
  SPAWN_TABLE,
  SpawnError,
  spawnSession,
  WORKER_ACCESS,
  windowBlock,
} from "@conveno/core";
import { COMMANDS, parseFlags } from "./args.js";
import { adapterEnv, type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail, tilde } from "./fmt.js";

/** Read the task from `--task-file`. Returns the text or the failure's exit code. */
function readTaskFile(ctx: Ctx, path: string): string | number {
  try {
    return readFileSync(resolve(ctx.cwd, path), "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return fail(ctx, {
      what: `Cannot read the task file ${path}`,
      detail: [code === "ENOENT" ? "The file does not exist." : `The system said ${code ?? "no"}.`],
      fix: "Check the path, or pass the task with --task.",
      exit: 2,
      ref: "e_usage",
    });
  }
}

/**
 * `conveno spawn <cli> ...`: start a helper session of any CLI with a first task, and print the
 * name it registers under.
 */
export async function runSpawn(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "spawn");
  if (!spec) return 2;
  if (
    argv
      .slice(0, argv.indexOf("--") === -1 ? undefined : argv.indexOf("--"))
      .some((a) => a === "--allow" || a.startsWith("--allow="))
  ) {
    return fail(ctx, {
      what: "--allow was removed",
      detail: ["Use --access read, edit or full."],
      fix: `Run ${cmd(ctx.theme, "conveno spawn --help")} to see the options.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const help = `Run ${cmd(t, "conveno spawn --help")} to see the options.`;
  const [cli, ...extra] = parsed.positionals;
  if (!cli || extra.length > 0) {
    return fail(ctx, {
      what: "conveno spawn needs exactly one CLI name",
      detail: [`Known: ${SPAWN_CLIS.join(", ")}.`],
      fix: `Run ${cmd(t, "conveno spawn claude --task 'review the open PR'")}.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  if (!Object.hasOwn(SPAWN_TABLE, cli)) {
    return fail(ctx, {
      what: `"${cli}" is not a CLI Conveno can start`,
      detail: [`Known: ${SPAWN_CLIS.join(", ")}.`],
      fix: help,
      exit: 2,
      ref: "e_usage",
    });
  }
  const str = (k: string): string | undefined =>
    typeof parsed.values[k] === "string" ? (parsed.values[k] as string) : undefined;
  if (str("task") !== undefined && str("task-file") !== undefined) {
    return fail(ctx, {
      what: "Use --task or --task-file, not both",
      fix: help,
      exit: 2,
      ref: "e_usage",
    });
  }
  let task = str("task");
  const taskFile = str("task-file");
  if (taskFile !== undefined) {
    const text = readTaskFile(ctx, taskFile);
    if (typeof text === "number") return text;
    task = text;
  }
  const accessFlag = str("access");
  const access = accessFlag === undefined ? undefined : parseWorkerAccess(accessFlag);
  if (accessFlag !== undefined && access === undefined) {
    return fail(ctx, {
      what: `"${accessFlag}" is not an access preset`,
      detail: [`Use one of: ${WORKER_ACCESS.join(", ")}.`],
      fix: help,
      exit: 2,
      ref: "e_usage",
    });
  }
  const model = cleanModelName(str("model"));
  const effort = cleanModelName(str("effort"));
  for (const [flag, given, clean] of [
    ["model", str("model"), model],
    ["effort", str("effort"), effort],
  ] as const) {
    if (given !== undefined && clean === undefined) {
      return fail(ctx, {
        what: `--${flag} is empty, too long or has a line break`,
        detail: ["Give the CLI's own name, up to 200 characters."],
        fix: help,
        exit: 2,
        ref: "e_usage",
      });
    }
  }
  const window = parsed.values.window === true;
  const yes = parsed.values.yes === true;

  // The adapter knows best whether its CLI works; a CLI with no adapter is looked up on PATH.
  const adapter = ctx.adapters.find((a) => a.cli === cli);
  if (adapter && !(await adapter.detect(adapterEnv(ctx))).installed) {
    return fail(ctx, {
      what: `${adapter.displayName} is not installed`,
      detail: [`conveno could not run ${cli} --version.`],
      fix: "Install it, or check that its folder is on PATH.",
      exit: 1,
      ref: "e_spawn",
    });
  }

  // A window nobody can see would look like success, so say so before asking anything.
  const noWindow = window ? windowBlock(ctx.platform, ctx.env) : undefined;
  if (noWindow) {
    return fail(ctx, {
      what: "Could not start the session",
      detail: [noWindow],
      fix: `Run it in the background: drop ${cmd(t, "--window")}.`,
      exit: 1,
      ref: "e_spawn",
    });
  }

  if (!yes) {
    if (!ctx.interactive) {
      return fail(ctx, {
        what: "Needs a terminal to confirm",
        detail: ["Nothing was started."],
        fix: `Run the same command with ${cmd(t, "--yes")} to start the session without asking.`,
        exit: 2,
        ref: "e_no_tty",
      });
    }
    const where = tilde(resolve(ctx.cwd, str("cwd") ?? "."), ctx.home);
    const question = `Start ${cli} in ${where}${window ? "" : " in the background"}${task ? " with a first task" : ""}?`;
    if (!(await ctx.confirm(question, true))) {
      ctx.out(`${t.status("info")} Nothing was started.\n`);
      return 0;
    }
  }

  let client: Awaited<ReturnType<Ctx["connect"]>>;
  try {
    client = await ctx.connect(connectOpts(ctx, true));
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: "Conveno's background service cannot be reached",
      detail: [problem.why],
      fix: problem.fix,
      exit: 1,
      ref: "e_daemon",
    });
  }
  try {
    const runner = ctx.spawnRunner ?? [process.execPath, process.argv[1] ?? "conveno"];
    const deps = realSpawnDeps({
      platform: ctx.platform,
      env: ctx.env,
      home: ctx.home,
      dataDir: ctx.dataDir,
      client,
      runner,
    });
    const res = await spawnSession(deps, {
      cli,
      callerCwd: ctx.cwd,
      cwd: str("cwd"),
      name: str("name"),
      task,
      window,
      access,
      model,
      effort,
      confineToHome: false,
      onProgress: (line) => ctx.err(`${t.paint("quiet", line)}\n`),
    });
    const how = res.window ? (res.terminal ?? "terminal") : "background";
    ctx.out(
      `${t.status("ok")} ${t.bold(`Started ${res.name}`)} ${t.paint("quiet", `(${res.cli}, ${how}) in ${tilde(res.cwd, ctx.home)}`)}\n`,
    );
    if (res.task === "message") {
      ctx.out(`  The first task was sent to it as a Conveno message.\n`);
    }
    if (!res.window) {
      ctx.out(`  End it with ${cmd(t, `conveno stop ${res.name}`)}.\n`);
    }
    if (res.logPath) ctx.out(`  Output: ${tilde(res.logPath, ctx.home)}\n`);
    ctx.out(
      `  ${t.paint("quiet", `${cmd(t, "conveno status")} lists it. Message it with send to: ${res.name}.`)}\n`,
    );
    return 0;
  } catch (e) {
    if (e instanceof SpawnError) {
      return fail(ctx, {
        what: "Could not start the session",
        detail: [e.message],
        ...(e.fix ? { fix: e.fix } : {}),
        exit: 1,
        ref: "e_spawn",
      });
    }
    throw e;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/**
 * Hands the window's token to the daemon over the same-user socket, and keeps the connection open
 * while the CLI runs: the daemon forgets the token when it closes.
 */
const giveToken =
  (ctx: Ctx): GiveToken =>
  async (hostPid, token) => {
    const c = await ctx.connect(connectOpts(ctx, false));
    try {
      await c["wake.token"]({ hostPid, token });
    } catch (e) {
      await c.close().catch(() => undefined);
      throw e;
    }
    return () => c.close();
  };

/** `conveno spawn-run <launch file>`: what a spawned terminal runs. Not for people. */
export async function runSpawnRun(ctx: Ctx, argv: string[]): Promise<number> {
  const [file] = argv;
  if (!file) {
    return fail(ctx, {
      what: "conveno spawn-run needs a launch file",
      detail: ["It is started by conveno spawn inside the new terminal."],
      fix: `Run ${cmd(ctx.theme, "conveno spawn <cli>")} instead.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  try {
    return await runLaunchFile(file, giveToken(ctx));
  } catch (e) {
    return fail(ctx, {
      what: "Could not read the launch file",
      detail: [e instanceof Error ? e.message : String(e)],
      fix: `Run ${cmd(ctx.theme, "conveno spawn <cli>")} again.`,
      exit: 1,
      ref: "e_spawn",
    });
  }
}
