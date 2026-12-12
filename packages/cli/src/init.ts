import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Adapter,
  type Baseline,
  compatStatus,
  type Detection,
  dataPaths,
  USAGE_NOTICE,
} from "@conveno/core";
import { CLI_KINDS, type CliKind } from "@conveno/protocol";
import { offerAcpAdapters } from "./acp-offer.js";
import { warmAcpAdapters } from "./acp-warm.js";
import {
  type Applied,
  ApplyError,
  applyChanges,
  type PlannedChange,
  presentChanges,
  StaleError,
  sha256,
} from "./apply.js";
import { COMMANDS, parseFlags } from "./args.js";
import { adapterEnv, type Ctx } from "./ctx.js";
import { replaceStaleDaemon } from "./daemon.js";
import { closest, cmd, columns, fail, plainError, plural, seconds, tilde } from "./fmt.js";
import { isWorkerAccess, saveWorkerAccess } from "./helper-access.js";
import { enableLoginStart } from "./login-start.js";
import { chosenTools, saveChoice } from "./tools.js";
import { noticeShownBySetup, reportError, reportSetupDone, type SetupResult } from "./usage.js";
import { flaggedNote, loadRules, versionBlock } from "./versions.js";

const CODEX_NOTE = "Codex asks you to approve Conveno once: run /hooks inside Codex.";

/** `--accept` ids of options that are now always on (Antigravity's relay rule). */
const RETIRED_OPTIONS = new Set(["antigravity-allow-relay"]);
export interface Found {
  adapter: Adapter;
  detection: Detection;
}

/** Detect every adapter. A detection that throws counts as not installed. */
export async function detectAll(ctx: Ctx, adapters: Adapter[] = ctx.adapters): Promise<Found[]> {
  const env = adapterEnv(ctx);
  return Promise.all(
    adapters.map(async (adapter) => {
      try {
        return { adapter, detection: await adapter.detect(env) };
      } catch {
        return { adapter, detection: { installed: false, configPaths: [] } as Detection };
      }
    }),
  );
}

/** The `--cli` example in error fixes: every CLI this version supports. */
export const cliListExample = (ctx: Ctx): string =>
  `--cli ${ctx.adapters.map((a) => a.cli).join(",")}`;

export function parseCliList(
  raw: string | undefined,
  ctx: Ctx,
): Adapter[] | { message: string; suggestion?: string } {
  if (raw === undefined) return ctx.adapters;
  // Commas, spaces or both: PowerShell hands an unquoted `claude,codex` over as "claude codex".
  const names = raw.split(/[\s,]+/).filter(Boolean);
  const out: Adapter[] = [];
  for (const n of names) {
    if (!(CLI_KINDS as readonly string[]).includes(n)) {
      const suggestion = closest(
        n,
        ctx.adapters.map((a) => a.cli),
      );
      return {
        message: `Unknown CLI "${n}". Known CLIs: ${ctx.adapters.map((a) => a.cli).join(", ")}.`,
        ...(suggestion ? { suggestion: `Did you mean ${suggestion}?` } : {}),
      };
    }
    const a = ctx.adapters.find((x) => x.cli === n);
    if (!a) {
      return {
        message: `"${n}" is not supported in this version. Supported: ${ctx.adapters.map((x) => x.cli).join(", ")}.`,
      };
    }
    out.push(a);
  }
  return out;
}

/**
 * The tools to set up: `--cli` when given (it becomes the saved choice), else the saved choice.
 * With neither there is nothing to go on, so the caller must ask for `--cli`.
 */
async function toolsToSet(
  ctx: Ctx,
  raw: string | undefined,
): Promise<{ adapters: Adapter[]; explicit: boolean } | { message: string; suggestion?: string }> {
  if (raw !== undefined) {
    const list = parseCliList(raw, ctx);
    return Array.isArray(list) ? { adapters: list, explicit: true } : list;
  }
  const saved = await chosenTools(ctx);
  return { adapters: ctx.adapters.filter((a) => saved.includes(a.cli)), explicit: false };
}

