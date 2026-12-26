import {
  type Adapter,
  type CompatStatus,
  type ConfigChange,
  type ConfigComponent,
  compatStatus,
  type DeliveryCapabilities,
  type Detection,
  type DoctorWarning,
  UPDATING,
  versionLabel,
} from "@conveno/core";
import { acpDoctorLines } from "./acp-doctor.js";
import { COMMANDS, parseFlags } from "./args.js";
import { adapterEnv, type Ctx, connectOpts } from "./ctx.js";
import { isHeldStopped } from "./daemon.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, errorBlock, fail, plainError, plural, warnBlock } from "./fmt.js";
import { workerAccessLine } from "./helper-access.js";
import { cliListExample, parseCliList } from "./init.js";
import { chosenTools, HELD_STOPPED, isUninstalled, NOT_SET_UP, updateRunning } from "./tools.js";
import { VERSION } from "./version.js";
import { flagged, loadRules, versionBlock } from "./versions.js";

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
  /**
   * Whether idle wake is on right now. Set when the adapter keeps idle wake behind an optional
   * setup (`Adapter.optional`): it is on only once they all are. Unset: the adapter's `delivery`.
   */
  idleWake?: boolean;
  /** What the adapter's `doctorNotes` returned. */
  adapterNotes?: string[];
  adapterWarnings?: DoctorWarning[];
  /** The adapter's own words for how it wakes idle sessions (`wakeNote`). */
  wakeNote?: string;
}

/** What the plan says about one part: nothing to do, an addition, or an update to what is there. */
export function partState(changes: ConfigChange[], component: ConfigComponent): Part {
  const mine = changes.filter((c) => c.component === component);
  if (mine.length === 0) return "ok";
  return mine.some((c) => c.kind === "add") ? "missing" : "outdated";
}

/** Time allowed for the one process-table query. */
const ANCESTRY_TIMEOUT_MS = 5_000;

const versionShown = (cli: Adapter["cli"], v: string | undefined): string =>
  v === undefined ? "" : versionLabel(cli, v);

const tierWord = (t: Adapter["deliveryTier"]): string => (t === "next_turn" ? "next turn" : t);

const hasAny = (c: DeliveryCapabilities | undefined): boolean =>
  c !== undefined && (c.nextTurn || c.endOfTurn || c.idleWake);

/**
 * The delivery tiers that work right now for one CLI: what the adapter can do for this version,
 * once its hooks (or plugin) are in place. Without them only the inbox tool is left.
 */
