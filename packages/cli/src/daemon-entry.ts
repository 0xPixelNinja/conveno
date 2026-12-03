#!/usr/bin/env node
import { codexAdapter } from "@conveno/adapter-codex";
import { runConvenod } from "@conveno/daemon";

// The daemon process the CLI starts (built as daemon.js). CLIs the daemon wakes by running a
// command get their waker here; the others wake through their own listener.
runConvenod({ wakers: { codex: codexAdapter.daemonWake } });
