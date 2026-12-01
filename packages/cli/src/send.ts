import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail, plainError } from "./fmt.js";

/** `conveno send <to> <text...>`: send a message as you, the owner. */
export async function runSend(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "send");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [to, ...words] = parsed.positionals;
  let text = words.join(" ");
  if (words.length === 1 && words[0] === "-") text = (await ctx.readStdin()).replace(/\s+$/, "");
  if (!to || text.trim() === "") {
    return fail(ctx, {
      what: "conveno send needs a recipient and a text",
      fix: `For example ${cmd(t, 'conveno send lead "Please start with the tests"')}, or ${cmd(t, "conveno send worker -")} to read the text from standard input.`,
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
      detail: [problem.notRunning ? "Nobody can get the message." : problem.why],
      fix: problem.notRunning ? `Run ${cmd(t, "conveno daemon start")}.` : problem.fix,
      exit: 1,
      ref: "e_daemon",
    });
  }
  try {
    const res = await client["owner.send"]({
      to: to as never,
      text,
      urgent: parsed.values.urgent === true,
    });
    ctx.out(`${t.status("ok")} Sent to ${t.bold(res.deliveredTo.name)}.\n`);
    return 0;
  } catch (e) {
    return fail(ctx, {
      what: "The message was not sent",
      detail: [plainError(e)],
      fix: `Run ${cmd(t, "conveno status")} to see the session names.`,
      exit: 1,
      ref: "e_send",
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
