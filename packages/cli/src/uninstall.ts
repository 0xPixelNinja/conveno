import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type Baseline, dataPaths, type UsageEvent, writeSettings } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import {
  applyChanges,
  type EntryAction,
  listManifests,
  type Manifest,
  type ManifestEntry,
  markRestored,
  type PlannedChange,
  previewRestore,
  restoreEntry,
  StaleError,
} from "./apply.js";
import { COMMANDS, parseFlags } from "./args.js";
import type { Ctx } from "./ctx.js";
import { failUpdating, stopDaemonIfRunning } from "./daemon.js";
import { cmd, columns, fail, plainError, plural, seconds, tilde } from "./fmt.js";
import { collectPlans, confirmAndApply, detectAll, reportFailures, staleFailure } from "./init.js";
import { disableLoginStart } from "./login-start.js";
import { settingsFile, updateRunning } from "./tools.js";

const NOTE: Record<EntryAction, string> = {
  restore: "restored byte for byte",
  remove: "removed, it did not exist before",
  edit: "edited since setup, so only Conveno's entries are removed",
  gone: "already gone, left as it is",
};

/** The "asked once" markers the Grok and Antigravity Stop hooks keep in the data folder, and Grok's listener markers. */
async function removeAskedMarkers(ctx: Ctx): Promise<void> {
  for (const folder of ["grok-watch-asked", "agy-relay-asked", "grok-wake"]) {
    await rm(join(ctx.dataDir, folder), { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Uninstall keeps the history and the backups: say where they are and how to remove them. */
function dataFolderLine(ctx: Ctx): string {
  return `  Your history and backups stay in ${tilde(ctx.dataDir, ctx.home)}. Delete that folder to remove them.\n`;
}

/** Uninstall removes every tool, so the saved choice goes too: doctor then sees a fresh install. */
function clearChoice(ctx: Ctx): void {
  const path = settingsFile(ctx);
  if (!path) return;
  try {
    writeSettings(path, { tools: null });
  } catch {
    // The settings could not be written: the choice stays, and the next setup replaces it.
  }
}

/**
 * Stop the daemon and keep it stopped: an OpenCode server (or any CLI window) that is still open
 * would start it again within seconds, so a marker tells automatic clients not to.
 */
async function stopDaemonOnUninstall(ctx: Ctx, track: Track): Promise<number> {
  if (updateRunning(ctx)) return failUpdating(ctx);
  // Once the person has said yes and before anything goes: read the id now, send at the end.
  track.send = ctx.usage?.begin();
  try {
    await mkdir(ctx.dataDir, { recursive: true, mode: 0o700 });
    const paths = dataPaths(ctx.platform, ctx.dataDir);
    await writeFile(paths.uninstalled, "", { mode: 0o600 });
    // The uninstall hold takes the place of a stop from the app.
    await rm(paths.stopped, { force: true });
  } catch {
    // The daemon is still stopped; an open window may start it again.
  }
  await disableLoginStart(ctx);
  return stopDaemonIfRunning(ctx, () => ctx.out("Stopping Conveno's background service...\n"));
}

/** The usage sender, made when the person confirmed and before anything is removed. */
type Track = { send?: (e: UsageEvent) => Promise<void> };

type Found = { dir: string; manifest: Manifest };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `8 Dec 12:31`, in local time. */
function plainDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

/**
 * "the setup from 8 Dec 12:31". One setup writes a backup per tool, a few seconds apart, so the
 * minute is what matters; setups made at different times say from the first to the last.
 */
function setupWhen(manifests: Found[]): string {
  const dates = [...new Set(manifests.map((m) => plainDate(m.manifest.createdAt)))].reverse();
  if (dates.length === 0) return "the setup";
  const first = dates[0] ?? "";
  const last = dates[dates.length - 1] ?? "";
  return dates.length === 1 ? `the setup from ${first}` : `the setups from ${first} to ${last}`;
}

/**
 * The files as init found them, from the backups: their text, or null when they did not exist. A
 * backup that cannot be read leaves its file out, and the adapter then treats what it finds as
 * Conveno's own.
 */
async function baselineOf(dir: string, entries: ManifestEntry[]): Promise<Baseline> {
  const out = new Map<string, string | null>();
  for (const e of entries) {
    if (e.backup === null) out.set(e.path, null);
    else {
      try {
        out.set(e.path, await readFile(join(dir, e.backup), "utf8"));
      } catch {
        // an unreadable backup: no baseline for this file
      }
    }
  }
  return out;
}

/**
 * The folder a tool's config lived in at setup, read from the recorded paths, as the environment
 * variable that points the adapter there. The variable may have changed since: uninstall must
 * still find the file setup edited.
 */
function recordedHome(cli: CliKind, entries: ManifestEntry[]): [string, string] | undefined {
  const rule = {
    grok: { name: "GROK_HOME", up: { "config.toml": 0, "conveno.json": 1, "conveno.md": 1 } },
    codex: { name: "CODEX_HOME", up: { "config.toml": 0, "hooks.json": 0 } },
  } as const;
  const r = (rule as Partial<Record<CliKind, { name: string; up: Record<string, number> }>>)[cli];
  if (!r) return undefined;
  for (const e of entries) {
    if (e.cli !== cli) continue;
    const up = r.up[basename(e.path)];
    if (up === undefined) continue;
    if (up === 1 && !/[\\/](hooks|rules)$/.test(dirname(e.path))) continue;
    return [r.name, up === 0 ? dirname(e.path) : dirname(dirname(e.path))];
  }
  return undefined;
}

/** Remove Conveno's own entries from files that changed since init, through each adapter. */
async function removeOwnEntries(
  ctx: Ctx,
  dir: string,
  entries: ManifestEntry[],
): Promise<{ edited: string[]; failures: { cli: CliKind; message: string }[] }> {
  if (entries.length === 0) return { edited: [], failures: [] };
  const clis = new Set(entries.map((e) => e.cli));
  const found = (await detectAll(ctx)).filter((f) => clis.has(f.adapter.cli));
  const baseline = await baselineOf(dir, entries);
  const items: PlannedChange[] = [];
  const failures: { cli: CliKind; message: string }[] = [];
  for (const f of found) {
    const home = recordedHome(f.adapter.cli, entries);
    const at = home ? { ...ctx, env: { ...ctx.env, [home[0]]: home[1] } } : ctx;
    const r = await collectPlans(at, [f], "uninstallPlan", baseline);
    for (const i of r.items) {
      // The launcher is shared: two adapters plan the same file once.
      if (!items.some((x) => x.change.path === i.change.path && x.change.after === i.change.after))
        items.push(i);
    }
    failures.push(...r.failures);
  }
  const wanted = new Set(entries.map((e) => e.path));
  const mine: PlannedChange[] = items.filter((i) => wanted.has(i.change.path));
  if (mine.length > 0) await applyChanges(ctx, mine, { markRestored: true });
  return { edited: mine.map((i) => i.change.path), failures };
}

/**
 * Take out the entries a tool wrote for Conveno in files no setup touched (`strayEntry`), such as
 * the `plugins.conveno` Antigravity adds to its config.json when it first loads our plugin. Best
 * effort: a file that cannot be read stays as it is.
 */
async function removeStrayEntries(ctx: Ctx, manifests: Found[]): Promise<string[]> {
  const entries = manifests.flatMap((m) => m.manifest.entries);
  const clis = new Set(entries.map((e) => e.cli));
  const recorded = new Set(entries.map((e) => e.path));
  const found = (await detectAll(ctx)).filter((f) => clis.has(f.adapter.cli));
  const items: PlannedChange[] = [];
  for (const f of found) {
    const r = await collectPlans(ctx, [f], "uninstallPlan").catch(() => ({ items: [] }));
    for (const i of r.items) if (i.change.strayEntry && !recorded.has(i.change.path)) items.push(i);
  }
  if (items.length === 0) return [];
  try {
    await applyChanges(ctx, items, { markRestored: true });
  } catch {
    return [];
  }
  return items.map((i) => i.change.path);
}

async function restoreAll(
  ctx: Ctx,
  manifests: Found[],
): Promise<{ restored: string[]; edited: string[]; untouched: string[]; stray: string[] }> {
  const restored: string[] = [];
  const edited: string[] = [];
  const untouched: string[] = [];
  for (const found of manifests) {
    const needEdit: ManifestEntry[] = [];
    for (const entry of found.manifest.entries) {
      const action = await restoreEntry(found.dir, entry);
      if (action === "edit") needEdit.push(entry);
      else if (action === "gone") untouched.push(entry.path);
      else restored.push(entry.path);
    }
    const r = await removeOwnEntries(ctx, found.dir, needEdit);
    if (r.failures.length > 0) {
      reportFailures(ctx, r.failures, "conveno uninstall");
      throw new Error("A config file could not be read, so it was left as it is.");
    }
    edited.push(...r.edited);
    for (const e of needEdit) if (!r.edited.includes(e.path)) untouched.push(e.path);
    await markRestored(ctx, found);
  }
  const stray = await removeStrayEntries(ctx, manifests);
  return { restored, edited, untouched, stray };
}

export async function runUninstall(ctx: Ctx, argv: string[]): Promise<number> {
  const track: Track = {};
  let code = 1;
  try {
    code = await uninstallSteps(ctx, argv, track);
    return code;
  } finally {
    // The process exits soon after, so this one send is awaited (it gives up after 2 s).
    await track.send?.({ event: "uninstall", result: code === 0 ? "ok" : "failed" });
  }
}

async function uninstallSteps(ctx: Ctx, argv: string[], track: Track): Promise<number> {
  const t = ctx.theme;
  const started = ctx.now();
  const spec = COMMANDS.find((c) => c.name === "uninstall");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const yes = parsed.values.yes === true;

  const manifests = await listManifests(ctx).catch(() => [] as Found[]);
  if (manifests.length > 0) {
    const rows = await previewRestore(manifests);
    ctx.out(`${t.bold(`Conveno will undo ${setupWhen(manifests)}.`)}\n\n`);
    ctx.out(
      `${columns(rows.map((r) => [`  ${tilde(r.entry.path, ctx.home)}`, t.paint("quiet", NOTE[r.action])])).join("\n")}\n\n`,
    );
    if (!yes) {
      if (!ctx.interactive) {
        return fail(ctx, {
          what: "Needs a terminal to confirm",
          detail: ["No files were changed."],
          fix: `Run ${cmd(t, "conveno uninstall --yes")} to undo the changes listed above.`,
          exit: 2,
          ref: "e_no_tty",
        });
      }
      if (!(await ctx.confirm("Undo these changes?", false))) {
        ctx.out(`${t.status("info")} Nothing was changed.\n`);
        return 0;
      }
    }
    const stopped = await stopDaemonOnUninstall(ctx, track);
    if (stopped !== 0) return stopped;
    let result: Awaited<ReturnType<typeof restoreAll>>;
    try {
      result = await restoreAll(ctx, manifests);
    } catch (e) {
      if (e instanceof StaleError) return staleFailure(ctx, e, "conveno uninstall");
      return fail(ctx, {
        what: "Could not restore a file",
        detail: [
          plainError(e),
          `The backups are still in ${tilde(manifests[0]?.dir ?? ctx.dataDir, ctx.home)} and the other backup folders next to it.`,
        ],
        fix: "Fix the problem above, then run conveno uninstall again.",
        exit: 1,
        ref: "e_restore",
      });
    }
    await removeAskedMarkers(ctx);
    clearChoice(ctx);
    ctx.out(`${t.status("ok")} ${t.bold("Done.")} ${seconds(started, ctx.now())}\n`);
    ctx.out(
      `  Restored ${plural(result.restored.length, "file")} to how they were before setup.\n`,
    );
    if (result.edited.length > 0) {
      ctx.out(
        `  Edited, not restored, because they changed since setup: ${result.edited.map((p) => tilde(p, ctx.home)).join(", ")}. Only Conveno's entries were removed.\n`,
      );
    }
    if (result.stray.length > 0) {
      ctx.out(
        `  Also removed what the tools added for Conveno themselves: ${result.stray.map((p) => tilde(p, ctx.home)).join(", ")}.\n`,
      );
    }
    ctx.out("  Restart open sessions to drop Conveno.\n");
    ctx.out(dataFolderLine(ctx));
    return 0;
  }

  // No backup on record: ask each adapter what it would remove.
  const found = await detectAll(ctx);
  const { items, failures } = await collectPlans(ctx, found, "uninstallPlan");
  if (failures.length > 0) {
    reportFailures(ctx, failures, "conveno uninstall");
    return 1;
  }
  if (items.length === 0) {
    // The service can still be running (from an earlier install or a session): stop it anyway.
    const stopped = await stopDaemonIfRunning(ctx);
    if (stopped !== 0) return stopped;
    clearChoice(ctx);
    ctx.out(
      `${t.status("ok")} Nothing to remove. No Conveno entries were found in any supported CLI.\n`,
    );
    return 0;
  }
  ctx.out(
    `${t.status("info")} No install backup found, so Conveno will remove only its own entries.\n\n`,
  );
  const result = await confirmAndApply(ctx, items, {
    yes,
    verb: "Remove",
    rerun: "conveno uninstall",
    markRestored: true,
    beforeApply: () => stopDaemonOnUninstall(ctx, track),
  });
  if ("exit" in result) return result.exit;
  await removeAskedMarkers(ctx);
  clearChoice(ctx);
  ctx.out(`${t.status("ok")} ${t.bold("Done.")} ${seconds(started, ctx.now())}\n`);
  ctx.out("  Removed the Conveno entries. Restart open sessions to drop Conveno.\n");
  ctx.out(dataFolderLine(ctx));
  return 0;
}
