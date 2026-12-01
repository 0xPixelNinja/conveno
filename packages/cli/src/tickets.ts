import type { ConvenoClient } from "@conveno/core";
import { HUMAN_ANSWERER, sanitizeLine, type Ticket, TicketId } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, fail, plural } from "./fmt.js";
import { stamp } from "./status.js";

/** Connect to a running daemon, or print why not. */
export async function connectRunning(
  ctx: Ctx,
  why: string,
): Promise<ConvenoClient | { exit: number }> {
  const t = ctx.theme;
  try {
    return await ctx.connect(connectOpts(ctx, false));
  } catch (e) {
    const problem = daemonProblem(t, e);
    return {
      exit: fail(ctx, {
        what: problem.notRunning
          ? "Conveno's background service is not running"
          : "Conveno's background service cannot be reached",
        detail: [problem.notRunning ? why : problem.why],
        fix: problem.notRunning ? `Run ${cmd(t, "conveno daemon start")}.` : problem.fix,
        exit: 1,
        ref: "e_daemon",
      }),
    };
  }
}

const oneLine = (text: string, max: number): string => {
  const flat = sanitizeLine(text);
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
};

/** The first line of a ticket, which for a permission request is its title line. */
const headline = (t: Ticket): string => oneLine(t.question.split("\n")[0] ?? "", 70);

export async function runTickets(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "questions");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const openOnly = parsed.values.open === true;

  const client = await connectRunning(
    ctx,
    "Questions live in the daemon, so there are none to list.",
  );
  if ("exit" in client) return client.exit;
  try {
    const res = await client["ticket.list"]({
      ...(openOnly ? { status: "open" as const } : {}),
      limit: 200,
    });
    const names = new Map(
      (await client["session.list"]({ includeOffline: true })).sessions.map((s) => [s.id, s.name]),
    );
    const who = (id: string): string => names.get(id as never) ?? id.slice(-6);
    if (res.tickets.length === 0) {
      ctx.out(
        `${t.status("info")} ${openOnly ? "No open questions." : "No questions yet."} ${t.paint("quiet", "Workers ask with the ask tool.")}\n`,
      );
      return 0;
    }
    const q = (w: string) => t.paint("quiet", w);
    const rows = [
      [`  ${q("TICKET")}`, q("STATE"), q("FROM"), q("TO"), q("WHEN"), q("QUESTION")],
      ...res.tickets.map((k) => [
        `  ${t.bold(k.id)}`,
        k.status === "open" ? t.paint("entry", "open") : q(k.status),
        who(k.fromSession),
        who(k.toSession),
        q(stamp(k.createdAt, ctx.now())),
        `${k.kind === "permission" ? `${t.paint("warn", "permission")} ` : ""}${headline(k)}`,
      ]),
    ];
    ctx.out(`${columns(rows).join("\n")}\n\n`);
    const hint =
      res.openCount > 0 ? ` Answer with ${cmd(t, "conveno answer <ticket> <text>")}.` : "";
    ctx.out(`${plural(res.openCount, "open question")}.${hint}\n`);
    return 0;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** A full ticket id, or the one open ticket that ends or starts with `text` (at least 6 characters). */
export function pickTicket(tickets: readonly Ticket[], text: string): Ticket | string {
  if (TicketId.safeParse(text).success) {
    return tickets.find((k) => k.id === text) ?? `No ticket ${text}.`;
  }
  if (text.length < 6) return `"${text}" is too short to name a ticket. Use at least 6 characters.`;
  const wanted = text.toUpperCase();
  const hits = tickets.filter((k) => k.id.startsWith(wanted) || k.id.endsWith(wanted));
  if (hits.length === 1 && hits[0]) return hits[0];
  return hits.length === 0
    ? `No ticket matches "${text}".`
    : `"${text}" matches ${hits.length} tickets.`;
}

export async function runAnswer(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "answer");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [id, ...words] = parsed.positionals;
  const response = words.join(" ").trim();
  if (!id || response === "") {
    return fail(ctx, {
      what: "conveno answer needs a ticket and an answer",
      fix: `For example ${cmd(t, 'conveno answer 01J8ABCD "Use sqlite"')}. ${cmd(t, "conveno questions --open")} lists the open questions.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  const client = await connectRunning(
    ctx,
    "Tickets live in the daemon, so there is nothing to answer.",
  );
  if ("exit" in client) return client.exit;
  try {
    const { tickets } = await client["ticket.list"]({ limit: 200 });
    const picked = pickTicket(tickets, id);
    if (typeof picked === "string") {
      return fail(ctx, {
        what: picked,
        fix: `Run ${cmd(t, "conveno questions --open")} to see the open questions.`,
        exit: 1,
        ref: "e_ticket",
      });
    }
    const res = await client["ticket.answer"]({ ticketId: picked.id, response });
    const who = res.ticket.kind === "permission" ? "The worker's CLI" : "The asker";
    ctx.out(
      `${t.status("ok")} ${t.bold("Answered")} ${res.ticket.id} ${t.paint("quiet", `(${res.ticket.answeredBy === HUMAN_ANSWERER ? "by you" : "recorded"}). ${who} gets it now.`)}\n`,
    );
    return 0;
  } catch (e) {
    return fail(ctx, {
      what: "The ticket could not be answered",
      detail: [e instanceof Error ? e.message : String(e)],
      fix: `Run ${cmd(t, "conveno questions")} to see its state.`,
      exit: 1,
      ref: "e_ticket",
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
