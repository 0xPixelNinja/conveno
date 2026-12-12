import { connect } from "@conveno/client";
import { stopRequestPath, takeAcpLaunchFile } from "@conveno/core";
import { type HostDeps, runAcpHost } from "./host.js";
import { startAgentProcess } from "./process.js";

export { answer } from "./permission.js";
export { type ProbeOptions, probeModelMenu } from "./probe-models.js";
export { killProcessTree } from "./process.js";
export { stopRequestPath };

/**
 * `conveno acp-host <launch file>`: read and delete the launch file, connect to the daemon and
 * drive the helper until it stops. Returns the exit code.
 */
export async function runAcpHostFromFile(
  path: string,
  opts: {
    daemonEntry?: string;
    dataDir?: string;
    socketPath?: string;
    mcpInConfig?: HostDeps["mcpInConfig"];
  } = {},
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
      ...(opts.mcpInConfig ? { mcpInConfig: opts.mcpInConfig } : {}),
      startAgent: (s) =>
        startAgentProcess({
          file: s.file,
          args: s.args,
          cwd: s.cwd,
          ...(s.env ? { env: { ...process.env, ...s.env } } : {}),
          ...(s.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        }),
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
