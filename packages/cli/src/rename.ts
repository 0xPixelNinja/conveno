import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail, plainError } from "./fmt.js";
import { findSessionWithSuggestion } from "./pick.js";

/** `conveno rename <session> <new-name>`. */
export async function runRename(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "rename");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [session, name, ...extra] = parsed.positionals;
  if (!session || !name || extra.length > 0) {
    return fail(ctx, {
      what: "conveno rename needs a session and a new name",
      fix: `For example ${cmd(t, "conveno rename claude@app-1 planner")}.`,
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
        ? "Conveno's background service is not running"
        : "Conveno's background service cannot be reached",
      detail: [problem.notRunning ? "There are no sessions to rename." : problem.why],
      fix: problem.notRunning ? `Run ${cmd(t, "conveno daemon start")}.` : problem.fix,
      exit: 1,
      ref: "e_daemon",
    });
  }
  try {
    const { session: found, suggestion } = await findSessionWithSuggestion(client, session);
    if (!found) {
      return fail(ctx, {
        what: `No session "${session}"`,
        fix: suggestion
          ? `Did you mean ${suggestion}? Run ${cmd(t, "conveno status")} to see the names.`
          : `Run ${cmd(t, "conveno status")} to see the names.`,
        exit: 1,
        ref: "e_session",
      });
    }
    if (found.status === "offline") {
      return fail(ctx, {
        what: `${found.name} is offline`,
        detail: ["Only a session that is online can be renamed."],
        fix: `Run ${cmd(t, "conveno status")} to see who is online.`,
        exit: 1,
        ref: "e_session",
      });
    }
    const res = await client["session.rename"]({ sessionId: found.id, name });
    ctx.out(`${t.status("ok")} ${t.bold(found.name)} is now ${t.bold(res.session.name)}.\n`);
    return 0;
  } catch (e) {
    return fail(ctx, {
      what: "The session was not renamed",
      detail: [plainError(e)],
      fix: `Pick another name, or run ${cmd(t, "conveno status")} to see the names in use.`,
      exit: 1,
      ref: "e_rename",
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
