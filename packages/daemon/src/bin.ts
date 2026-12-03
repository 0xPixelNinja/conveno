#!/usr/bin/env node
import { runConvenod } from "./main.js";

// The daemon on its own, with no daemon wakers. The installed daemon is the CLI's daemon.js
// (packages/cli/src/daemon-entry.ts), which passes them.
runConvenod();
