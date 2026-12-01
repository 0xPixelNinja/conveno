import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Adapter,
  type CompatStatus,
  type ConfigChange,
  type ConfigComponent,
  compatStatus,
  type DeliveryCapabilities,
  type Detection,
} from "@conveno/core";
import { acpDoctorLines } from "./acp-doctor.js";
import { COMMANDS, parseFlags } from "./args.js";
import { adapterEnv, type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, errorBlock, fail, plainError, plural, warnBlock } from "./fmt.js";
import { parseCliList } from "./init.js";

/** `ok`: set up. `missing`: not set up. `outdated`: set up by an older Conveno and needs `init`. */
export type Part = "ok" | "missing" | "outdated";

export interface Row {
  adapter: Adapter;
  detection: Detection;
  mcp: Part | null;
  hooks: Part | null;
  planError?: string;
  /** What `plan` returned. Unset when the CLI is not installed or the plan failed. */
  changes?: ConfigChange[];
}

/** One piece Conveno installs into a CLI, for `conveno doctor --verbose`. */
export interface Piece {
  name: string;
  state: Part;
}

/** `old` is what the table calls "needs update". */
const pieceWord = (s: Part): string => (s === "outdated" ? "old" : s);

/**
 * Every piece of a CLI's setup with its state. The full list is what the adapter plans for an empty
 * home, so it is always the adapter's real plan. A piece is missing or old when the real plan
 * still has it, and ok when it does not.
 */
