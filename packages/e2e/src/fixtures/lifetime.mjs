// Test fixtures run as separate processes, and some are started detached by `conveno spawn`, so a
// test run that is killed (a timeout, Ctrl-C, a CI cancel) cannot stop them from its afterAll. This
// makes a fixture end by itself: when its test home folder is removed, which the harness does at
// the end of every file, and after a time limit in any case.
import { existsSync } from "node:fs";

export function endWithTestRun() {
  const home = process.env.HOME;
  const ttl = Number(process.env.FAKE_TTL_MS ?? 10 * 60_000);
  setTimeout(() => process.exit(0), ttl).unref();
  if (home) {
    setInterval(() => {
      if (!existsSync(home)) process.exit(0);
    }, 1000).unref();
  }
}
