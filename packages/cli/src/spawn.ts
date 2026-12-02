import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ACP_TOOL_KINDS,
  parseWorkerAccess,
  realSpawnDeps,
  runLaunchFile,
  SPAWN_CLIS,
  SPAWN_TABLE,
  SpawnError,
  spawnSession,
  WORKER_ACCESS,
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

/** Is this word the start of an allow pattern: a tool kind or `*`, then maybe `:<title glob>`? */
const isAllowItem = (word: string): boolean => {
  const kind = word.split(":")[0]?.trim() ?? "";
  return kind === "*" || (ACP_TOOL_KINDS as readonly string[]).includes(kind);
};

/**
 * Fold every way of writing `--allow` into one `--allow=<a,b,c>`: comma separated, space separated
 * (`--allow read search`, which is what PowerShell's shim turns `--allow read,search` into), and
 * repeated. Words after `--allow` are taken as more patterns only while they look like one, so a
 * CLI name or another flag ends the list. Nothing is changed when `--allow` is not used.
 */
export function normalizeAllowArgs(argv: string[]): string[] {
  const rest: string[] = [];
  const allow: string[] = [];
  let used = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (a.startsWith("--allow=")) {
      used = true;
      allow.push(a.slice("--allow=".length));
    } else if (a === "--allow") {
      used = true;
      const value = argv[i + 1];
      if (value === undefined) {
        rest.push(a);
        continue;
      }
      allow.push(value);
      i++;
      while (
        i + 1 < argv.length &&
        isAllowItem(argv[i + 1] as string) &&
        !argv[i + 1]?.startsWith("-")
      ) {
        allow.push(argv[i + 1] as string);
        i++;
      }
    } else {
      rest.push(a);
    }
  }
  return used ? [...rest, `--allow=${allow.join(",")}`] : argv;
}

/**
 * `conveno spawn <cli> ...`: start a worker session of any CLI with a first task, and print the
 * name it registers under.
 */
export async function runSpawn(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "spawn");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, normalizeAllowArgs(argv));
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
  const window = parsed.values.window === true;
  const allowFlag = str("allow");
  const allow = allowFlag === undefined ? undefined : [allowFlag];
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
    // When an agent runs this command from its shell tool, its own session is the requester.
    // Not a hook: spawn already takes seconds, and the Windows process walk alone takes ~2.2 s.
    const { hostPid } = await ctx.ancestry(8_000);
    const requester =
      hostPid === undefined
        ? undefined
        : ((await client["session.byHost"]({ pid: hostPid }).catch(() => undefined))?.session ??
          undefined);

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
      allow,
      access,
      requester,
      confineToHome: false,
      onProgress: (line) => ctx.err(`${t.paint("quiet", line)}\n`),
    });
    const how = res.window ? (res.terminal ?? "terminal") : "background";
    ctx.out(
      `${t.status("ok")} ${t.bold(`Started ${res.name}`)} ${t.paint("quiet", `(${res.cli}, ${how}) in ${tilde(res.cwd, ctx.home)}${requester ? ` for ${requester.name}` : ""}`)}\n`,
    );
    if (res.task === "message") {
      ctx.out(`  The first task was sent to it as a Conveno message.\n`);
    }
    if (!res.window) {
      ctx.out(`  End it with ${cmd(t, `conveno stop ${res.name}`)}.\n`);
      if (res.adapter) ctx.out(`  ${t.paint("quiet", `Adapter: ${res.adapter}`)}\n`);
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
    return await runLaunchFile(file);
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