/**
 * `--cli` adds to the saved choice: the tools set up before stay chosen. Only
 * the wizard, where the person ticks the whole list, replaces it.
 */
async function saveExplicit(ctx: Ctx, installed: Found[]): Promise<void> {
  const before = await chosenTools(ctx);
  saveChoice(ctx, [...before, ...installed.map((f) => f.adapter.cli)]);
}

/** `notes`: what to say instead of the config path for a tool whose version is flagged, as doctor does. */
function printDetections(
  ctx: Ctx,
  found: Found[],
  notes: ReadonlyMap<string, string> = new Map(),
): void {
  const t = ctx.theme;
  ctx.out(`${t.bold("Looking for AI tools on this computer")}\n`);
  const rows = found.map(({ adapter, detection }) => {
    if (!detection.installed)
      return [`  ${t.glyph("offline")} ${adapter.cli}`, t.paint("quiet", "not found")];
    const note = notes.get(adapter.cli);
    return [
      `  ${note ? t.status("warn") : t.status("ok")} ${adapter.cli}`,
      adapter.displayName,
      detection.version ?? "",
      t.paint("quiet", note ?? tilde(detection.configPaths[0] ?? "", ctx.home)),
    ];
  });
  ctx.out(`${columns(rows).join("\n")}\n\n`);
}

/** Collect plans from installed adapters. Returns failures instead of throwing. */
export async function collectPlans(
  ctx: Ctx,
  found: Found[],
  which: "plan" | "uninstallPlan",
  baseline?: Baseline,
  accept: readonly string[] = [],
): Promise<{ items: PlannedChange[]; failures: { cli: CliKind; message: string }[] }> {
  const env = adapterEnv(ctx);
  const items: PlannedChange[] = [];
  const failures: { cli: CliKind; message: string }[] = [];
  for (const { adapter, detection } of found) {
    try {
      for (const change of await (which === "plan"
        ? adapter.plan(env, { accept })
        : adapter.uninstallPlan(env, baseline))) {
        // The launcher is shared: every adapter that runs it plans the same file once.
        if (items.some((i) => i.change.path === change.path && i.change.after === change.after))
          continue;
        items.push({ cli: adapter.cli, installed: detection.installed, change });
      }
    } catch (e) {
      failures.push({ cli: adapter.cli, message: plainError(e) });
    }
  }
  return { items, failures };
}

export function reportFailures(
  ctx: Ctx,
  failures: { cli: CliKind; message: string }[],
  retry: string,
): void {
  for (const f of failures) {
    fail(ctx, {
      what: `Could not plan changes for ${f.cli}`,
      detail: [f.message],
      fix: `Fix the problem above, or run ${cmd(ctx.theme, retry)} to leave ${f.cli} out.`,
      exit: 1,
      ref: "e_plan",
    });
  }
}

export const staleFailure = (ctx: Ctx, e: StaleError, rerun: string): number =>
  fail(ctx, {
    what: `${tilde(e.path, ctx.home)} changed while Conveno was waiting`,
    detail: [
      e.rolledBack
        ? "Conveno did not overwrite it. Nothing was left changed."
        : "Conveno did not overwrite it. Some other files may already be changed.",
    ],
    fix: `Run ${cmd(ctx.theme, rerun)} again to plan from the file as it is now.`,
    exit: 1,
    ref: "e_stale",
  });

