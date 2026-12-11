import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dataPaths } from "@conveno/core";
import type { Ctx } from "./ctx.js";
import { VERSION } from "./version.js";

/** The message of an unexpected error, as it is. Not the softened text `plainError` gives. */
export function rawMessage(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
}

/** Error logs kept; older ones are removed when a new one is written. */
export const ERROR_LOGS_KEPT = 20;

/**
 * Write the full stack of an unexpected error to `<data dir>/logs/<timestamp>-error.log`, readable
 * by the user only. Returns the path, or undefined when the log could not be written (the error is
 * still reported, just without a log).
 */
export async function writeErrorLog(
  ctx: Ctx,
  argv: string[],
  e: unknown,
): Promise<string | undefined> {
  try {
    const dir = dataPaths(ctx.platform, ctx.dataDir).logs;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const stamp = ctx.now().toISOString().replace(/[:.]/g, "-");
    const file = join(dir, `${stamp}-error.log`);
    // Only the command name and subcommand: arguments can hold paths or message text.
    const command = argv.slice(0, 2).join(" ");
    const text = [
      `conveno ${VERSION} ${command}`,
      "ref       e_internal",
      `time      ${ctx.now().toISOString()}`,
      `platform  ${ctx.platform}, node ${process.version}`,
      "",
      e instanceof Error ? (e.stack ?? rawMessage(e)) : rawMessage(e),
      e instanceof Error && e.cause !== undefined
        ? `\nCaused by: ${e.cause instanceof Error ? (e.cause.stack ?? rawMessage(e.cause)) : String(e.cause)}`
        : "",
      "",
    ].join("\n");
    await writeFile(file, text, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => undefined);
    await pruneErrorLogs(dir).catch(() => undefined);
    return file;
  } catch {
    return undefined;
  }
}

/** Keep the newest error logs only. Names start with an ISO time, so they sort by age. */
async function pruneErrorLogs(dir: string): Promise<void> {
  const logs = (await readdir(dir)).filter((n) => n.endsWith("-error.log")).sort();
  for (const n of logs.slice(0, Math.max(0, logs.length - ERROR_LOGS_KEPT))) {
    await rm(join(dir, n), { force: true });
  }
}
