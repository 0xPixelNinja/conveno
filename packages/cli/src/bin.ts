#!/usr/bin/env node
import { main } from "./main.js";
import { createRuntimeCtx } from "./runtime.js";

const argv = process.argv.slice(2);
const isHook = argv[0] === "hook";

// `conveno doctor | head` closes the pipe early: stop quietly instead of printing a Node stack.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
}

try {
  const code = await main(argv, createRuntimeCtx());
  // Hooks must never linger on an open socket; others exit once they have flushed. A hook exits 0
  // except a listener that wakes its CLI with exit code 2.
  if (isHook) process.exit(code);
  process.exitCode = code;
} catch {
  // `main` reports its own failures. This only catches a failure before it could (for example
  // while building the context): print a plain message, never a Node stack.
  if (isHook) process.exit(0);
  process.stderr.write("x conveno could not start\n");
  process.stderr.write("  fix  Run conveno doctor, then try again.\n\n");
  process.stderr.write("exit 1 · ref e_startup\n");
  process.exitCode = 1;
}