/** Show the plan, confirm, back up, apply. Shared by init and the plan-based uninstall. */
export async function confirmAndApply(
  ctx: Ctx,
  items: PlannedChange[],
  opts: {
    yes: boolean;
    verb: string;
    rerun: string;
    markRestored?: boolean;
    /** Runs once the changes are confirmed, just before they are written. A non-zero return stops. */
    beforeApply?: () => Promise<number>;
    /** Lines for work done outside the plan, such as an approval a tool writes itself. */
    notes?: string[];
    /** Files to back up with the rest although the plan does not change them. */
    backups?: PlannedChange[];
    /** The plan made again from the files now (see `applyChanges`). */
    replan?: () => Promise<PlannedChange[]>;
  },
): Promise<{ applied: Applied } | { exit: number }> {
  const t = ctx.theme;
  const files = new Set(items.map((i) => i.change.path)).size;
  const notes = opts.notes ?? [];
  ctx.out(
    `${t.bold(`Conveno will change ${plural(files, "file")}.`)}${notes.length > 0 ? "" : " Nothing else is touched."}\n\n`,
  );
  presentChanges(ctx, items);
  for (const n of notes) ctx.out(`  ${n}\n\n`);
  const paths = dataPaths(ctx.platform, ctx.dataDir);
  ctx.out(
    `  ${t.paint("quiet", `Backups go to ${tilde(paths.backups, ctx.home)}/<timestamp>/`)}\n`,
  );
  ctx.out(`  ${t.paint("quiet", "Undo any time with:")} ${cmd(t, "conveno uninstall")}\n\n`);

  if (!opts.yes) {
    if (!ctx.interactive) {
      return {
        exit: fail(ctx, {
          what: "Needs a terminal to confirm",
          detail: ["No changes were made."],
          fix: `Run ${cmd(t, `${opts.rerun} --yes`)} to apply the changes shown above.`,
          exit: 2,
          ref: "e_no_tty",
        }),
      };
    }
    if (!(await ctx.confirm(`${opts.verb} these changes?`, true))) {
      ctx.out(`${t.status("info")} Nothing was changed.\n`);
      return { exit: 0 };
    }
  }

  if (opts.beforeApply) {
    const code = await opts.beforeApply();
    if (code !== 0) return { exit: code };
  }
  try {
    return {
      applied: await applyChanges(ctx, [...items, ...(opts.backups ?? [])], {
        ...(opts.markRestored ? { markRestored: true } : {}),
        ...(opts.replan ? { replan: opts.replan } : {}),
      }),
    };
  } catch (e) {
    if (e instanceof StaleError) return { exit: staleFailure(ctx, e, opts.rerun) };
    if (e instanceof ApplyError && !e.rolledBack) {
      return {
        exit: fail(ctx, {
          what: "Could not write the changes",
          detail: [
            plainError(e.cause ?? e),
            `These files could not be put back and may be changed: ${e.notRestored.map((p) => tilde(p, ctx.home)).join(", ")}.`,
          ],
          fix: `The originals are in ${tilde(e.backupDir, ctx.home)}. Copy them back, then fix the problem and run again.`,
          exit: 1,
          ref: "e_write",
        }),
      };
    }
    return {
      exit: fail(ctx, {
        what: "Could not write the changes",
        detail: [
          plainError(e instanceof ApplyError ? (e.cause ?? e) : e),
          "Files already written in this run were restored. Nothing was left changed.",
        ],
        fix: "Close the program that has the file open (a running Claude Code, an editor), then run again.",
        exit: 1,
        ref: "e_write",
      }),
    };
  }
}

/** An optional setup (see `Adapter.optional`) that is still off for an installed CLI. */
export interface PendingOption {
  cli: CliKind;
  id: string;
  question: string;
  /** Pre-selected to yes, and taken by `--yes`. */
  defaultYes: boolean;
}

/**
 * Every optional question for these CLIs that is not yet turned on. `enabled` throwing counts as
 * on: nothing to offer. So does an option the tool cannot take (`available` false).
 */
export async function pendingOptions(ctx: Ctx, adapters: Adapter[]): Promise<PendingOption[]> {
  const env = adapterEnv(ctx);
  const out: PendingOption[] = [];
  for (const a of adapters) {
    for (const o of a.optional ?? []) {
      if (o.available && !(await o.available(env).catch(() => false))) continue;
      if (await o.enabled(env).catch(() => true)) continue;
      out.push({ cli: a.cli, id: o.id, question: o.question, defaultYes: o.defaultYes === true });
    }
  }
  return out;
}

