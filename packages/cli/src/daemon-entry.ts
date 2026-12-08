#!/usr/bin/env node
import { codexAdapter } from "@conveno/adapter-codex";
import { codexResumedThreads, codexWindowOpen } from "@conveno/core";
import { runConvenod } from "@conveno/daemon";
import { agyRelayHost } from "./agy-relay.js";

// The daemon process the CLI starts (built as daemon.js). CLIs the daemon wakes by running a
// command get their waker here; the others wake through their own listener. Codex also gets a
// read-only observer of its app-server daemon, which confirms wakes and shows waiting windows.
// Antigravity windows hand the daemon their relay (`conveno agy-relay`), which it runs here.
runConvenod({
  wakers: { codex: codexAdapter.daemonWake },
  windowChecks: { codex: (folder) => codexWindowOpen(folder) },
  windowThreads: { codex: () => codexResumedThreads() },
  observers: { codex: codexAdapter.observer },
  wakeHosts: { antigravity: agyRelayHost },
});