export function activeTiers(
  row: Pick<Row, "adapter" | "detection" | "hooks"> & { idleWake?: boolean },
): string[] {
  const base = row.adapter.delivery?.(row.detection);
  const caps =
    base && row.idleWake !== undefined
      ? { ...base, idleWake: base.idleWake && row.idleWake }
      : base;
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

/**
 * What doctor and the app's setup check say about one installed CLI that is set up or should be:
 * whether it is `good`, how it was found against the version floor, the delivery tiers that work
 * now and a one-line `note`.
 */
export function toolStatus(
  r: Row,
  compatTable: Parameters<typeof compatStatus>[2],
  platform: string = process.platform,
): { good: boolean; compat: CompatStatus; tiers: string[]; note: string } {
  const good = r.mcp === "ok" && (r.hooks === null || r.hooks === "ok") && !r.planError;
  const compat = compatStatus(r.adapter.cli, r.detection.version, compatTable, platform);
  const tiers = activeTiers(r);
  let note = tiers.includes("idle wake")
    ? (r.wakeNote ?? "wakes idle sessions")
    : tiers.includes("end of turn")
      ? "wakes at the end of a turn, no idle wake"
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
  if (compat.kind === "older") note = `too old, needs ${compat.minimum} or newer`;
  if (compat.kind === "broken") note = "known problem, update it";
  return { good, compat, tiers, note };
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
  let idleWake: boolean | undefined;
  // First-run approvals are not part of idle wake.
  const wakeOptions = (adapter.optional ?? []).filter((o) => o.approval !== true);
  if (wakeOptions.length > 0) {
    idleWake = true;
    for (const o of wakeOptions) {
      if (!(await o.enabled(env).catch(() => false))) idleWake = false;
    }
  }
  const adapterNotes = await adapter.doctorNotes?.(env).catch(() => [] as string[]);
  const adapterWarnings = await adapter.doctorWarnings?.(env).catch(() => [] as DoctorWarning[]);
  const wakeNote = await adapter.wakeNote?.(env, detection).catch(() => undefined);
  const extra = {
    ...(wakeNote ? { wakeNote } : {}),
    ...(adapterNotes?.length ? { adapterNotes } : {}),
    ...(adapterWarnings?.length ? { adapterWarnings } : {}),
  };
  try {
    const changes = await adapter.plan(env);
    return {
      adapter,
      detection,
      mcp: partState(changes, "mcp"),
      hooks: hasHooks ? partState(changes, "hooks") : null,
      changes,
      ...(idleWake === undefined ? {} : { idleWake }),
      ...extra,
    };
  } catch (e) {
    return {
      adapter,
      detection,
      mcp: "missing",
      hooks: hasHooks ? "missing" : null,
      planError: plainError(e),
      ...(idleWake === undefined ? {} : { idleWake }),
      ...extra,
    };
  }
}

export async function runDoctor(ctx: Ctx, argv: string[] = []): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "doctor");
  let adapters = ctx.adapters;
  // Only the tools the user chose can be a problem. Naming tools with --cli asks about those.
  let chosen: ReadonlySet<string> | undefined;
  if (spec) {
    const parsed = parseFlags(ctx, spec, argv);
    if (typeof parsed === "number") return parsed;
    const picked = parseCliList(
      typeof parsed.values.cli === "string" ? parsed.values.cli : undefined,
      ctx,
    );
    if (!Array.isArray(picked)) {
      return fail(ctx, {
        what: picked.message,
        fix: `Pass ${cmd(t, cliListExample(ctx))} or leave it out.`,
        ...(picked.suggestion ? { didYouMean: picked.suggestion } : {}),
        exit: 2,
        ref: "e_usage",
      });
    }
    adapters = picked;
    if (typeof parsed.values.cli === "string") chosen = new Set(picked.map((a) => a.cli));
  }
  if (updateRunning(ctx)) {
    ctx.out(`${t.status("info")} ${UPDATING}\n`);
    return 0;
  }
  if (isUninstalled(ctx)) {
    ctx.out(`${t.status("info")} ${NOT_SET_UP.replace("conveno", cmd(t, "conveno"))}\n`);
    return 0;
  }
  chosen ??= new Set(await chosenTools(ctx));
  let ok = 0;
  let warnings = 0;
  let problems = 0;
  const notes: string[] = [];

  // The version rules: the one the test gave, else the public copy (3 s at most), else the
  // cached or bundled one. Doctor is the one command that may wait for the fetch.
  const rules = await loadRules(ctx);

  // Daemon.
  let daemonLine: string[];
  try {
    const client = await ctx.connect(connectOpts(ctx, false));
    try {
      const { sessions } = await client["session.list"]({});
      // An older daemon (or a test double) may not know relay.status.
      const relay = await (async () => client["relay.status"]({}))().catch(() => undefined);
      if (relay?.state === "upgrade_required") {
        warnings++;
        notes.push(
          warnBlock(
            t,
            "The relay no longer accepts this version of Conveno.",
            relay.detail ?? "Update Conveno to keep using your other computers.",
            "Your other computers cannot be reached until Conveno is updated.",
          ),
        );
      }
      const running = client.daemonVersion;
      if (running !== undefined && running !== VERSION) {
        daemonLine = [`  ${t.status("warn")} daemon`, `running ${running}, this is ${VERSION}`];
        warnings++;
        notes.push(
          warnBlock(
            t,
            "Conveno's background service is from an older version.",
            `Run ${cmd(t, "conveno")} to restart it, or ${cmd(t, "conveno daemon stop")} and open your AI tools again.`,
            `The service running now is ${running}; this install is ${VERSION}. ${cmd(t, "conveno")} and ${cmd(t, "conveno setup")} restart it for you.`,
          ),
        );
      } else {
        daemonLine = [
          `  ${t.status("ok")} daemon`,
          `running, ${plural(sessions.length, "session")}`,
        ];
        ok++;
      }
      // Sessions whose wake ended on a stale route (the tool's server moved or refused).
      const stuck = sessions.filter((s) => s.wakeIssue !== undefined && s.wakeable !== true);
      if (stuck.length > 0) {
        warnings++;
        notes.push(
          warnBlock(
            t,
            `${plural(stuck.length, "session")} cannot be woken right now.`,
            "Each is tried again at its next turn end. Messages to them wait until then.",
            stuck.map((s) => `${s.name}: ${s.wakeIssue}`).join("; "),
          ),
        );
      }
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (e) {
    const problem = daemonProblem(t, e);
    if (await isHeldStopped(ctx)) {
      // The person stopped it: not a problem, just how to start it again.
      daemonLine = [`  ${t.status("info")} daemon`, "stopped"];
      notes.push(
        `${t.status("info")} ${HELD_STOPPED.replace("conveno daemon start", cmd(t, "conveno daemon start"))}\n`,
      );
    } else if (problem.notRunning) {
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
    [
      `    ${q("CLI")}`,
      q("NAME"),
      q("VERSION"),
      q("TOOLS"),
      q("WAKE-UP"),
      q("MESSAGES"),
      q("NOTE"),
    ],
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
    if (!chosen.has(adapter.cli) && !(r.mcp === "ok" && (r.hooks === null || r.hooks === "ok"))) {
      // Not chosen and not set up: nothing is wrong, so no warning and no exit code.
      table.push([
        `  ${t.glyph("offline")} ${adapter.cli}`,
        adapter.displayName,
        versionShown(adapter.cli, detection.version),
        "",
        "",
        "",
        q("not set up (not chosen)"),
      ]);
      continue;
    }
    const { good, compat, tiers, note } = toolStatus(r, rules, ctx.platform);
    const isFlagged = flagged(compat);
    const glyph = good && !isFlagged ? t.status("ok") : t.status("warn");
    table.push([
      `  ${glyph} ${adapter.cli}`,
      adapter.displayName,
      versionShown(adapter.cli, detection.version),
      yesNo(r.mcp),
      yesNo(r.hooks),
      tiers.join(", "),
      q(note),
    ]);
    for (const line of r.adapterNotes ?? []) notes.push(`${q(`${adapter.displayName}:`)} ${line}`);
    for (const w of r.adapterWarnings ?? []) {
      warnings++;
      notes.push(warnBlock(t, w.what, w.fix, w.why));
    }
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
      if (!isFlagged) ok++;
    } else {
      warnings++;
      const named = [
        ["the tools", r.mcp],
        ["the wake-up hooks", r.hooks],
      ] as const;
      const list = (state: Part) =>
        named
          .filter(([, s]) => s === state)
          .map(([n]) => n)
          .join(" and ");
      const missing = list("missing");
      const outdated = list("outdated");
      const fix = `Run ${cmd(t, "conveno setup")}, then restart open ${adapter.displayName} sessions.`;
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
                `Conveno's setup for ${outdated} is from an older version. ${cmd(t, "conveno setup")} shows exactly which lines change.`,
              ),
      );
    }
    const versionNote = versionBlock(t, adapter, detection.version, compat, "conveno doctor");
    if (versionNote) {
      notes.push(versionNote);
      warnings++;
    }
  }
  ctx.out(`${columns(table).join("\n")}\n`);
  const acpLines = acpDoctorLines(
    ctx,
    rows.filter((r) => r.detection.installed).map((r) => r.adapter.cli),
    new Set(
      rows
        .filter((r) =>
          flagged(compatStatus(r.adapter.cli, r.detection.version, rules, ctx.platform)),
        )
        .map((r) => r.adapter.cli),
    ),
  );
  if (acpLines.length > 0) ctx.out(`${acpLines.join("\n")}\n`);
  ctx.out(`${t.paint("quiet", workerAccessLine(ctx))}\n`);
  if (!rows.some((r) => r.detection.installed)) {
    notes.push(
      warnBlock(
        t,
        "No supported AI coding CLI was found on PATH.",
        "Install Claude Code, Codex CLI or OpenCode, then run conveno setup.",
      ),
    );
    warnings++;
  }

  for (const n of notes) ctx.err(`\n${n.trimEnd()}\n`);
  ctx.out(`\n${ok} ok, ${plural(warnings, "warning")}, ${plural(problems, "problem")}\n`);
  return problems > 0 ? 1 : 0;
}