/**
 * Run the follow-up step of the options answered yes, for options that are not file edits (they
 * have `apply`). Each failure comes back as one friendly line and never stops the setup.
 */
export async function applyOptions(
  ctx: Ctx,
  adapters: readonly Adapter[],
  accepted: Iterable<string>,
): Promise<{ done: { cli: CliKind; id: string }[]; problems: string[] }> {
  const env = adapterEnv(ctx);
  const yes = new Set(accepted);
  const done: { cli: CliKind; id: string }[] = [];
  const problems: string[] = [];
  for (const a of adapters) {
    for (const o of a.optional ?? []) {
      if (!yes.has(o.id) || !o.apply) continue;
      try {
        const r = await o.apply(env);
        if (r.ok) done.push({ cli: a.cli, id: o.id });
        else problems.push(r.message);
      } catch {
        problems.push(`Couldn't finish setting up ${a.displayName}.`);
      }
    }
  }
  return { done, problems };
}

/**
 * Whether setup has taken care of a tool's first-run approvals: true when every approval option it
 * has is in place. Undefined when the tool has none, so its note is unchanged.
 */
export async function approvedBySetup(ctx: Ctx, adapter: Adapter): Promise<boolean | undefined> {
  const env = adapterEnv(ctx);
  const approvals = (adapter.optional ?? []).filter((o) => o.approval === true);
  if (approvals.length === 0) return undefined;
  for (const o of approvals) {
    if (!(await o.enabled(env).catch(() => false))) return false;
  }
  return true;
}

/**
 * Approval options that are already on for a tool this run changes. Codex calls a hook it has
 * trusted "modified" once its command changes (a moved `conveno`), so the approval is given again.
 */
export async function renewedApprovals(
  ctx: Ctx,
  adapters: readonly Adapter[],
  items: readonly PlannedChange[],
): Promise<string[]> {
  const env = adapterEnv(ctx);
  const ids: string[] = [];
  for (const a of adapters) {
    if (!items.some((i) => i.cli === a.cli)) continue;
    for (const o of a.optional ?? []) {
      if (o.approval !== true || !o.apply) continue;
      if (o.available && !(await o.available(env).catch(() => false))) continue;
      if (await o.enabled(env).catch(() => false)) ids.push(o.id);
    }
  }
  return ids;
}

/**
 * What the options answered yes write outside the plan: a line for each, and the files as
 * no-change entries so they are backed up with the rest (a file the plan already changes is not
 * listed twice, and a file that does not exist has nothing to back up).
 */
export async function approvalWrites(
  ctx: Ctx,
  adapters: readonly Adapter[],
  ids: ReadonlySet<string>,
  items: readonly PlannedChange[],
): Promise<{ notes: string[]; backups: PlannedChange[] }> {
  const env = adapterEnv(ctx);
  const notes: string[] = [];
  const backups: PlannedChange[] = [];
  for (const a of adapters) {
    for (const o of a.optional ?? []) {
      if (!ids.has(o.id) || !o.applyWrites) continue;
      const w = o.applyWrites(env);
      notes.push(w.note);
      for (const path of w.paths) {
        if ([...items, ...backups].some((i) => i.change.path === path)) continue;
        const text = await readFile(path, "utf8").catch(() => null);
        if (text === null) continue;
        backups.push({
          cli: a.cli,
          installed: true,
          change: {
            component: "hooks",
            kind: "update",
            path,
            before: text,
            after: text,
            description: `${a.displayName} approval of Conveno's hooks, written by ${a.displayName}.`,
          },
        });
      }
    }
  }
  return { notes, backups };
}

/**
 * After a tool wrote its own approval into a backed-up file, record the file as it is now, so
 * `conveno uninstall` still sees it as the one setup left and can restore the backup.
 */
