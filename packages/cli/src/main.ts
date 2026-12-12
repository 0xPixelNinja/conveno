import { CLI_KINDS, type CliKind } from "@conveno/protocol";
import { runAccount, runLogin, runLogout } from "./account.js";
import {
  ALL_COMMAND_NAMES,
  COMMAND_NAMES,
  COMMANDS,
  commandHelp,
  parseFlags,
  TECHNICAL_COMMANDS,
} from "./args.js";
import type { Ctx } from "./ctx.js";
import { runDaemon } from "./daemon.js";
import { daemonProblem } from "./daemonError.js";
import { runDevices, runRelay } from "./devices.js";
import { runDoctor } from "./doctor.js";
import { rawMessage, writeErrorLog } from "./errorLog.js";
import { closest, cmd, fail, PromptCancelled, tilde } from "./fmt.js";
import { runHook } from "./hook.js";
import { runInit, runSetup } from "./init.js";
import { runRename } from "./rename.js";
import { runSend } from "./send.js";
import { runSpawn, runSpawnRun } from "./spawn.js";
import { runStatus } from "./status.js";
import { runUninstall } from "./uninstall.js";
import { noticeOnFirstRun } from "./usage.js";
import { VERSION } from "./version.js";

export const DESCRIPTION =
  "Conveno lets AI coding sessions find and message each other, on one computer or linked ones.";

