// Limits on how much the sessions may do by themselves, as saved in the settings.
import {
  AUTO_HOPS_CHOICES,
  AUTO_TURNS_CHOICES,
  DEFAULT_AUTO_HOPS,
  DEFAULT_AUTO_TURNS_PER_HOUR,
  readSettings,
  writeSettings,
} from "@conveno/core";
import type { Ctx } from "./ctx.js";
import { settingsFile } from "./tools.js";

export { AUTO_HOPS_CHOICES, AUTO_TURNS_CHOICES };

export type AutoTurns = (typeof AUTO_TURNS_CHOICES)[number];
export type AutoHops = (typeof AUTO_HOPS_CHOICES)[number];

/** `0` is no limit. */
export interface LimitsChoice {
  /** Automatic turns a session may start in an hour. */
  turns: AutoTurns;
  /** Longest back-and-forth between sessions with nobody typing. */
  hops: AutoHops;
}

/** "100", "No limit". */
export const limitText = (n: number): string => (n === 0 ? "No limit" : String(n));

/** The saved limits, or the defaults. */
export function readLimits(ctx: Ctx): LimitsChoice {
  const path = settingsFile(ctx);
  const s = path ? readSettings(path) : {};
  return {
    turns: s.autoTurnsPerHour ?? (DEFAULT_AUTO_TURNS_PER_HOUR as AutoTurns),
    hops: s.autoHops ?? (DEFAULT_AUTO_HOPS as AutoHops),
  };
}

/** Save both. Does nothing when the settings path is not a real path (faked platform). */
export function saveLimits(ctx: Ctx, choice: LimitsChoice): void {
  const path = settingsFile(ctx);
  if (!path) return;
  writeSettings(path, { autoTurnsPerHour: choice.turns, autoHops: choice.hops });
}
