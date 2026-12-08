// What `conveno setup` and `conveno doctor` say about a tool whose version Conveno does not
// support: one place for the rules and one for the words.
import {
  type Adapter,
  type CliCompat,
  type CompatStatus,
  cliDescriptor,
  dataPaths,
  fetchCompat,
  versionLabel,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import type { Ctx } from "./ctx.js";
import { cmd, warnBlock } from "./fmt.js";
import { settingsFile } from "./tools.js";
import { updateCheckOff } from "./update.js";

/** The version rules: the one the test gave, else the public copy (3 s at most), else the cached or bundled one. */
export async function loadRules(ctx: Ctx): Promise<Partial<Record<CliKind, CliCompat>>> {
  if (ctx.compat) return ctx.compat;
  return (
    await fetchCompat({
      cacheFile: settingsFile(ctx) ? dataPaths(ctx.platform, ctx.dataDir).compatCache : undefined,
      now: ctx.now().getTime(),
      disabled: updateCheckOff({ env: ctx.env, settingsFile: settingsFile(ctx) }),
      ...(ctx.compatFetch ? { fetch: ctx.compatFetch } : {}),
    })
  ).tools;
}

/** The command that updates a tool installed through npm, or undefined for one with its own installer. */
export function updateCommand(cli: string): string | undefined {
  const route = cliDescriptor(cli)?.install.route;
  return route?.kind === "npm" ? `npm install -g ${route.package}` : undefined;
}

/** What a tool's row says instead of its config path when its version is flagged, as doctor's note does. */
export function flaggedNote(status: CompatStatus): string | undefined {
  if (status.kind === "older") return `too old, needs ${status.minimum} or newer`;
  if (status.kind === "broken") return "known problem, update it";
  return undefined;
}

/**
 * A warning for a tool that is too old or has a known problem. Nothing else is flagged: a version
 * newer than any Conveno knows gets no warning. `again` is the command to run after updating.
 */
export function versionBlock(
  t: Ctx["theme"],
  adapter: Adapter,
  version: string | undefined,
  status: CompatStatus,
  again: string,
): string | undefined {
  const name =
    `${adapter.displayName} ${version === undefined ? "" : versionLabel(adapter.cli, version)}`.trim();
  const update = updateCommand(adapter.cli);
  const how = update ? ` with ${cmd(t, update)}` : "";
  if (status.kind === "older") {
    return warnBlock(
      t,
      `${name} is too old for Conveno.`,
      `Update it to ${status.minimum} or newer${how}, then run ${cmd(t, again)} again.`,
    );
  }
  if (status.kind === "broken") {
    const why = status.why.replace(/[.\s]+$/, "");
    return warnBlock(
      t,
      `${name} has a known problem with Conveno: ${why}.`,
      `Update it${how}, then run ${cmd(t, again)} again.`,
    );
  }
  return undefined;
}

/** True when a version is too old or known broken. */
export const flagged = (s: CompatStatus): boolean => s.kind === "older" || s.kind === "broken";
