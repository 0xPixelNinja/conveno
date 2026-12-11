import { homedir } from "node:os";
import { createUsage, dataDir } from "@conveno/core";
import { DaemonAlreadyRunningError } from "./lifecycle.js";
import { DAEMON_VERSION, type DaemonOptions, startDaemon } from "./server.js";

/**
 * Run convenod as this process: start the daemon in the user's data directory, and exit when it
 * stops. Whoever starts the process passes the per-CLI wakers and observers, so the daemon does
 * not depend on the adapters.
 */
export function runConvenod(
  opts: Pick<
    DaemonOptions,
    "wakers" | "observers" | "wakeHosts" | "windowChecks" | "windowThreads"
  > = {},
): void {
  const usage = usageOf();
  main(opts, usage).catch(async (e: unknown) => {
    if (e instanceof DaemonAlreadyRunningError) {
      process.stderr.write(`${e.message}\n`);
      process.exit(0);
    }
    process.stderr.write(
      `convenod failed to start: ${e instanceof Error ? e.message : String(e)}\n`,
    );
    // The process exits next, so this one send is awaited (it gives up after 2 s).
    await usage.reportError("daemon_start_failed", "daemon");
    process.exit(1);
  });
}

const usageOf = () =>
  createUsage({
    dataDir: dataDir(process.platform, process.env, homedir()),
    env: process.env,
    now: () => new Date(),
    version: DAEMON_VERSION,
  });

async function main(
  opts: Pick<
    DaemonOptions,
    "wakers" | "observers" | "wakeHosts" | "windowChecks" | "windowThreads"
  >,
  usage: ReturnType<typeof usageOf>,
): Promise<void> {
  const handle = await startDaemon({
    dataDir: dataDir(process.platform, process.env, homedir()),
    usage,
    ...(opts.wakers ? { wakers: opts.wakers } : {}),
    ...(opts.windowChecks ? { windowChecks: opts.windowChecks } : {}),
    ...(opts.windowThreads ? { windowThreads: opts.windowThreads } : {}),
    ...(opts.observers ? { observers: opts.observers } : {}),
    ...(opts.wakeHosts ? { wakeHosts: opts.wakeHosts } : {}),
    onIdleExit: () => {
      process.stderr.write("convenod: no sessions for a while, exiting.\n");
      process.exit(0);
    },
    // `conveno daemon stop` asks over the socket. The daemon has closed everything by now.
    onShutdown: () => process.exit(0),
  });
  process.stderr.write(`convenod: listening on ${handle.socketPath}\n`);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void handle.close().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
