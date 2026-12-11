// Usage data from the CLI: the terms line, and the events the CLI itself sends. The client and
// every rule about what may be sent live in @conveno/core (usage.ts).
import {
  bucketSecs,
  recordUsageNotice,
  USAGE_NOTICE,
  type UsageErrorCode,
  usageMode,
  usageNoticeRecorded,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import type { Ctx } from "./ctx.js";

/** Commands that run inside another tool or in the background: they never print the terms line. */
const QUIET = new Set([
  "hook",
  "mcp",
  "acp-host",
  "stop",
  "spawn-run",
  "agy-relay",
  "watch",
  "grok-wake",
  "daemon",
  "setup",
  "init",
  "uninstall",
]);

export type SetupResult = "ok" | "partial" | "failed" | "cancelled";

const deps = (ctx: Ctx) => ({
  dataDir: ctx.dataDir,
  env: ctx.env,
  now: () => ctx.now(),
  platform: ctx.platform,
});

/**
 * A first run that did not go through setup (npx, a script): print the terms line once to stderr
 * and record it. Sending starts on the next run. Nothing is printed or written when usage data
 * is off. When the app opens (`tui`), onboarding shows the line itself and records it, because
 * the app's screen would hide a line printed here.
 */
export function noticeOnFirstRun(ctx: Ctx, command: string | undefined): void {
  if (!ctx.usage || (command !== undefined && QUIET.has(command))) return;
  if (usageMode(ctx.env) !== "on" || usageNoticeRecorded(deps(ctx))) return;
  if (recordUsageNotice(deps(ctx))) ctx.err(`${USAGE_NOTICE}\n`);
}

/** Setup showed the terms line: record it, and let this run send too. */
export function noticeShownBySetup(ctx: Ctx): void {
  if (!ctx.usage) return;
  if (recordUsageNotice(deps(ctx))) ctx.usage.noticeShownNow();
}

/** Setup ended. Fire and forget. */
export function reportSetupDone(
  ctx: Ctx,
  result: SetupResult,
  clis: CliKind[],
  startedMs: number,
): void {
  void ctx.usage?.send({
    event: "setup_done",
    result,
    clis,
    secs: bucketSecs((ctx.now().getTime() - startedMs) / 1000),
  });
}

/** A known failure. Fire and forget. */
export function reportError(
  ctx: Ctx,
  code: UsageErrorCode,
  where: "setup" | "login" | "tui",
  cli?: CliKind,
): void {
  void ctx.usage?.reportError(code, where, cli);
}
