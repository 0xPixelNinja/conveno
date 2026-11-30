import { spawnSync } from "node:child_process";

/** pid to the pids of its children, from one `ps` listing. Empty when `ps` is not there. */
function childrenByParent(): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const r = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5_000 });
  if (r.status !== 0 || typeof r.stdout !== "string") return out;
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    out.set(ppid, [...(out.get(ppid) ?? []), pid]);
  }
  return out;
}

/**
 * End `pid` and everything it started, however it was started: a terminal's runner and the CLI
 * under it, a detached one-shot run and its tools. Windows asks `taskkill /T`. Elsewhere the
 * children are read from the process table first, then all of them are killed, deepest first, so
 * none is left running under init. Never throws: the processes may be gone already.
 */
export function killProcessTree(pid: number, platform: string = process.platform): void {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  const children = childrenByParent();
  const order: number[] = [];
  const walk = (p: number, depth: number): void => {
    if (depth > 32) return;
    for (const c of children.get(p) ?? []) walk(c, depth + 1);
    order.push(p);
  };
  walk(pid, 0);
  for (const p of order) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}