export async function pieces(ctx: Ctx, row: Row): Promise<Piece[]> {
  const { adapter } = row;
  const kinds = new Map<string, "add" | "update">();
  const order: { name: string; component: ConfigComponent }[] = [];
  const note = (c: ConfigChange, into?: Map<string, "add" | "update">) => {
    for (const p of c.parts ?? [
      {
        name: c.component === "mcp" ? "MCP server" : "hooks",
        kind: c.kind === "add" ? "add" : "update",
      },
    ]) {
      if (into) into.set(p.name, p.kind);
      else if (!order.some((o) => o.name === p.name))
        order.push({ name: p.name, component: c.component });
    }
  };
  const dir = await mkdtemp(join(tmpdir(), "conveno-doctor-"));
  try {
    const blank = await adapter.plan({ ...adapterEnv(ctx), home: dir, env: {} });
    for (const c of blank) note(c);
  } catch {
    // The real plan below still names what it can.
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  for (const c of row.changes ?? []) {
    note(c, kinds);
    note(c);
  }
  const hasHooks = row.hooks !== null;
  return order
    .filter((o) => o.component === "mcp" || hasHooks)
    .map((o) => {
      const k = kinds.get(o.name);
      return {
        name: o.name,
        state: row.planError
          ? "missing"
          : k === undefined
            ? "ok"
            : k === "add"
              ? "missing"
              : "outdated",
      };
    });
}

/** What the plan says about one part: nothing to do, an addition, or an update to what is there. */
function partState(changes: ConfigChange[], component: ConfigComponent): Part {
  const mine = changes.filter((c) => c.component === component);
  if (mine.length === 0) return "ok";
  return mine.some((c) => c.kind === "add") ? "missing" : "outdated";
}

/** Time allowed for the one process-table query. */
const ANCESTRY_TIMEOUT_MS = 5_000;

const tierWord = (t: Adapter["deliveryTier"]): string => (t === "next_turn" ? "next turn" : t);

const hasAny = (c: DeliveryCapabilities | undefined): boolean =>
  c !== undefined && (c.nextTurn || c.endOfTurn || c.idleWake);

/**
 * The delivery tiers that work right now for one CLI: what the adapter can do for this version,
 * once its hooks (or plugin) are in place. Without them only the inbox tool is left.
 */
export function activeTiers(row: Pick<Row, "adapter" | "detection" | "hooks">): string[] {
  const caps = row.adapter.delivery?.(row.detection);
  if (!caps)
    return row.adapter.deliveryTier === "inbox" || row.hooks === "ok"
      ? [tierWord(row.adapter.deliveryTier)]
      : ["inbox"];
  if (!hasAny(caps) || row.hooks !== "ok") return ["inbox"];
  return [
    ...(caps.nextTurn ? ["next turn"] : []),
    ...(caps.endOfTurn ? ["end of turn"] : []),
    ...(caps.idleWake ? ["idle wake"] : []),
  ];
}

export async function inspect(ctx: Ctx, adapter: Adapter): Promise<Row> {
  const env = adapterEnv(ctx);
  let detection: Detection;
  try {
    detection = await adapter.detect(env);
  } catch {
    detection = { installed: false, configPaths: [] };
  }
  if (!detection.installed) return { adapter, detection, mcp: null, hooks: null };
  const hasHooks = adapter.deliveryTier !== "inbox" || hasAny(adapter.delivery?.(detection));
  try {
    const changes = await adapter.plan(env);
    return {
      adapter,
      detection,
      mcp: partState(changes, "mcp"),
      hooks: hasHooks ? partState(changes, "hooks") : null,
      changes,
    };
  } catch (e) {
    return {
      adapter,
      detection,
      mcp: "missing",
      hooks: hasHooks ? "missing" : null,
      planError: plainError(e),
    };
  }
}

/**
 * A note for a CLI outside the tested range. Older than the minimum is a problem. Past the tested
 * major or minor version is a warning. A patch release ahead gets only the short table note: CLIs
 * like Claude Code ship patches almost daily, and they rarely change config or hook formats.
 */
function versionBlock(
  t: Ctx["theme"],
  adapter: Adapter,
  version: string | undefined,
  status: CompatStatus,
): { text: string; problem: boolean } | undefined {
  const name = adapter.displayName;
  if (status.kind === "older") {
    return {
      problem: true,
      text: errorBlock(t, {
        what: `${name} ${version} is older than Conveno supports`,
        detail: [`Conveno needs ${name} ${status.minimum} or newer.`],
        fix: `Upgrade ${name}, then run ${cmd(t, "conveno doctor")} again.`,
        exit: 1,
        ref: "e_cli_old",
      }),
    };
  }
  if (status.kind === "newer" && status.minor) {
    return {
      problem: false,
      text: warnBlock(
        t,
        `${name} ${version} is newer than the ${status.verified} Conveno was tested with.`,
        "Nothing to do unless messages stop arriving. Please report it at https://github.com/0xPixelNinja/conveno/issues if something breaks.",
        "CLI vendors change config and hook formats often. A nightly check tests the newest releases and raises the tested version when they pass.",
      ),
    };
  }
  return undefined;
}

export async function runDoctor(ctx: Ctx, argv: string[] = []): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "doctor");
  let adapters = ctx.adapters;
  let verbose = false;
  if (spec) {
    const parsed = parseFlags(ctx, spec, argv);
    if (typeof parsed === "number") return parsed;
    const chosen = parseCliList(
      typeof parsed.values.cli === "string" ? parsed.values.cli : undefined,
      ctx,
    );
    if (!Array.isArray(chosen)) {
      return fail(ctx, {
        what: chosen.message,
        fix: `Pass ${cmd(t, "--cli claude,codex,opencode")} or leave it out.`,
        ...(chosen.suggestion ? { didYouMean: chosen.suggestion } : {}),
        exit: 2,
        ref: "e_usage",
      });
    }
    adapters = chosen;
    verbose = parsed.values.verbose === true;
  }
  let ok = 0;
  let warnings = 0;
  let problems = 0;
  const notes: string[] = [];

  // Daemon.
  let daemonLine: string[];
  try {
    const client = await ctx.connect(connectOpts(ctx, false));
    try {
      const { sessions } = await client["session.list"]({ includeOffline: true });
      daemonLine = [`  ${t.status("ok")} daemon`, `running, ${plural(sessions.length, "session")}`];
      ok++;
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (e) {
    const problem = daemonProblem(t, e);
    if (problem.notRunning) {
      daemonLine = [`  ${t.status("warn")} daemon`, "not running"];
      warnings++;
      notes.push(
        warnBlock(t, "Conveno's background service is not running.", problem.fix, problem.why),
      );
    } else {
      daemonLine = [`  ${t.status("error")} daemon`, "cannot be reached"];
      problems++;
      notes.push(
        errorBlock(t, {
          what: "Conveno's background service cannot be reached",
          detail: [problem.why],
          fix: problem.fix,
          exit: 1,
          ref: "e_daemon",
        }),
      );
    }
  }
  ctx.out(`${columns([daemonLine]).join("\n")}\n\n`);

  // Process ancestry: hooks use it to find their session. It is quiet when it works.
  if (!(await ctx.ancestry(ANCESTRY_TIMEOUT_MS)).complete) {
    warnings++;
    notes.push(
      warnBlock(
        t,
        "Process ancestry is unavailable.",
        `Run ${cmd(t, "conveno doctor")} from a normal desktop session, or allow this user to read the process list. Messages still reach the inbox tool either way.`,
        ctx.platform === "win32"
          ? "Windows refused the process list (WMI denies it to non-admin remote logons such as SSH). A hook can then only match a session whose CLI is its direct parent, so next-turn delivery can miss sessions started through a launcher such as conveno.cmd."
          : "The process list could not be read. A hook can then only match a session whose CLI is its direct parent, so next-turn delivery can miss sessions started through a launcher or a shell.",
      ),
    );
  }

  // CLIs.
  const rows = await Promise.all(adapters.map((a) => inspect(ctx, a)));
  const q = (w: string) => t.paint("quiet", w);
  const table: string[][] = [
    [`    ${q("CLI")}`, q("NAME"), q("VERSION"), q("MCP"), q("HOOKS"), q("DELIVERY"), q("NOTE")],
  ];
  const yesNo = (v: Part | null): string =>
    v === null
      ? q("n/a")
      : v === "ok"
        ? "yes"
        : t.paint("warn", v === "missing" ? "not configured" : "needs update");
  for (const r of rows) {
    const { adapter, detection } = r;
    if (!detection.installed) {
      table.push([
        `  ${t.glyph("offline")} ${adapter.cli}`,
        adapter.displayName,
        "",
        "",
        "",
        "",
        q("not found on PATH"),
      ]);
      continue;
    }
    const good = r.mcp === "ok" && (r.hooks === null || r.hooks === "ok") && !r.planError;
    const compat = compatStatus(adapter.cli, detection.version, ctx.compat);
    const tiers = activeTiers(r);
    let note = tiers.includes("idle wake")
      ? "auto mode wakes idle sessions"
      : tiers.includes("end of turn")
        ? "auto mode: at the end of a turn, no idle wake"
        : tiers.includes("next turn")
          ? "delivered at the next prompt"
          : "read through the inbox tool";
    if (!good) {
      note = r.planError
        ? "config could not be read"
        : r.mcp === "outdated" || r.hooks === "outdated"
          ? "needs an update"
          : "not fully configured";
    }
    if (compat.kind === "older") note = `older than the minimum ${compat.minimum}`;
    else if (compat.kind === "newer" && good) note = `newer than tested (${compat.verified})`;
    const glyph =
      compat.kind === "older"
        ? t.status("error")
        : good && !(compat.kind === "newer" && compat.minor)
          ? t.status("ok")
          : t.status("warn");
    table.push([
      `  ${glyph} ${adapter.cli}`,
      adapter.displayName,
      detection.version ?? "",
      yesNo(r.mcp),
      yesNo(r.hooks),
      tiers.join(", "),
      q(note),
    ]);
    if (r.planError) {
      problems++;
      notes.push(
        errorBlock(t, {
          what: `${adapter.displayName} config could not be read`,
          detail: [r.planError],
          fix: "Repair the file named above, then run conveno doctor again.",
          exit: 1,
          ref: "e_config",
        }),
      );
    } else if (good) {
      if (compat.kind !== "older" && !(compat.kind === "newer" && compat.minor)) ok++;
    } else {
      warnings++;
      const named = [
        ["the MCP server", r.mcp],
        ["the hooks", r.hooks],
      ] as const;
      const list = (state: Part) =>
        named
          .filter(([, s]) => s === state)
          .map(([n]) => n)
          .join(" and ");
      const missing = list("missing");
      const outdated = list("outdated");
      const fix = `Run ${cmd(t, "conveno init")}, then restart open ${adapter.displayName} sessions.`;
      // init shows its diff first, and for an outdated part the diff is only the lines that changed.
      notes.push(
        missing && outdated
          ? warnBlock(
              t,
              `${adapter.displayName} is missing ${missing} and needs an update to ${outdated}.`,
              fix,
            )
          : missing
            ? warnBlock(t, `${adapter.displayName} is missing ${missing}.`, fix)
            : warnBlock(
                t,
                `${adapter.displayName} needs an update.`,
                fix,
                `Conveno's setup for ${outdated} is from an older version. ${cmd(t, "conveno init")} shows exactly which lines change.`,
              ),
      );
    }
    const versionNote = versionBlock(t, adapter, detection.version, compat);
    if (versionNote) {
      notes.push(versionNote.text);
      if (versionNote.problem) problems++;
      else warnings++;
    }
  }
  ctx.out(`${columns(table).join("\n")}\n`);
  if (
    rows.some(
      (r) =>
        r.detection.installed && activeTiers(r).some((t) => t !== "next turn" && t !== "inbox"),
    )
  ) {
    ctx.out(
      `${q("End of turn and idle wake apply to sessions in auto mode; see conveno auto.")}\n`,
    );
  }
  if (verbose) {
    const lines: string[][] = [];
    for (const r of rows.filter((x) => x.detection.installed)) {
      for (const p of await pieces(ctx, r)) {
        lines.push([
          `  ${r.adapter.cli}`,
          p.name,
          p.state === "ok" ? "ok" : t.paint("warn", pieceWord(p.state)),
        ]);
      }
    }
    if (lines.length > 0) ctx.out(`\n${q("WHAT CONVENO ADDED")}\n${columns(lines).join("\n")}\n`);
  }
  const acpLines = acpDoctorLines(
    ctx,
    rows.filter((r) => r.detection.installed).map((r) => r.adapter.cli),
  );
  if (acpLines.length > 0) ctx.out(`${acpLines.join("\n")}\n`);
  // Optional, so never a warning: the experimental permission relay hook.
  const relayRows: string[][] = [];
  for (const r of rows) {
    if (!r.detection.installed || !r.adapter.permissionHookInstalled || r.planError) continue;
    const installed = await r.adapter.permissionHookInstalled(adapterEnv(ctx)).catch(() => false);
    relayRows.push([
      `  ${r.adapter.cli}`,
      q(
        installed
          ? "permission relay: hook installed (off until turned on per session)"
          : "permission relay: not installed (optional)",
      ),
    ]);
  }
  if (relayRows.length > 0) ctx.out(`\n${columns(relayRows).join("\n")}\n`);
  if (!rows.some((r) => r.detection.installed)) {
    notes.push(
      warnBlock(
        t,
        "No supported AI coding CLI was found on PATH.",
        "Install Claude Code, Codex CLI or OpenCode, then run conveno init.",
      ),
    );
    warnings++;
  }

  for (const n of notes) ctx.err(`\n${n.trimEnd()}\n`);
  ctx.out(`\n${ok} ok, ${plural(warnings, "warning")}, ${plural(problems, "problem")}\n`);
  return problems > 0 ? 1 : 0;
}