export async function refreshManifest(backupDir: string, paths: readonly string[]): Promise<void> {
  const file = join(backupDir, "manifest.json");
  try {
    const manifest = JSON.parse(await readFile(file, "utf8")) as {
      entries: { path: string; afterSha256?: string }[];
    };
    let changed = false;
    for (const e of manifest.entries) {
      if (!paths.includes(e.path)) continue;
      const now = await readFile(e.path).catch(() => null);
      if (now === null) continue;
      e.afterSha256 = sha256(now);
      changed = true;
    }
    if (changed) await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // The backup stays; uninstall then edits the file in place instead of restoring it.
  }
}

/** The changes `with` has that `base` does not: a different file, or the same file with other text. */
function extraChanges(base: PlannedChange[], withOpt: PlannedChange[]): PlannedChange[] {
  const had = new Set(base.map((i) => `${i.change.path}\0${i.change.after}\0${i.change.kind}`));
  return withOpt.filter((i) => !had.has(`${i.change.path}\0${i.change.after}\0${i.change.kind}`));
}

/** What `initSetup` tells `runInit`: whether the ACP adapter offer should follow, and for which CLIs. */
interface InitOutcome {
  offer?: Adapter[];
  /** How the run ended, for the usage event. Unset for a dry run or a usage error: nothing is sent. */
  result?: SetupResult;
  /** The tools that were found and set up (or tried). */
  clis?: CliKind[];
}

export type SetupName = "init" | "setup";

/** `conveno setup` and its older name `conveno init`. Both end here. */
export async function runInit(ctx: Ctx, argv: string[], name: SetupName = "init"): Promise<number> {
  const started = ctx.now().getTime();
  const outcome: InitOutcome = {};
  const code = await runInitSteps(ctx, argv, name, outcome);
  finishSetup(ctx, outcome, started);
  return code;
}

/** The end of a setup run: the terms line, then the `setup_done` usage event. */
function finishSetup(ctx: Ctx, outcome: InitOutcome, startedMs: number): void {
  if (!ctx.usage || !outcome.result) return;
  ctx.out(`${ctx.theme.paint("quiet", USAGE_NOTICE)}\n`);
  noticeShownBySetup(ctx);
  reportSetupDone(ctx, outcome.result, outcome.clis ?? [], startedMs);
}

async function runInitSteps(
  ctx: Ctx,
  argv: string[],
  name: SetupName,
  outcome: InitOutcome,
): Promise<number> {
  const first = COMMANDS.find((c) => c.name === name);
  const early = first ? parseFlags(ctx, first, argv) : undefined;
  if (typeof early === "number") return early;
  if (early?.values["dry-run"] !== true) {
    // An upgrade can leave the old daemon running: stop it, the next connect starts this one.
    const restarted = await replaceStaleDaemon(ctx);
    if (restarted) ctx.out(`${ctx.theme.status("info")} ${restarted}\n`);
  }
  const code = await initSetup(ctx, argv, outcome, name);
  if (code !== 0) return code;
  if (early?.values["dry-run"] !== true) await enableLoginStart(ctx);
  const access = early?.values["helper-access"];
  if (isWorkerAccess(access) && early?.values["dry-run"] !== true) {
    saveWorkerAccess(ctx, { access });
    ctx.out(`${ctx.theme.status("ok")} Helpers get ${access} access.\n`);
  }
  if (!outcome.offer) return code;
  const spec = COMMANDS.find((c) => c.name === name);
  const parsed = spec ? parseFlags(ctx, spec, argv) : undefined;
  const values = typeof parsed === "object" ? parsed.values : {};
  await offerAcpAdapters(ctx, {
    installed: outcome.offer,
    flag:
      values["acp-adapters"] === true
        ? true
        : values["no-acp-adapters"] === true
          ? false
          : undefined,
    yes: values.yes === true,
  });
  // With on-demand adapters allowed, fetch them now so the first `conveno spawn` starts at once.
  const t = ctx.theme;
  const warmed = await warmAcpAdapters(
    ctx,
    outcome.offer.map((a) => a.cli),
    {
      onStart: () =>
        ctx.out(
          `${t.status("info")} Getting helpers ready (the first download can take a minute).\n`,
        ),
    },
  ).catch(() => undefined);
  if (warmed?.status === "ready") {
    ctx.out(`${t.status("ok")} Helpers are ready.\n`);
  } else if (warmed?.status === "failed") {
    ctx.out(
      `${t.status("info")} Couldn't get helpers ready now. They download the first time one starts.\n`,
    );
  }
  return 0;
}

