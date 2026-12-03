import { connect } from "@conveno/client";
import { takeAcpLaunchFile } from "@conveno/core";
import { runAcpHost } from "./host.js";
import { startAgentProcess } from "./process.js";

export {
  HOST_VERSION,
  type HostDeps,
  runAcpHost,
  STOP_GRACE_MS,
  type StopReason,
  stopRequestPath,
  WAKE_POLL_MS,
} from "./host.js";
export {
  AllowListPolicy,
  answer,
  type PermissionAsk,
  type PermissionDecision,
  type PermissionOutcome,
  type PermissionPolicy,
} from "./permission.js";
export {
  PROBE_TIMEOUT_MS,
  type ProbeOptions,
  type ProbeResult,
  probeModelMenu,
} from "./probe-models.js";
export { type AgentProcess, killProcessTree, startAgentProcess } from "./process.js";
export { ToolTracker } from "./tools.js";

/**
 * `conveno acp-host <launch file>`: read and delete the launch file, connect to the daemon and
 * drive the worker until it stops. Returns the exit code.
 */
export async function runAcpHostFromFile(
  path: string,
  opts: { daemonEntry?: string; dataDir?: string; socketPath?: string } = {},
): Promise<number> {
  const spec = takeAcpLaunchFile(path);
  const client = await connect({
    kind: "adapter",
    autoStart: true,
    ...(opts.daemonEntry ? { daemonEntry: opts.daemonEntry } : {}),
    ...(opts.dataDir ? { dataDir: opts.dataDir } : {}),
    ...(opts.socketPath ? { socketPath: opts.socketPath } : {}),
  });
  try {
    return await runAcpHost(spec, {
      client,
      startAgent: (s) =>
        startAgentProcess({
          file: s.file,
          args: s.args,
          cwd: s.cwd,
          ...(s.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        }),
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
