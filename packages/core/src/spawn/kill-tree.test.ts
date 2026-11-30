import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { killProcessTree } from "./kill-tree.js";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const until = async (fn: () => boolean, ms = 5_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
};

describe.skipIf(process.platform === "win32")("killProcessTree", () => {
  it("ends a process, its children and their children", async () => {
    // A shell that starts a shell that starts sleeps: three levels, none a process group leader.
    const root = spawn("sh", ["-c", "sh -c 'sleep 60 & sleep 60; true' & sleep 60; true"], {
      stdio: "ignore",
    });
    const pid = root.pid as number;
    const kids = async (): Promise<number[]> => {
      const out = spawn("ps", ["-A", "-o", "pid=,ppid=,args="], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let text = "";
      out.stdout.on("data", (d) => {
        text += d;
      });
      await new Promise((r) => out.once("close", r));
      const rows = text
        .split("\n")
        .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] ?? "" }));
      const mine = new Set([pid]);
      for (let i = 0; i < 4; i++) for (const r of rows) if (mine.has(r.ppid)) mine.add(r.pid);
      return [...mine].filter((p) => p !== pid);
    };
    await until(() => false, 300);
    const descendants = await kids();
    expect(descendants.length).toBeGreaterThanOrEqual(3);

    killProcessTree(pid);

    expect(await until(() => ![pid, ...descendants].some(alive))).toBe(true);
  });

  it("does nothing for a pid that is not a process, or for pid 1", () => {
    expect(() => killProcessTree(2_000_000_000)).not.toThrow();
    expect(() => killProcessTree(1)).not.toThrow();
    expect(alive(1)).toBe(true);
  });
});
