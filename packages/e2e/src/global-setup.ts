import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAncestry } from "@conveno/core";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** Pids of fixture processes (fake CLIs, hosts, MCP entries) that run from this checkout. */
function fixtureProcesses(): { pid: number; args: string }[] {
  const r = spawnSync("ps", ["-A", "-o", "pid=,args="], { encoding: "utf8" });
  if (r.status !== 0) return [];
  const out: { pid: number; args: string }[] = [];
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m?.[2]?.includes(FIXTURES) && Number(m[1]) !== process.pid) {
      out.push({ pid: Number(m[1]), args: m[2] });
    }
  }
  return out;
}

/**
 * Before any test file runs, on Windows: the MCP server reads its ancestor chain with one WMI
 * query of Win32_Process. The first query after a VM boots takes a few seconds while WMI starts
 * its providers, then each takes about 0.3 s. The e2e files run in parallel and each starts
 * sessions, so without this they would all wait on the same cold start at once. Pay it once.
 *
 * After every test file has finished, everywhere but Windows: no fixture process may be left. They
 * end when their test home is removed, so a short wait is allowed; a survivor is killed and fails
 * the run, so a leak shows up here and not as 20 processes found hours later.
 */
export default async function setup(): Promise<() => Promise<void>> {
  if (process.platform === "win32") await readAncestry({ timeoutMs: 120_000 });
  return async () => {
    if (process.platform === "win32") return;
    const end = Date.now() + 5_000;
    let left = fixtureProcesses();
    while (left.length > 0 && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 250));
      left = fixtureProcesses();
    }
    if (left.length === 0) return;
    for (const p of left) {
      try {
        process.kill(p.pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    }
    throw new Error(
      `The e2e run left ${left.length} fixture process(es) running, now killed:\n${left
        .map((p) => `  ${p.pid} ${p.args}`)
        .join("\n")}`,
    );
  };
}
