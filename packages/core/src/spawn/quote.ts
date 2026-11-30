// Quoting for the few places a command line is built as one string. Everywhere else arguments
// travel as an array and need no quoting.

/** POSIX shell: wrap in single quotes, and write each embedded single quote as `'\''`. */
export function posixQuote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** The inside of an AppleScript string literal: backslash and double quote are escaped. */
export function appleScriptEscape(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/**
 * One Windows Terminal argument. wt splits its command line at a bare `;`, so a semicolon is
 * written `\;` (https://learn.microsoft.com/windows/terminal/command-line-arguments).
 */
export function wtArg(arg: string): string {
  return arg.replaceAll(";", "\\;");
}