export function helpText(ctx: Ctx): string {
  const t = ctx.theme;
  // The name and its arguments, without the options: "send <to> <text...>", not every flag.
  const label = (usage: string) =>
    usage
      .replace(/^conveno /, "")
      .split(/\s+[[|]/)[0]
      ?.trim() ?? usage;
  const spec = (name: string) => COMMANDS.find((c) => c.name === name);
  const rowOf = (c: { usage: string; summary: string }) => [label(c.usage), c.summary] as const;
  const app = [["conveno", "Open the Conveno app (start here)"] as const];
  const everyday = COMMANDS.filter((c) => !c.hidden).map(rowOf);
  const technical = TECHNICAL_COMMANDS.flatMap((n) => {
    const c = spec(n);
    return c ? [rowOf(c)] : [];
  });
  const other = [["--help", "Show this help"] as const, ["--version", "Show the version"] as const];
  const width =
    Math.max(...[...app, ...everyday, ...technical, ...other].map(([u]) => u.length)) + 2;
  const row = (c: string, d: string) => `  ${t.bold(c.padEnd(width))}${d}`;
  const group = (title: string, rows: readonly (readonly [string, string])[]) => [
    title,
    ...rows.map(([u, d]) => row(u, d)),
    "",
  ];
  return [
    DESCRIPTION,
    "",
    "Usage: conveno [command]",
    "",
    ...group("The app", app),
    ...group("Everyday commands", everyday),
    ...group("For scripts and technical users", technical),
    ...group("Options", other),
    `New here? Type ${cmd(t, "conveno")} to open the app.`,
    `Run ${cmd(t, "conveno <command> --help")} for more about one command.`,
    `conveno ${t.paint("info", VERSION)}`,
    "",
  ].join("\n");
}

async function runMcp(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "mcp");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const cli = typeof parsed.values.cli === "string" ? parsed.values.cli : undefined;
  if (!cli || !(CLI_KINDS as readonly string[]).includes(cli)) {
    return fail(ctx, {
      what: "conveno mcp needs a CLI name",
      detail: [`Got ${cli ? `"${cli}"` : "none"}. Known: ${CLI_KINDS.join(", ")}.`],
      fix: `Run ${cmd(t, "conveno mcp --cli claude")}, or let ${cmd(t, "conveno setup")} write the config.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  try {
    await ctx.runMcp({
      cli: cli as CliKind,
      ...(ctx.daemonEntry ? { daemonEntry: ctx.daemonEntry } : {}),
    });
    return 0;
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: "The Conveno MCP server stopped",
      detail: [problem.why],
      fix: problem.notRunning
        ? `Run ${cmd(t, "conveno doctor")} to check the daemon.`
        : problem.fix,
      exit: 1,
      ref: "e_mcp",
    });
  }
}

async function dispatch(name: string, rest: string[], ctx: Ctx): Promise<number> {
  const command = name;
  const spec = COMMANDS.find((c) => c.name === command);
  if (spec && (rest.includes("--help") || rest.includes("-h")) && command !== "hook") {
    ctx.out(commandHelp(ctx, spec));
    return 0;
  }
  switch (command) {
    case "setup":
      return runSetup(ctx, rest);
    // The older name for setup. Scripts call it, so it stays; it is not in the help.
    case "init":
      return runInit(ctx, rest);
    case "uninstall":
      return runUninstall(ctx, rest);
    case "update":
      return (await import("./update-run.js")).runUpdateCommand(ctx);
    case "status":
      return runStatus(ctx, rest);
    case "send":
      return runSend(ctx, rest);
    case "rename":
      return runRename(ctx, rest);
    case "spawn":
      return runSpawn(ctx, rest);
    // Loaded on demand: the ACP SDK is only needed here, and hooks start conveno on every turn.
    case "acp-host":
      return (await import("./acp.js")).runAcpHostCmd(ctx, rest);
    case "stop":
      return (await import("./acp.js")).runStop(ctx, rest);
    case "spawn-run":
      return runSpawnRun(ctx, rest);
    // Started by the Antigravity agent as a background command; wakes it when a message arrives. Not in help.
    case "agy-relay":
      return (await import("./agy-relay.js")).runAgyRelay(ctx, rest);
    // Started by Grok in its monitor tool; each line it prints wakes the session. Not in help.
    case "watch":
      return (await import("./watch.js")).runWatch(ctx, rest);
    // Started in the background by Grok 2's SessionStart hook; starts a turn in the window when a message waits. Not in help.
    case "grok-wake":
      return (await import("./grok-wake.js")).runGrokWake(ctx, rest);
    case "devices":
      return runDevices(ctx, rest);
    case "relay":
      return runRelay(ctx, rest);
    case "doctor":
      return runDoctor(ctx, rest);
    case "login":
      return runLogin(ctx, rest);
    case "logout":
      return runLogout(ctx, rest);
    case "account":
      return runAccount(ctx, rest);
    case "daemon":
      return runDaemon(ctx, rest);
    case "mcp":
      return runMcp(ctx, rest);
    case "hook":
      return runHook(ctx, rest);
    default: {
      const suggestion = closest(command, ALL_COMMAND_NAMES);
      return fail(ctx, {
        what: `Unknown command "${command}"`,
        detail: [`conveno ${VERSION} has: ${COMMAND_NAMES.join(", ")}.`],
        fix: `Run ${cmd(ctx.theme, "conveno --help")} to see usage.`,
        ...(suggestion ? { didYouMean: `Did you mean ${suggestion}?` } : {}),
        exit: 2,
        ref: "e_usage",
      });
    }
  }
}

/**
 * `conveno` alone opens the app, but only in a real terminal: not piped, not CI, not TERM=dumb.
 * Everything else prints the help, as before.
 */
export function opensApp(
  env: Readonly<Record<string, string | undefined>>,
  tty: { stdin: boolean; stdout: boolean } = {
    stdin: Boolean(process.stdin.isTTY),
    stdout: Boolean(process.stdout.isTTY),
  },
): boolean {
  if (!tty.stdin || !tty.stdout) return false;
  if (env.CI && env.CI !== "0" && env.CI.toLowerCase() !== "false") return false;
  return env.TERM !== "dumb";
}

/** Run one command line. Returns the exit code. Never throws. */
export async function main(argv: string[], ctx: Ctx): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined && opensApp(ctx.env)) {
    try {
      // Loaded here and nowhere else: Ink and React are not part of a hook's start-up.
      const code = await (await import("./tui/run.js")).runTui(ctx);
      // The app's screen would hide the terms line, so someone who never ran setup sees it once
      // here, after the app closes. Sending starts only after that.
      noticeOnFirstRun(ctx, command);
      return code;
    } catch (e) {
      ctx.err(`The app could not start (${rawMessage(e)}). Showing the help instead.\n`);
      ctx.out(helpText(ctx));
      return 0;
    }
  }
  switch (command) {
    case undefined:
    case "--help":
    case "-h":
    case "help":
      ctx.out(helpText(ctx));
      return 0;
    case "--version":
    case "-v":
    case "version":
      ctx.out(`${VERSION}\n`);
      return 0;
  }
  noticeOnFirstRun(ctx, command);
  try {
    return await dispatch(command, rest, ctx);
  } catch (e) {
    // Ctrl+C at a question: the shell's own code for it, no message.
    if (e instanceof PromptCancelled) {
      ctx.err("\n");
      return 130;
    }
    // An unexpected error must show its cause. `plainError` would hide a TypeError behind
    // "internal error", so print the message itself and keep the stack in a log file.
    const log = await writeErrorLog(ctx, argv, e);
    return fail(ctx, {
      what: "conveno stopped before it could finish",
      detail: [rawMessage(e), ...(log ? [`The full error is in ${tilde(log, ctx.home)}.`] : [])],
      fix: `Run ${cmd(ctx.theme, "conveno doctor")} to check the install, then try again.`,
      exit: 1,
      ref: "e_internal",
    });
  }
}
