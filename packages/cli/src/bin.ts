#!/usr/bin/env node
// Keep this file's static imports to Node's own modules: everything else loads on demand, after
// the compile cache is on, and a hook loads only what it needs (see hook-entry.ts).
import { enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { hookSkipped } from "./hook-skip.js";

/**
 * Cache V8's compiled code for Conveno's files and its dependencies, in the user's own data
 * directory (never a shared temp directory, where another user could plant code). Compiling the
 * bundle and zod is most of the time a hook spends starting. Node checks each entry against the
 * file's contents and its own version, and a cache that cannot be written is ignored.
 */
function startCompileCache(): void {
  if (process.env.NODE_DISABLE_COMPILE_CACHE || process.env.NODE_COMPILE_CACHE) return;
  try {
    const env = process.env;
    const base =
      process.platform === "win32"
        ? (env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
        : process.platform === "darwin"
          ? join(homedir(), "Library", "Application Support")
          : env.XDG_DATA_HOME?.startsWith("/")
            ? env.XDG_DATA_HOME
            : join(homedir(), ".local", "share");
    enableCompileCache(join(base, "conveno", "compile-cache"));
  } catch {
    // An older Node, or a directory that cannot be made: start without the cache.
  }
}

startCompileCache();

const argv = process.argv.slice(2);
const isHook = argv[0] === "hook";

// A hook with nothing to do exits before anything else loads (see hook-skip.ts).
if (hookSkipped(argv, process.env)) process.exit(0);

// `conveno doctor | head` closes the pipe early: stop quietly instead of printing a Node stack.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
}

try {
  let code: number;
  if (isHook) {
    code = await (await import("./hook-entry.js")).runHookEntry(argv.slice(1));
  } else {
    const [{ main }, { createRuntimeCtx }] = await Promise.all([
      import("./main.js"),
      import("./runtime.js"),
    ]);
    code = await main(argv, createRuntimeCtx());
  }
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
