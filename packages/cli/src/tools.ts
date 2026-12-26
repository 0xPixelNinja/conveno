// The AI tools the user chose. Saved in the settings by the setup, and nowhere else.
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { dataPaths, isUpdating, readSettings, writeSettings } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { adapterEnv, type Ctx } from "./ctx.js";

/**
 * The settings file, or undefined when its path is not a real path on this machine. A test that
 * fakes another platform builds paths with that platform's separators; writing there would land
 * in the working directory, so nothing is read or written.
 */
export function settingsFile(ctx: Ctx): string | undefined {
  const path = dataPaths(ctx.platform, ctx.dataDir).settings;
  return isAbsolute(path) ? path : undefined;
}

/** Uninstall left its marker: Conveno is not set up, and nothing starts it by itself. */
export function isUninstalled(ctx: Ctx): boolean {
  const path = dataPaths(ctx.platform, ctx.dataDir).uninstalled;
  return isAbsolute(path) && existsSync(path);
}

/** Is an update replacing Conveno's files right now? */
export function updateRunning(ctx: Ctx): boolean {
  const path = dataPaths(ctx.platform, ctx.dataDir).updating;
  return isAbsolute(path) && isUpdating(path);
}

/** What doctor and status say while Conveno is held stopped. */
export const HELD_STOPPED =
  "Conveno is stopped. Start it with conveno daemon start, or from the Conveno app (Stop or start Conveno).";

/** What doctor and status say after an uninstall. */
export const NOT_SET_UP = "Conveno is not set up. Type conveno to set it up.";

/** The tools that already have Conveno's setup, whether or not their program is on PATH now. */
export async function connectedTools(ctx: Ctx): Promise<CliKind[]> {
  const env = adapterEnv(ctx);
  const out: CliKind[] = [];
  for (const adapter of ctx.adapters) {
    try {
      // An entry from an older Conveno counts too: it is still the user's tool.
      const changes = await adapter.plan(env);
      if (!changes.some((c) => c.component === "mcp" && c.kind === "add")) out.push(adapter.cli);
    } catch {
      // Unreadable settings say nothing either way.
    }
  }
  return out;
}

/**
 * The saved choice. Installs from before the choice was saved have none: it is then taken, once,
 * from the tools that already have Conveno's setup and saved. Nothing saved and nothing set up
 * gives an empty list (the first setup has not happened).
 */
export async function chosenTools(ctx: Ctx): Promise<CliKind[]> {
  const path = settingsFile(ctx);
  const known = new Set<CliKind>(ctx.adapters.map((a) => a.cli));
  const saved = path ? readSettings(path).tools : undefined;
  if (saved) return saved.filter((c) => known.has(c));
  const derived = await connectedTools(ctx);
  if (path && derived.length > 0) {
    try {
      writeSettings(path, { tools: derived });
    } catch {
      // Not saved this time; it is derived the same way next time.
    }
  }
  return derived;
}

/** Save the choice, after the setup worked. */
export function saveChoice(ctx: Ctx, tools: readonly CliKind[]): void {
  const path = settingsFile(ctx);
  if (!path) return;
  writeSettings(path, { tools: [...new Set(tools)] });
}
