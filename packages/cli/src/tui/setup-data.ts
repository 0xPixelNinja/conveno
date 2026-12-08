/**
 * What the Setup screen reads and does. Same facts as `conveno doctor`, in plain words, and the
 * same code path as `conveno init` / `conveno uninstall` for changing files.
 *
 * No Ink or React in here: the store imports it.
 */
import {
  type Adapter,
  compatStatus,
  dataPaths,
  readSettings,
  versionLabel,
  writeSettings,
} from "@conveno/core";
import { acpReadiness } from "../acp-doctor.js";
import { applyChanges, type PlannedChange, StaleError, StoppedError } from "../apply.js";
import { adapterEnv, type Ctx, connectOpts } from "../ctx.js";
import { daemonProblem } from "../daemonError.js";
import { unifiedDiff } from "../diff.js";
import { inspect, type Row, toolStatus } from "../doctor.js";
import { plainError, tilde } from "../fmt.js";
import { ACCESS_TEXT, readWorkerAccess } from "../helper-access.js";
import {
  applyOptions,
  approvalWrites,
  approvedBySetup,
  collectPlans,
  pendingOptions,
  refreshManifest,
  renewedApprovals,
} from "../init.js";
import { chosenTools, connectedTools } from "../tools.js";
import type {
  Checkup,
  CheckupLine,
  CliCheck,
  Extras,
  FixFile,
  FixOption,
  FixPlan,
  HealthItem,
} from "./contract.js";

/* ---------- reading ---------- */

const ready = (r: Row): boolean => r.mcp === "ok" && (r.hooks === null || r.hooks === "ok");

/** One CLI's row, from what `conveno doctor` found. Exported for tests. */
export function checkFromRow(r: Row, compat: Parameters<typeof compatStatus>[2]): CliCheck {
  const { adapter, detection } = r;
  const base = { cli: adapter.cli, label: adapter.displayName };
  const version = detection.version;
  const withVersion = version ? { version } : {};
  if (!detection.installed) {
    return { ...base, status: "not-installed" };
  }
  const c = compatStatus(adapter.cli, version, compat);
  if (r.planError) {
    return {
      ...base,
      ...withVersion,
      status: "blocked",
      note: "we can't read its settings file",
    };
  }
  // An old version is a warning, as in `conveno doctor`: the set-up decides the status.
  const old = c.kind === "older" ? { olderThan: c.minimum } : {};
  if (ready(r)) {
    return {
      ...base,
      ...withVersion,
      ...old,
      status: "ready",
    };
  }
  const parts = [r.mcp, r.hooks].filter((p) => p !== null);
  const allMissing = parts.every((p) => p === "missing");
  return {
    ...base,
    ...withVersion,
    ...old,
    status: allMissing ? "not-set-up" : "needs-update",
  };
}

/** The plain warning for a tool older than the version Conveno wants. */
function olderText(label: string, minimum: string): string {
  return `${label} is older than ${minimum}. Some features need that version, so update it when you can.`;
}

/** The checkup list. Exported for tests. */
export function healthFrom(input: {
  daemon: "running" | "stopped" | "unreachable";
  sync?: "online" | "offline";
  clis: CliCheck[];
}): HealthItem[] {
  const out: HealthItem[] = [];
  out.push(
    input.daemon === "running"
      ? { level: "ok", text: "Conveno is running" }
      : input.daemon === "stopped"
        ? { level: "warn", text: "Conveno is not running yet. It starts with your first session." }
        : { level: "error", text: "Conveno can't be reached" },
  );
  // Only the tools the user chose count. A connected tool whose program is gone still counts.
  const mine = input.clis.filter((c) => c.chosen !== false);
  const installed = mine.filter((c) => c.status !== "not-installed" || c.connected);
  const good = installed.filter((c) => c.status === "ready" || c.status === "not-installed").length;
  out.push(
    mine.length === 0
      ? { level: "warn", text: "No AI tools chosen yet" }
      : installed.length === 0
        ? { level: "warn", text: "No supported AI tool found on this computer" }
        : {
            level: good === installed.length ? "ok" : "info",
            text: `${good} of ${installed.length} CLIs ready`,
          },
  );
  let fixes = 0;
  for (const c of installed) {
    if (c.status === "needs-update") {
      fixes++;
      out.push({ level: "warn", text: `${c.label} needs an update`, fixId: `init:${c.cli}` });
    } else if (c.status === "not-set-up") {
      fixes++;
      out.push({ level: "warn", text: `${c.label} is not set up yet`, fixId: `init:${c.cli}` });
    } else if (c.status === "blocked") {
      out.push({ level: "error", text: `${c.label} is blocked: ${c.note ?? "see Setup"}` });
    }
  }
  if (input.sync === "online") out.push({ level: "ok", text: "Sync is online" });
  else if (input.sync === "offline") {
    out.push({ level: "warn", text: "Sync is offline, it keeps trying" });
  }
  for (const c of installed) {
    if (c.olderThan) out.push({ level: "warn", text: olderText(c.label, c.olderThan) });
  }
  if (fixes === 0) out.push({ level: "ok", text: "Up to date" });
  return out;
}

