#!/usr/bin/env node
import { codexAdapter } from "@conveno/adapter-codex";
import { runConvenod } from "@conveno/daemon";

// The daemon process the CLI starts (built as daemon.js). CLIs the daemon wakes by running a
// command get their waker here; the others wake through their own listener. Codex also gets a
// read-only observer of its app-server daemon, which confirms wakes and shows waiting windows.
runConvenod({
  wakers: { codex: codexAdapter.daemonWake },
  observers: { codex: codexAdapter.observer },
});
