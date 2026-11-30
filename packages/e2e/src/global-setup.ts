import { readAncestry } from "@conveno/core";

/**
 * On Windows the MCP server reads its ancestor chain with one WMI query of Win32_Process. The
 * first query after a VM boots takes a few seconds while WMI starts its providers, then each takes
 * about 0.3 s. The e2e files run in parallel and each starts sessions, so without this they would
 * all wait on the same cold start at once. Pay it once, before any test file runs.
 */
export default async function setup(): Promise<void> {
  if (process.platform !== "win32") return;
  await readAncestry({ timeoutMs: 120_000 });
}
