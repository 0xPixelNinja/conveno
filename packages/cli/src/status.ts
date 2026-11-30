import type { Theme } from "@conveno/brand";
import { pauseLabel } from "@conveno/core";
import type { DeliveryTier, Session } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, plural, tilde, warnBlock } from "./fmt.js";

const CLI_SHORT: Record<string, string> = {
  claude: "cl",
  codex: "cx",
  opencode: "oc",
  antigravity: "ag",
  cursor: "cu",
  copilot: "cp",
  grok: "gk",
};

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Local `HH:MM:SS`, with the date in front when it is not today. */
export function stamp(iso: string, now: Date): string {
  const d = new Date(iso);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  return day === today ? time : `${day} ${time}`;
}

export function tierText(theme: Theme, tier: DeliveryTier): string {
  switch (tier) {
    case "live":
      return theme.paint("entry", "live");
    case "next_turn":
      return "next turn";
    case "acp":
      return "ACP";
    case "inbox":
      return theme.paint("quiet", "inbox");
  }
}

function stateCell(theme: Theme, s: Session): { glyph: string; word: string } {
  if (s.status === "offline") return { glyph: theme.status("offline"), word: "offline" };
  if (s.status === "waiting_on_question")
    return { glyph: theme.status("waiting"), word: "waiting" };
  if (s.isOrchestrator) return { glyph: theme.status("orchestrator"), word: s.status };
  // Busy is the terminal's own ink, so the glyph is not painted.
  if (s.status === "busy") return { glyph: theme.glyph("busy"), word: "busy" };
  return { glyph: theme.status("idle"), word: "idle" };
}

/** `on`, `off`, `paused by limit` (the brake) or `paused by loop guard`. */
export function autoText(theme: Theme, s: Session): string {
  if (s.auto === true && s.autoPausedBy !== undefined) {
    return theme.paint("warn", pauseLabel(s.autoPausedBy));
  }
  return s.auto === true ? "on" : theme.paint("quiet", "off");
}

/** Sessions grouped by repository, the way brand/components/terminal.md lays them out. */
export function renderSessions(ctx: Ctx, sessions: Session[]): string {
  const t = ctx.theme;
  const now = ctx.now();
  const groups = new Map<string, Session[]>();
  for (const s of sessions) {
    const key = s.repo?.root ?? s.cwd;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const blocks: string[] = [];
  for (const key of [...groups.keys()].sort()) {
    const list = (groups.get(key) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    const q = (w: string) => t.paint("quiet", w);
    const head = [
      `  ${q("SESSION")}`,
      q("CLI"),
      q("TIER"),
      q("STATE"),
      q("AUTO"),
      q("UNREAD"),
      q("LAST SEEN"),
    ];
    const rows = list.map((s) => {
      const st = stateCell(t, s);
      return [
        `${st.glyph} ${t.bold(s.name)}`,
        CLI_SHORT[s.cli] ?? s.cli,
        tierText(t, s.deliveryTier),
        st.word,
        autoText(t, s),
        s.unreadCount ? String(s.unreadCount) : q("0"),
        t.paint("quiet", stamp(s.lastSeenAt, now)),
        ...(s.isOrchestrator ? [t.paint("entry", "orchestrator")] : []),
        ...(s.spawned || s.spawnedBy ? [t.paint("quiet", "spawned")] : []),
      ];
    });
    const lines = columns([head, ...rows]);
    const [headLine, ...rowLines] = lines;
    blocks.push(
      [`  ${t.bold(tilde(key, ctx.home))}`, `  ${headLine}`, ...rowLines.map((l) => `  ${l}`)].join(
        "\n",
      ),
    );
  }
  return blocks.join("\n\n");
}

export async function runStatus(ctx: Ctx, argv: string[] = []): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "status");
  let all = false;
  if (spec) {
    const parsed = parseFlags(ctx, spec, argv);
    if (typeof parsed === "number") return parsed;
    all = parsed.values.all === true;
  }
  let client: Awaited<ReturnType<Ctx["connect"]>>;
  try {
    client = await ctx.connect(connectOpts(ctx, false));
  } catch (e) {
    const problem = daemonProblem(t, e);
    ctx.err(
      problem.notRunning
        ? warnBlock(
            t,
            "The Conveno daemon is not running.",
            `Run ${cmd(t, "conveno daemon start")}, or open a supported CLI after ${cmd(t, "conveno init")}.`,
            "Sessions are listed by the daemon, and nothing is listening on its socket.",
          )
        : warnBlock(t, "The Conveno daemon cannot be reached.", problem.fix, problem.why),
    );
    return 0;
  }
  try {
    const everyone = (await client["session.list"]({ includeOffline: true })).sessions;
    const sessions = all ? everyone : everyone.filter((s) => s.status !== "offline");
    const hidden = everyone.length - sessions.length;
    const repos = new Set(sessions.map((s) => s.repo?.root ?? s.cwd)).size;
    const hint =
      hidden > 0 ? `${hidden} offline hidden, ${cmd(t, "conveno status --all")} shows them` : "";
    ctx.out(
      `daemon up ${t.status("bullet")} relay: off (local only) ${t.status("bullet")} ${plural(sessions.length, "session")}\n`,
    );
    if (sessions.length === 0) {
      ctx.out(
        hidden > 0
          ? `\nNo sessions online. ${hint}.\n`
          : `\nNo sessions yet. Open a supported CLI after ${cmd(t, "conveno init")} and it appears here.\n`,
      );
      return 0;
    }
    ctx.out(`\n${renderSessions(ctx, sessions)}\n\n`);
    ctx.out(
      `${plural(sessions.length, "session")} in ${plural(repos, "repo")}${hint ? ` ${t.status("bullet")} ${hint}` : ""}\n`,
    );
    const paused = sessions.filter((s) => s.auto === true && s.autoPausedBy !== undefined);
    for (const s of paused) {
      ctx.err(
        s.autoPausedBy === "limit"
          ? warnBlock(
              t,
              `Auto mode for ${s.name} is paused by limit.`,
              `Run ${cmd(t, `conveno auto resume ${s.name}`)}, or let the orchestrator resume it.`,
              "It took the most automatic turns its safety brake allows in the window. Its messages still arrive at the next prompt.",
            )
          : warnBlock(
              t,
              `Auto mode for ${s.name} is paused by the loop guard.`,
              `Run ${cmd(t, `conveno auto resume ${s.name}`)}, or type a prompt in that session.`,
              "A message reached it after too many automatic turns with no person in between, which is what sessions answering each other look like. Its messages still arrive at the next prompt.",
            ),
      );
    }
    return 0;
  } finally {
    await client.close().catch(() => undefined);
  }
}
