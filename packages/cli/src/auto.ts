import type { ClientParams, ConvenoClient } from "@conveno/core";
import { AUTO_LIMIT_MAX, type Session, SessionId, SessionName } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail } from "./fmt.js";
import { autoText, renderSessions } from "./status.js";

/** Time allowed for the process-table query that finds the session this command runs in. */
const ANCESTRY_TIMEOUT_MS = 5_000;

type Change = Omit<ClientParams<"session.setAuto">, "session">;

/**
 * The session this command runs inside, when it is typed in a CLI's own shell (for example
 * `! conveno auto on` in Claude Code): the nearest ancestor that hosts exactly one session. A
 * command the user types may look past its first ancestor, because the user asked for it and is
 * told which session changed; hooks never do this.
 */
async function enclosingSession(ctx: Ctx, client: ConvenoClient): Promise<Session | null> {
  const { pids } = await ctx.ancestry(ANCESTRY_TIMEOUT_MS);
  for (const pid of pids) {
    const { session } = await client["session.byHost"]({ pid });
    if (session) return session;
  }
  return null;
}

const isTarget = (s: string): boolean =>
  SessionName.safeParse(s).success || SessionId.safeParse(s).success;

/** `conveno auto [on|off|resume|limit <n|default>] [<session>]`. */
export async function runAuto(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "auto");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [mode, ...rest] = parsed.positionals;
  const usage = `Run ${cmd(t, "conveno auto --help")} to see the usage.`;
  const usageError = (what: string) => fail(ctx, { what, fix: usage, exit: 2, ref: "e_usage" });

  let change: Change | undefined;
  let args = rest;
  switch (mode) {
    case undefined:
      break;
    case "on":
    case "off":
      change = { auto: mode === "on" };
      break;
    case "resume":
      change = { resume: true };
      break;
    case "limit": {
      const [value, ...after] = rest;
      if (value === undefined) return usageError("conveno auto limit needs a number or default");
      if (value === "default") change = { limit: null };
      else if (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= AUTO_LIMIT_MAX) {
        change = { limit: Number(value) };
      } else {
        return usageError(`"${value}" is not a limit from 1 to ${AUTO_LIMIT_MAX}, or default`);
      }
      args = after;
      break;
    }
    default:
      return usageError(`Unexpected argument "${mode}" for conveno auto`);
  }
  const [target, ...extra] = args;
  if (extra.length > 0) return usageError(`Unexpected argument "${extra[0]}" for conveno auto`);
  if (target !== undefined && !isTarget(target)) {
    return fail(ctx, {
      what: `"${target}" is not a session name or id`,
      fix: `Run ${cmd(t, "conveno status")} to see the names.`,
      exit: 2,
      ref: "e_usage",
    });
  }

  let client: ConvenoClient;
  try {
    client = await ctx.connect(connectOpts(ctx, false));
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
    if (change === undefined) {
      const { sessions } = await client["session.list"]({});
      ctx.out(
        sessions.length === 0 ? "No sessions online.\n" : `${renderSessions(ctx, sessions)}\n`,
      );
      return 0;
    }
    const session = target ?? (await enclosingSession(ctx, client))?.id;
    if (session === undefined) {
      return fail(ctx, {
        what: "conveno auto needs a session",
        detail: ["This command does not run inside a session Conveno knows."],
        fix: `Name one, such as ${cmd(t, "conveno auto on api-worker")}. ${cmd(t, "conveno status")} lists the names.`,
        exit: 2,
        ref: "e_usage",
      });
    }
    const s = (await client["session.setAuto"]({ session, ...change })).session;
    ctx.out(`Auto mode for ${t.bold(s.name)} is ${autoText(t, s)}.\n`);
    if (change.limit !== undefined) {
      ctx.out(
        s.autoLimit !== undefined
          ? `It may take ${s.autoLimit} automatic turns per window.\n`
          : "It uses the daemon's limit again.\n",
      );
    } else if (s.auto) {
      ctx.out(
        "Waiting messages become its next prompt when a turn ends, or right away while it is idle where its CLI allows.\n",
      );
    } else {
      ctx.out("Messages still reach it at the next prompt and through the inbox tool.\n");
    }
    return 0;
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: "Auto mode was not changed",
      detail: [problem.why],
      fix: `Run ${cmd(t, "conveno status")} to see the sessions.`,
      exit: 1,
      ref: "e_auto",
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
