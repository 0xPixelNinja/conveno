import { deliveryWords, type MessageStatus, OWNER_SESSION_ID } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, fail, plainError } from "./fmt.js";

/** How long `conveno send` waits for a message to move past "saved" or "held" before it says where it is. */
const SETTLE_MS = 1_000;
const SETTLE_STEP_MS = 200;

/** The message's state now. A quick wait lets a wake report back first. Undefined if unknown. */
async function settledStatus(
  client: Awaited<ReturnType<Ctx["connect"]>>,
  id: MessageStatus["id"],
): Promise<MessageStatus | undefined> {
  const deadline = Date.now() + SETTLE_MS;
  let status: MessageStatus | undefined;
  for (;;) {
    try {
      const r = await client["message.status"]({ sessionId: OWNER_SESSION_ID, ids: [id] });
      status = r.statuses[0];
    } catch {
      return status;
    }
    // "held" too: a wake of an idle session is often held for a moment before its turn starts.
    const waiting = status?.state === "stored" || status?.state === "held";
    if (!waiting || Date.now() >= deadline) return status;
    await new Promise((r) => setTimeout(r, SETTLE_STEP_MS));
  }
}

/** True when the session is offline now: a message for it is only stored until its window is back. */
async function isOffline(
  client: Awaited<ReturnType<Ctx["connect"]>>,
  to: string,
): Promise<boolean> {
  try {
    const { sessions } = await client["session.list"]({ includeOffline: true });
    return sessions.some((s) => s.id === to && s.status === "offline");
  } catch {
    return false;
  }
}

/**
 * True when `to` is a Claude Code session. A wake hands Claude Code the message through its inbox,
 * and only a turn that starts later (up to 20 s) shows Claude got it: Claude Code may hold it for
 * the person instead, so "delivered" this soon is not confirmed.
 */
async function isClaude(client: Awaited<ReturnType<Ctx["connect"]>>, to: string): Promise<boolean> {
  try {
    const { sessions } = await client["session.list"]({ cli: "claude" });
    return sessions.some((s) => s.id === to);
  } catch {
    return false;
  }
}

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
      fix: `For example ${cmd(t, 'conveno send planner "Please start with the tests"')}, or ${cmd(t, "conveno send helper -")} to read the text from standard input.`,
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
    const status = await settledStatus(client, res.message.id);
    let where = status ? ` ${deliveryWords(status.state, status.detail)}.` : "";
    if (status?.state === "stored" && (await isOffline(client, res.deliveredTo.id))) {
      where = " Saved for when its window is back.";
    }
    if (status?.state === "delivered" && (await isClaude(client, res.deliveredTo.id))) {
      where = ` Handed to Claude Code. Run ${cmd(t, "conveno")} to see if it got through.`;
    }
    ctx.out(`${t.status("ok")} Sent to ${t.bold(res.deliveredTo.name)}.${where}\n`);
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
