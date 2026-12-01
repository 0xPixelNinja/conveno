import { ConvenoError } from "@conveno/core";
import {
  PEEK_DEFAULT_TURNS,
  PEEK_MAX_TURNS,
  RpcErrorCode,
  SessionId,
  SessionNameInput,
} from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail, localStamp, plural } from "./fmt.js";

type Client = Awaited<ReturnType<Ctx["connect"]>>;

async function connectOrFail(ctx: Ctx): Promise<Client | number> {
  const t = ctx.theme;
  try {
    return await ctx.connect(connectOpts(ctx, false));
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: problem.notRunning
        ? "Conveno's background service is not running"
        : "Conveno's background service cannot be reached",
      detail: [
        problem.notRunning
          ? "Sessions live in the daemon, so there is nothing to peek at until it runs."
          : problem.why,
      ],
      fix: problem.notRunning ? `Run ${cmd(t, "conveno daemon start")}.` : problem.fix,
      exit: 1,
      ref: "e_daemon",
    });
  }
}

const isSessionRef = (s: string): boolean =>
  SessionId.safeParse(s).success || SessionNameInput.safeParse(s).success;

function badSession(ctx: Ctx, name: string): number {
  return fail(ctx, {
    what: `"${name}" is not a session name`,
    detail: ['Names use lowercase letters, digits and ".", "_", "@" or "-".'],
    fix: `Run ${cmd(ctx.theme, "conveno status")} to see the names.`,
    exit: 2,
    ref: "e_usage",
  });
}

/** `conveno peek on|off [session]`: the owner's switch. */
async function runSwitch(
  ctx: Ctx,
  peekable: boolean,
  session: string | undefined,
): Promise<number> {
  const t = ctx.theme;
  if (session !== undefined && !isSessionRef(session)) return badSession(ctx, session);
  const client = await connectOrFail(ctx);
  if (typeof client === "number") return client;
  try {
    const res = await client["session.setPeekable"]({
      peekable,
      ...(session !== undefined ? { session } : {}),
    });
    if (res.sessions.length === 0) {
      ctx.out(`${t.status("info")} No online sessions, so nothing changed.\n`);
      return 0;
    }
    const names = res.sessions.map((s) => s.name).join(", ");
    ctx.out(
      `${t.status("ok")} Peek is ${t.bold(peekable ? "on" : "off")} for ${plural(res.sessions.length, "session")}: ${names}\n`,
    );
    if (session === undefined) {
      ctx.out(
        `  ${t.paint("quiet", "Sessions that start later are peekable by default. Run it again after they start.")}\n`,
      );
    }
    return 0;
  } catch (e) {
    return daemonFailure(ctx, e);
  } finally {
    await client.close().catch(() => undefined);
  }
}

function daemonFailure(ctx: Ctx, e: unknown): number {
  const t = ctx.theme;
  if (e instanceof ConvenoError) {
    const permission = e.code === RpcErrorCode.PermissionRequired;
    return fail(ctx, {
      what: permission ? "Peek is turned off for that session" : e.message,
      ...(permission ? { detail: [e.message] } : {}),
      fix:
        e.code === RpcErrorCode.NotFound
          ? `Run ${cmd(t, "conveno status")} to see the sessions that are online.`
          : permission
            ? "Its owner turns peek on again with the command above."
            : `Run ${cmd(t, "conveno doctor")} if this keeps happening.`,
      exit: 1,
      ref: permission ? "e_peek_off" : "e_peek",
    });
  }
  const problem = daemonProblem(t, e);
  return fail(ctx, {
    what: "The Conveno daemon could not answer",
    detail: [problem.why],
    fix: problem.fix,
    exit: 1,
    ref: "e_daemon",
  });
}

/** `conveno peek <session> [-n N] [--raw-json]`: what another session did lately, secrets redacted. */
export async function runPeek(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "peek");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [first, second] = parsed.positionals;
  if (first === undefined) {
    return fail(ctx, {
      what: "conveno peek needs a session",
      detail: ["Name the session to read, or use on or off to switch peek for your sessions."],
      fix: `For example ${cmd(t, "conveno peek claude@api-1")} or ${cmd(t, "conveno peek off")}.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  if (first === "on" || first === "off") return runSwitch(ctx, first === "on", second);
  if (!isSessionRef(first)) return badSession(ctx, first);

  const nText = typeof parsed.values.n === "string" ? parsed.values.n : undefined;
  const n = nText === undefined ? PEEK_DEFAULT_TURNS : Number(nText);
  if (!Number.isInteger(n) || n < 1 || n > PEEK_MAX_TURNS) {
    return fail(ctx, {
      what: `"${nText}" is not a number of turns`,
      detail: [`Use a whole number from 1 to ${PEEK_MAX_TURNS}.`],
      fix: `For example ${cmd(t, `conveno peek ${first} -n 20`)}.`,
      exit: 2,
      ref: "e_usage",
    });
  }

  const client = await connectOrFail(ctx);
  if (typeof client === "number") return client;
  try {
    const res = await client["session.peek"]({ target: first, lastTurns: n });
    if (parsed.values["raw-json"] === true) {
      ctx.out(`${JSON.stringify(res, null, 2)}\n`);
      return 0;
    }
    ctx.out(
      `${t.bold(res.session.name)} ${t.paint("quiet", `${res.session.cli}, last ${plural(res.turns.length, "turn")}, secrets redacted (best effort)`)}\n`,
    );
    if (res.turns.length === 0)
      ctx.out(`\n${t.paint("quiet", "The transcript has no turns yet.")}\n`);
    for (const turn of res.turns) {
      const stamp = turn.at ? ` ${t.paint("quiet", localStamp(turn.at))}` : "";
      ctx.out(
        `\n${t.bold(turn.role)}${stamp}\n${turn.text.replace(/\n/g, "\n  ").replace(/^/, "  ")}\n`,
      );
    }
    if (res.truncated) {
      ctx.out(
        `\n${t.paint("quiet", `Earlier turns, or long text, are left out. ${cmd(t, `conveno peek ${first} -n ${PEEK_MAX_TURNS}`)} reads more.`)}\n`,
      );
    }
    return 0;
  } catch (e) {
    return daemonFailure(ctx, e);
  } finally {
    await client.close().catch(() => undefined);
  }
}
