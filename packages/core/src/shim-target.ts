// Targets of npm and pnpm command shims. Lives in core so the CLI's shim detection and the spawn
// module read shims the same way.

/** The last quoted script path in a shim: the one handed to node (earlier ones are node.exe). */
function lastMatch(text: string, re: RegExp): RegExpExecArray | undefined {
  let last: RegExpExecArray | undefined;
  for (const m of text.matchAll(re)) last = m;
  return last;
}

/**
 * Target script of a `.cmd` shim, relative to the shim's directory (or absolute). Handles
 * `"%dp0%\..\x\bin.js"` (npm, cmd-shim) and `"%~dp0\..\x\bin.js"` (pnpm). Undefined when the text
 * is not a recognisable node shim. A quoted `NAME=value` (a `SET "NPX_CLI_JS=..."` line, as in
 * the `npx.cmd` that comes with Node 24) is a variable, not a target, and a script that is only
 * named through a variable (`"%NPX_CLI_JS%"`) is not a shim this can read.
 */
export function parseCmdShimTarget(text: string): string | undefined {
  const m = lastMatch(text, /"(%dp0%|%~dp0)?([^"=\r\n]*?\.[cm]?js)"/gi);
  return m && (m[1] ? m[2]?.replace(/^[\\/]+/, "") : m[2]);
}

/** Target script of a `.ps1` shim: `"$basedir/../x/bin.js"`, as written by both managers. */
export function parsePs1ShimTarget(text: string): string | undefined {
  const m = lastMatch(text, /"(\$basedir)?([^"\r\n]*?\.[cm]?js)"/gi);
  return m && (m[1] ? m[2]?.replace(/^[\\/]+/, "") : m[2]);
}
