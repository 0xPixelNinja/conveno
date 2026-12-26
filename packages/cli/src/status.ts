import type { Theme } from "@conveno/brand";
import { UPDATING } from "@conveno/core";
import type { IpcResult, Session } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { isHeldStopped } from "./daemon.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, plural, tilde, warnBlock } from "./fmt.js";
import { workerAccessLine } from "./helper-access.js";
import { startedByLabel } from "./started-by.js";
import { HELD_STOPPED, isUninstalled, NOT_SET_UP, updateRunning } from "./tools.js";

function stateCell(theme: Theme, s: Session): { glyph: string; word: string } {
  // Missed its heartbeats: nothing changed for it, it is just not answering right now.
  if (s.awaySince !== undefined) return { glyph: theme.status("idle"), word: "away" };
  // Busy is the terminal's own ink, so the glyph is not painted.
  if (s.status === "busy") return { glyph: theme.glyph("busy"), word: "working" };
  return { glyph: theme.status("idle"), word: "idle" };
}

/** Sessions grouped by project folder, the way brand/components/terminal.md lays them out. */
function renderSessions(ctx: Ctx, sessions: Session[]): string {
  const t = ctx.theme;
  const q = (w: string) => t.paint("quiet", w);
  const toolName = (cli: string) => ctx.adapters.find((a) => a.cli === cli)?.displayName ?? cli;
  const waiting = sessions.some((s) => (s.unreadCount ?? 0) > 0);
  const doing = sessions.some((s) => s.statusText);
  const groups = new Map<string, Session[]>();
  // Sessions on other devices group by device and path; their paths are on that machine.
  const keyOf = (s: Session) =>
    s.remote ? `${s.repo?.root ?? s.cwd}\u0000${s.deviceName ?? ""}` : (s.repo?.root ?? s.cwd);
  for (const s of sessions) {
    const key = keyOf(s);
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const blocks: string[] = [];
  for (const key of [...groups.keys()].sort()) {
    const list = (groups.get(key) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    const head = [
      `  ${q("SESSION")}`,
      q("AI TOOL"),
      q("STATE"),
      ...(waiting ? [q("WAITING")] : []),
      ...(doing ? [q("WORKING ON")] : []),
    ];
    const rows = list.map((s) => {
      const st = stateCell(t, s);
      const started = startedByLabel(s);
      const tags = started ? [q(started)] : [];
      return [
        `${st.glyph} ${t.bold(s.name)}${tags.length > 0 ? ` ${tags.join(" ")}` : ""}`,
        (s.variant === "app" ? "Antigravity app" : toolName(s.cli)) +
          (s.model ? q(` · ${s.model.length > 30 ? `${s.model.slice(0, 29)}…` : s.model}`) : ""),
        st.word,
        ...(waiting ? [s.unreadCount ? String(s.unreadCount) : q("none")] : []),
        ...(doing ? [s.statusText ?? ""] : []),
      ];
    });
    const lines = columns([head, ...rows]);
    const [headLine, ...rowLines] = lines;
    const [path, device] = key.split("\u0000");
    const title =
      device === undefined
        ? t.bold(tilde(key, ctx.home))
        : `${t.bold(path ?? "")} ${q(`on ${device || "another computer"}`)}`;
    blocks.push([`  ${title}`, `  ${headLine}`, ...rowLines.map((l) => `  ${l}`)].join("\n"));
  }
  return blocks.join("\n\n");
}

/** The relay part of the status header line. */
function relaySummary(r: IpcResult<"relay.status"> | undefined): string {
  if (!r) return "off";
  switch (r.state) {
    case "connected": {
      const online = r.peers.filter((p) => p.online).length;
      return `connected, ${plural(online, "other computer")} online`;
    }
    case "connecting":
      return "connecting";
    case "disconnected":
      return "not connected, trying again";
    case "revoked":
      return "off, this computer was removed";
    case "upgrade_required":
      return "off, Conveno needs an update";
    case "unpaired":
      return "off, not linked";
    default:
      return "off";
  }
}

export async function runStatus(ctx: Ctx, argv: string[] = []): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "status");
  const parsed = spec ? parseFlags(ctx, spec, argv) : undefined;
  if (typeof parsed === "number") return parsed;
  const json = parsed?.values.json === true;
  const updating = updateRunning(ctx);
  if (updating || isUninstalled(ctx)) {
    const message = `${t.status("info")} ${updating ? UPDATING : NOT_SET_UP.replace("conveno", cmd(t, "conveno"))}\n`;
    if (json) {
      ctx.err(message);
      return 1;
    }
    ctx.out(message);
    return 0;
  }
  let client: Awaited<ReturnType<Ctx["connect"]>>;
  try {
    client = await ctx.connect(connectOpts(ctx, false));
  } catch (e) {
    const problem = daemonProblem(t, e);
    if (await isHeldStopped(ctx)) {
      const message = `${t.status("info")} ${HELD_STOPPED.replace("conveno daemon start", cmd(t, "conveno daemon start"))}\n`;
      if (json) {
        ctx.err(message);
        return 1;
      }
      ctx.out(message);
      return 0;
    }
    ctx.err(
      problem.notRunning
        ? warnBlock(
            t,
            "Conveno is not running right now.",
            `Open one of your AI tools and it starts by itself. If you have not connected your AI tools yet, type ${cmd(t, "conveno")} to open the app.`,
            "Sessions are listed by Conveno's background service, and it is not running.",
          )
        : warnBlock(t, "Conveno's background service cannot be reached.", problem.fix, problem.why),
    );
    return json ? 1 : 0;
  }
  try {
    const sessions = (await client["session.list"]({})).sessions;
    if (json) {
      ctx.out(`${JSON.stringify({ sessions })}\n`);
      return 0;
    }
    const projects = new Set(sessions.map((s) => s.repo?.root ?? s.cwd)).size;
    // An older daemon (or a test double) may not know relay.status: then the relay is off.
    const relay = await (async () => client["relay.status"]({}))().catch(() => undefined);
    ctx.out(
      `${t.status("ok")} Conveno is running. ${plural(sessions.length, "session")} online.\n`,
    );
    ctx.out(`  ${t.paint("quiet", workerAccessLine(ctx))}\n`);
    if (relay && ["connected", "connecting", "disconnected"].includes(relay.state)) {
      ctx.out(`  Your other computers: ${relaySummary(relay)}\n`);
    } else if (relay?.state === "upgrade_required") {
      ctx.out(`  Your other computers: ${relaySummary(relay)}\n`);
      if (relay.detail) ctx.out(`  ${relay.detail}\n`);
    }
    if (sessions.length === 0) {
      ctx.out(
        `\nNo sessions yet. Open an AI tool you have connected (type ${cmd(t, "conveno")} to set one up) and it appears here.\n`,
      );
      return 0;
    }
    ctx.out(`\n${renderSessions(ctx, sessions)}\n\n`);
    ctx.out(`${plural(sessions.length, "session")} in ${plural(projects, "project")}\n`);
    return 0;
  } finally {
    await client.close().catch(() => undefined);
  }
}