async function initSetup(
  ctx: Ctx,
  argv: string[],
  outcome: InitOutcome,
  name: SetupName,
): Promise<number> {
  const t = ctx.theme;
  const started = ctx.now();
  const spec = COMMANDS.find((c) => c.name === name);
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const values = parsed.values;
  if (values["acp-adapters"] === true && values["no-acp-adapters"] === true) {
    return fail(ctx, {
      what: "Use --acp-adapters or --no-acp-adapters, not both",
      fix: `Run ${cmd(t, `conveno ${name} --help`)} to see the options.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  const picked = await toolsToSet(ctx, typeof values.cli === "string" ? values.cli : undefined);
  if (!("adapters" in picked)) {
    return fail(ctx, {
      what: picked.message,
      fix: `Pass ${cmd(t, cliListExample(ctx))} or leave it out.`,
      ...(picked.suggestion ? { didYouMean: picked.suggestion } : {}),
      exit: 2,
      ref: "e_usage",
    });
  }
  const chosen = picked.adapters;
  if (chosen.length === 0) {
    return fail(ctx, {
      what: "No AI tools are chosen yet",
      detail: [`Choices: ${ctx.adapters.map((a) => a.cli).join(", ")}.`],
      fix: `Pass ${cmd(t, cliListExample(ctx))}, or run ${cmd(t, "conveno setup")} in a terminal to pick.`,
      exit: 2,
      ref: "e_usage",
    });
  }

  const found = await detectAll(ctx, chosen);
  const installed = found.filter((f) => f.detection.installed);
  outcome.clis = installed.map((f) => f.adapter.cli);
  // A tool that is too old or has a known problem is still set up, so it works once it is updated.
  // It gets no check mark and is not offered as a helper until then.
  const notes = new Map<string, string>();
  const warnings: string[] = [];
  if (installed.length > 0) {
    const rules = await loadRules(ctx);
    for (const { adapter, detection } of installed) {
      const status = compatStatus(adapter.cli, detection.version, rules, ctx.platform);
      const note = flaggedNote(status);
      if (note) notes.set(adapter.cli, note);
      const warning = versionBlock(t, adapter, detection.version, status, `conveno ${name}`);
      if (warning) warnings.push(warning);
    }
  }
  printDetections(ctx, found, notes);
  for (const w of warnings) ctx.err(`${w.trimEnd()}\n\n`);
  const helpers = installed.filter((f) => !notes.has(f.adapter.cli)).map((f) => f.adapter);
  if (installed.length === 0) {
    if (values["dry-run"] !== true) {
      outcome.result = "failed";
      reportError(ctx, "cli_not_found", "setup");
    }
    return fail(ctx, {
      what: "No supported AI tool was found",
      detail: [`Looked for ${chosen.map((a) => a.displayName).join(", ")} on PATH.`],
      fix: `Install one of them, then run conveno ${name} again.`,
      exit: 1,
      ref: "e_no_cli",
    });
  }

  const accepted = new Set<string>();
  const acceptRaw = typeof values.accept === "string" ? values.accept : undefined;
  if (acceptRaw !== undefined) {
    const known = new Set(ctx.adapters.flatMap((a) => (a.optional ?? []).map((o) => o.id)));
    for (const id of acceptRaw.split(/[\s,]+/).filter(Boolean)) {
      // An option that is now always on: saying yes to it is still fine.
      if (RETIRED_OPTIONS.has(id)) continue;
      if (!known.has(id)) {
        return fail(ctx, {
          what: `Unknown option "${id}" for --accept`,
          detail: [known.size > 0 ? `Known: ${[...known].join(", ")}.` : "There are none."],
          fix: `Run ${cmd(t, `conveno ${name} --help`)} to see the options.`,
          exit: 2,
          ref: "e_usage",
        });
      }
      accepted.add(id);
    }
  }
  // Questions for parts that are off. Not asked with --yes, --dry-run or without a terminal: those
  // answer yes to the ones that default to yes, unless --accept names the ones wanted.
  const pending = await pendingOptions(
    ctx,
    installed.map((f) => f.adapter),
  );
  const dryRun = Boolean(values["dry-run"]);
  for (const o of pending) {
    if (accepted.has(o.id)) continue;
    if (dryRun || values.yes === true || !ctx.interactive) {
      if (acceptRaw === undefined && o.defaultYes) accepted.add(o.id);
      continue;
    }
    if (await ctx.confirm(o.question, o.defaultYes)) accepted.add(o.id);
  }

  const { items, failures } = await collectPlans(ctx, installed, "plan", undefined, [...accepted]);
  if (failures.length > 0) {
    reportFailures(ctx, failures, `conveno ${name} --cli <others>`);
    if (!dryRun) {
      outcome.result = "failed";
      reportError(ctx, "hook_install_failed", "setup", failures[0]?.cli);
    }
    return 1;
  }
  const adapters = installed.map((f) => f.adapter);
  // Approvals that are already on get given again after the hooks change (a moved `conveno`).
  const applying = new Set([
    ...accepted,
    ...(dryRun ? [] : await renewedApprovals(ctx, adapters, items)),
  ]);
  // Dry run: what each "no" answer would change if it were "yes".
  const extras: { option: PendingOption; items: PlannedChange[] }[] = [];
  if (dryRun) {
    for (const o of pending) {
      if (accepted.has(o.id)) continue;
      const withIt = await collectPlans(ctx, installed, "plan", undefined, [...accepted, o.id]);
      const more = extraChanges(items, withIt.items);
      if (more.length > 0) extras.push({ option: o, items: more });
    }
  }
  if (items.length === 0 && extras.length === 0) {
    ctx.out(
      `${t.status("ok")} Conveno is already set up for ${installed.map((f) => f.adapter.cli).join(", ")}. Nothing to change.\n`,
    );
    if (!dryRun) {
      await approveTools(ctx, installed, accepted, new Set<CliKind>());
      if (picked.explicit) await saveExplicit(ctx, installed);
      outcome.result = installed.length < chosen.length ? "partial" : "ok";
    }
    outcome.offer = helpers;
    return 0;
  }

  if (dryRun) {
    const files = new Set(items.map((i) => i.change.path)).size;
    const { notes } = await approvalWrites(
      ctx,
      installed.map((f) => f.adapter),
      applying,
      items,
    );
    ctx.out(
      `${t.bold(`Conveno would change ${plural(files, "file")}.`)}${notes.length > 0 ? "" : " Nothing else is touched."}\n\n`,
    );
    presentChanges(ctx, items);
    for (const n of notes) ctx.out(`  ${n}\n\n`);
    for (const x of extras) {
      ctx.out(
        `${t.bold(x.option.question)}\n  ${t.paint("quiet", `Not turned on. With --accept ${x.option.id} Conveno would also change:`)}\n\n`,
      );
      presentChanges(ctx, x.items);
    }
    ctx.out(
      `${t.status("info")} Dry run: nothing was written. Run ${cmd(t, `conveno ${name}`)} to apply.\n`,
    );
    return 0;
  }

  const writes = await approvalWrites(ctx, adapters, applying, items);
  const result = await confirmAndApply(ctx, items, {
    yes: values.yes === true,
    verb: "Apply",
    rerun: `conveno ${name}`,
    notes: writes.notes,
    backups: writes.backups,
    replan: async () => [
      ...(await collectPlans(ctx, installed, "plan", undefined, [...accepted])).items,
      ...writes.backups,
    ],
  });
  if ("exit" in result) {
    // Exit 0 here is the person answering no to the question.
    outcome.result = result.exit === 0 ? "cancelled" : "failed";
    if (result.exit === 1) reportError(ctx, "hook_install_failed", "setup");
    return result.exit;
  }

  const byCli = new Map<CliKind, string[]>();
  for (const h of result.applied.how) {
    byCli.set(h.cli, [...(byCli.get(h.cli) ?? []), h.via]);
  }
  const rows = [...byCli].map(([cli, vias]) => [
    `  ${t.status("ok")} ${cli}`,
    vias.every((v) => v === "command") ? "set up with its own command" : "configured",
  ]);
  ctx.out(`${columns(rows).join("\n")}\n\n`);
  ctx.out(`${t.status("ok")} ${t.bold("Done.")} ${seconds(started, ctx.now())}\n`);
  ctx.out(`  Backups are in ${tilde(result.applied.backupDir, ctx.home)}.\n`);
  ctx.out("  Restart open sessions so they pick up Conveno.\n");
  const approved = await approveTools(
    ctx,
    installed,
    applying,
    new Set(byCli.keys()),
    result.applied.backupDir,
  );
  if (byCli.has("codex") && !approved.has("codex")) {
    ctx.out(`${t.status("info")} ${CODEX_NOTE}\n`);
  }
  if (picked.explicit) await saveExplicit(ctx, installed);
  outcome.result = installed.length < chosen.length ? "partial" : "ok";
  ctx.out(`  Next: type ${cmd(t, "conveno")} to open the app and see your sessions.\n`);
  outcome.offer = helpers;
  return 0;
}

/**
 * Runs the follow-up of the options answered yes and says what it did. Returns the tools whose
 * first-run approvals are now in place among `touched`, so their note is left out.
 */
async function approveTools(
  ctx: Ctx,
  installed: Found[],
  accepted: ReadonlySet<string>,
  touched: ReadonlySet<CliKind>,
  backupDir?: string,
): Promise<Set<CliKind>> {
  const t = ctx.theme;
  const adapters = installed.map((f) => f.adapter);
  const { done, problems } = await applyOptions(ctx, adapters, accepted);
  if (backupDir && done.length > 0) {
    const env = adapterEnv(ctx);
    const ids = new Set(done.map((d) => d.id));
    const paths = adapters.flatMap((a) =>
      (a.optional ?? []).flatMap((o) =>
        ids.has(o.id) && o.applyWrites ? o.applyWrites(env).paths : [],
      ),
    );
    await refreshManifest(backupDir, paths);
  }
  for (const d of done) {
    const name = adapters.find((a) => a.cli === d.cli)?.displayName ?? d.cli;
    ctx.out(`${t.status("ok")} Approved Conveno in ${name}.\n`);
  }
  for (const p of problems) ctx.out(`${t.status("info")} ${p}\n`);
  const approved = new Set<CliKind>();
  for (const a of adapters) {
    if (!touched.has(a.cli)) continue;
    if ((await approvedBySetup(ctx, a)) === true) approved.add(a.cli);
  }
  return approved;
}

/**
 * `conveno setup`. In a terminal with no --yes it opens the onboarding in the app. Anywhere else
 * it does what `conveno init` does, as well.
 */
export async function runSetup(ctx: Ctx, argv: string[]): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "setup");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const v = parsed.values;
  const access = v["helper-access"];
  if (access !== undefined && !isWorkerAccess(access)) {
    return fail(ctx, {
      what: `Unknown helper access "${String(access)}"`,
      detail: ["Choose read, edit or full."],
      fix: `Pass ${cmd(ctx.theme, "--helper-access edit")} or leave it out.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  if (ctx.interactive && v.yes !== true && v["dry-run"] !== true) {
    // The walk-through starts from what is saved, so the flag is saved first.
    if (isWorkerAccess(access)) saveWorkerAccess(ctx, { access });
    // Loaded here and nowhere else: Ink and React stay out of the command modules.
    return (await import("./tui/run.js")).runTui(ctx, { start: "setup" });
  }
  return runInit(ctx, argv, "setup");
}