/** The same facts as `conveno doctor`, as friendly rows. Never throws. */
export async function loadSetup(ctx: Ctx): Promise<{ clis: CliCheck[]; health: HealthItem[] }> {
  const { clis, health } = await readSetup(ctx);
  return { clis, health };
}

async function readSetup(
  ctx: Ctx,
): Promise<{ clis: CliCheck[]; health: HealthItem[]; rows: Row[] }> {
  const rows = await Promise.all(ctx.adapters.map((a) => inspect(ctx, a)));
  const chosen = new Set(await chosenTools(ctx));
  const connected = new Set(await connectedTools(ctx));
  const clis = rows.map((r): CliCheck => {
    const check = checkFromRow(r, ctx.compat);
    return {
      ...check,
      chosen: chosen.has(r.adapter.cli),
      ...(connected.has(r.adapter.cli) ? { connected: true } : {}),
      ...(check.status === "not-installed" && connected.has(r.adapter.cli)
        ? { note: "connected, but the program is not on this computer" }
        : {}),
    };
  });

  // A ready tool that cannot run as a helper yet: the helper list greys it out with the reason.
  const readyIds = clis.filter((c) => c.status === "ready").map((c) => c.cli);
  for (const r of acpReadiness(ctx, readyIds)) {
    if (r.command) continue;
    const c = clis.find((x) => x.cli === r.cli);
    if (c) c.helperBlock = r.noNpx ? "no-npx" : r.install ? "adapter-missing" : "acp-missing";
  }

  let daemon: "running" | "stopped" | "unreachable" = "stopped";
  let sync: "online" | "offline" | undefined;
  try {
    const client = await ctx.connect(connectOpts(ctx, false));
    try {
      await client["session.list"]({});
      daemon = "running";
      const relay = await client["relay.status"]({}).catch(() => undefined);
      if (relay) {
        if (relay.state === "connected") sync = "online";
        else if (["connecting", "disconnected", "upgrade_required"].includes(relay.state)) {
          sync = "offline";
        }
      }
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (e) {
    daemon = daemonProblem(ctx.theme, e).notRunning ? "stopped" : "unreachable";
  }
  return { clis, rows, health: healthFrom({ daemon, ...(sync ? { sync } : {}), clis }) };
}

/* ---------- the setup check ---------- */

/** How messages reach a tool, in plain words. */
export function deliveryWords(tiers: readonly string[]): string {
  if (tiers.includes("idle wake")) return "It wakes up when a message comes in.";
  if (tiers.includes("end of turn")) return "Messages arrive when it finishes a turn.";
  if (tiers.includes("next turn")) return "Messages arrive at your next prompt.";
  return "It reads messages when it is asked to.";
}

/**
 * What `conveno doctor` reports, as plain lines grouped for the app: Conveno, each tool (with a
 * fix id on what the app can fix), then the helpers. Never throws.
 */
export async function loadCheckup(ctx: Ctx): Promise<Checkup> {
  const { clis, health, rows } = await readSetup(ctx);
  const groups: Checkup["groups"] = [];

  const general: CheckupLine[] = health
    .filter((h) => !h.fixId && h.text !== "Up to date" && !/ CLIs? ready$/.test(h.text))
    .map((h) => ({ level: h.level, text: h.text }));
  const ancestry = await ctx.ancestry(5_000).catch(() => ({ complete: true }));
  if (!ancestry.complete) {
    general.push({
      level: "warn",
      text: "Can't tell which tool is which. Messages still arrive when a tool asks.",
    });
  }
  groups.push({ title: "Conveno", lines: general });

  const quiet: CheckupLine[] = [];
  for (const row of rows) {
    const check = clis.find((c) => c.cli === row.adapter.cli);
    if (!check) continue;
    const name = check.label;
    if (check.chosen === false) {
      if (check.status !== "not-installed") {
        quiet.push({ level: "info", text: `${name} is not set up (you did not pick it)` });
      }
      continue;
    }
    const lines: CheckupLine[] = [];
    const fixId = `init:${check.cli}`;
    if (check.status === "not-installed") {
      lines.push({
        level: check.connected ? "ok" : "info",
        text: check.connected
          ? "Connected, but the program is not on this computer"
          : "Not on this computer",
      });
    } else if (check.status === "blocked") {
      lines.push({ level: "error", text: `Blocked: ${check.note ?? "see Your tools"}` });
    } else if (check.status === "not-set-up") {
      lines.push({ level: "warn", text: "Not set up yet", fixId });
    } else if (check.status === "needs-update") {
      lines.push({ level: "warn", text: "Needs a quick update", fixId });
    } else {
      const { tiers } = toolStatus(row, ctx.compat);
      lines.push({ level: "ok", text: "Set up and working" });
      lines.push({ level: "info", text: deliveryWords(tiers) });
      if (check.note) lines.push({ level: "info", text: check.note });
    }
    if (check.olderThan) lines.push({ level: "warn", text: olderText(name, check.olderThan) });
    for (const n of row.adapterNotes ?? []) lines.push({ level: "info", text: n });
    groups.push({
      title: name,
      ...(check.version ? { note: versionLabel(row.adapter.cli, check.version) } : {}),
      lines,
    });
  }
  if (quiet.length > 0) groups.push({ title: "Other tools", lines: quiet });

  // Helpers: which of the ready tools can run in the background, and what they may do.
  const ready = clis.filter((c) => c.status === "ready" && c.chosen !== false).map((c) => c.cli);
  const helpers: CheckupLine[] = [];
  for (const r of acpReadiness(ctx, ready)) {
    const name = clis.find((c) => c.cli === r.cli)?.label ?? r.cli;
    if (r.command) {
      helpers.push({
        level: "ok",
        text: r.onDemand
          ? `${name} can run helpers (the first start downloads a small add-on)`
          : `${name} can run helpers`,
      });
    } else if (r.noNpx) {
      helpers.push({
        level: "warn",
        text: `${name} needs Node.js before it can run helpers`,
      });
    } else {
      helpers.push({
        level: "info",
        text: `${name} needs a small add-on to run helpers. Turn on Helper downloads under Helper settings in the menu.`,
      });
    }
  }
  helpers.push({
    level: "info",
    text: `Helpers may: ${ACCESS_TEXT[readWorkerAccess(ctx).access].label.toLowerCase()}`,
  });
  groups.push({ title: "Helpers", lines: helpers });
  return { groups };
}

/* ---------- changing ---------- */

/**
 * `init:<cli>` sets a CLI up or fixes it. `init:<cli>:<id>,<id>` also says yes to those optional
 * setups (`Adapter.optional`), as `conveno init --accept` does. `uninstall:<cli>` removes Conveno.
 */
export type FixKind = "init" | "uninstall";

export function parseFixId(
  fixId: string,
): { kind: FixKind; cli?: string; accept: string[] } | undefined {
  const [kind, cli, accept] = fixId.split(":");
  const ids = accept ? accept.split(",").filter(Boolean) : [];
  if (kind === "init" && cli) return { kind, cli, accept: ids };
  if (kind === "uninstall" && cli) return { kind, cli, accept: [] };
  return undefined;
}

/** The fix id that says yes to these optional setups. */
export const fixIdWith = (cli: string, accept: readonly string[]): string =>
  accept.length > 0 ? `init:${cli}:${accept.join(",")}` : `init:${cli}`;

async function planFor(
  ctx: Ctx,
  fixId: string,
): Promise<{ items: PlannedChange[]; error?: string }> {
  const parsed = parseFixId(fixId);
  if (!parsed) return { items: [], error: "We don't know that fix." };
  const a = ctx.adapters.find((x) => x.cli === parsed.cli);
  if (!a) return { items: [], error: "We don't know that CLI." };
  const adapters: Adapter[] = [a];
  const env = adapterEnv(ctx);
  const found = [];
  for (const adapter of adapters) {
    const detection = await adapter
      .detect(env)
      .catch(() => ({ installed: false, configPaths: [] }));
    // Taking Conveno out never needs the program: its entries are plain files.
    if (detection.installed || parsed.kind === "uninstall") found.push({ adapter, detection });
  }
  if (found.length === 0) return { items: [], error: "It isn't installed." };
  const { items, failures } = await collectPlans(
    ctx,
    found,
    parsed.kind === "init" ? "plan" : "uninstallPlan",
    undefined,
    parsed.accept,
  );
  return { items, ...(failures[0] ? { error: failures[0].message } : {}) };
}

/** Cap on diff lines kept per file, so one big file cannot fill the overlay. */
const MAX_DIFF_LINES = 60;

/** What `applyFix` would change, without changing anything. */
export async function planFix(ctx: Ctx, fixId: string): Promise<FixPlan> {
  const { items, error } = await planFor(ctx, fixId);
  const parsed = parseFixId(fixId);
  const adapter = parsed && ctx.adapters.find((x) => x.cli === parsed.cli);
  const options: FixOption[] =
    parsed?.kind === "init" && adapter
      ? (await pendingOptions(ctx, [adapter])).map(({ cli, id, question }) => ({
          cli,
          id,
          question,
        }))
      : [];
  const files = items.map(({ change }): FixFile => {
    const lines = unifiedDiff(change.before, change.after);
    return {
      path: tilde(change.path, ctx.home),
      isNew: change.before === null,
      deleted: Boolean(change.deleteFile),
      summary: change.description,
      lines: lines.length > MAX_DIFF_LINES ? lines.slice(0, MAX_DIFF_LINES) : lines,
    };
  });
  return { files, ...(options.length > 0 ? { options } : {}), ...(error ? { error } : {}) };
}

/**
 * Make the change `planFix` showed: back up each file, then write. Same code path as
 * `conveno init` (and `conveno uninstall` without a backup on record). Throws a friendly error.
 */
export async function applyFix(
  ctx: Ctx,
  fixId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<{ approved?: boolean; problems: string[] }> {
  const { items, error } = await planFor(ctx, fixId);
  if (opts.signal?.aborted) throw new StoppedError();
  if (error) throw new Error(error);
  const parsed = parseFixId(fixId);
  const adapter = parsed && ctx.adapters.find((x) => x.cli === parsed.cli);
  const init = parsed?.kind === "init" && adapter ? adapter : undefined;
  // Approvals asked for, and ones already on that the new hooks need again.
  const ids = new Set(init ? (parsed?.accept ?? []) : []);
  if (init) for (const id of await renewedApprovals(ctx, [init], items)) ids.add(id);
  let backupDir: string | undefined;
  if (items.length > 0) {
    try {
      const writes = init ? await approvalWrites(ctx, [init], ids, items) : { backups: [] };
      backupDir = (
        await applyChanges(ctx, [...items, ...writes.backups], {
          ...(parsed?.kind === "uninstall" ? { markRestored: true } : {}),
          ...(opts.signal ? { signal: opts.signal } : {}),
          replan: async () => [...(await planFor(ctx, fixId)).items, ...writes.backups],
        })
      ).backupDir;
    } catch (e) {
      if (e instanceof StoppedError) throw e;
      if (e instanceof StaleError) {
        throw new Error("A settings file changed while we waited. Press f to try again.");
      }
      throw new Error(plainError(e));
    }
  }
  if (!init) return { problems: [] };
  // Options that are not file edits (approving Conveno inside the tool) run after the files.
  const { done, problems } = await applyOptions(ctx, [init], ids);
  if (backupDir && done.length > 0) {
    const env = adapterEnv(ctx);
    const paths = (init.optional ?? []).flatMap((o) =>
      done.some((d) => d.id === o.id) && o.applyWrites ? o.applyWrites(env).paths : [],
    );
    await refreshManifest(backupDir, paths);
  }
  const approved = await approvedBySetup(ctx, init);
  return { ...(approved === undefined ? {} : { approved }), problems };
}

/* ---------- extras ---------- */

export async function getExtras(ctx: Ctx): Promise<Extras> {
  const helpers =
    readSettings(dataPaths(ctx.platform, ctx.dataDir).settings).acpAdapterNpx === true;
  return { helpers };
}

/** Same answer as `conveno init --acp-adapters` / `--no-acp-adapters`. */
export function setHelpers(ctx: Ctx, on: boolean): void {
  writeSettings(dataPaths(ctx.platform, ctx.dataDir).settings, { acpAdapterNpx: on });
}
