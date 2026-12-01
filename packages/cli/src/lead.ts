import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail, plainError } from "./fmt.js";
import { findSession } from "./pick.js";

/** `conveno lead <session>`: make that session the lead. */
export async function runLead(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "lead");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [session, ...extra] = parsed.positionals;
  if (!session || extra.length > 0) {
    return fail(ctx, {
      what: "conveno lead needs one session",
      fix: `For example ${cmd(t, "conveno lead planner")}. ${cmd(t, "conveno status")} lists the names.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  let client: Awaited<ReturnType<Ctx["connect"]>>;
  try {
    client = await ctx.connect(connectOpts(ctx, false));
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: problem.notRunning
        ? "The Conveno daemon is not running"
        : "The Conveno daemon cannot be reached",
      detail: [problem.notRunning ? "There are no sessions to pick from." : problem.why],
      fix: problem.notRunning ? `Run ${cmd(t, "conveno daemon start")}.` : problem.fix,
      exit: 1,
      ref: "e_daemon",
    });
  }
  try {
    const found = await findSession(client, session);
    if (!found) {
      return fail(ctx, {
        what: `No session "${session}"`,
        fix: `Run ${cmd(t, "conveno status")} to see the names.`,
        exit: 1,
        ref: "e_session",
      });
    }
    if (found.status === "offline") {
      return fail(ctx, {
        what: `${found.name} is offline`,
        detail: ["Only a session that is online can be the lead."],
        fix: `Run ${cmd(t, "conveno status")} to see who is online.`,
        exit: 1,
        ref: "e_session",
      });
    }
    await client["orchestrator.claim"]({ sessionId: found.id });
    ctx.out(`${t.status("ok")} ${t.bold(found.name)} is the lead now.\n`);
    return 0;
  } catch (e) {
    return fail(ctx, {
      what: "The lead was not changed",
      detail: [plainError(e)],
      fix: `Run ${cmd(t, "conveno status")} to see the sessions.`,
      exit: 1,
      ref: "e_lead",
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
