/**
 * The Copilot CLI extension Conveno installs as `<copilot home>/extensions/conveno/extension.mjs`.
 * Copilot starts every extension in that folder as its own Node process next to an interactive
 * session, once experimental mode is on (https://docs.github.com/en/copilot/tutorials/create-an-extension).
 * The extension joins the session with `joinSession()` from `@github/copilot-sdk/extension`, which
 * the CLI itself provides, so the file has no imports to install.
 *
 * It does no Conveno work itself. While the session is idle it runs `conveno hook copilot Listen`,
 * the shared listener (it waits for the daemon to hand the session messages, like Claude's), and
 * sends what that prints with `session.send({ prompt, mode: "enqueue" })`, which starts a turn
 * with no keypress. Any turn starting stops the listener; `session.idle` starts it again.
 *
 * Listen's output starts with a line `#conveno-ids <id>,<id>`. The extension cuts that line off, so
 * it never reaches the model, and if `session.send` fails it runs `hook copilot Requeue` with the
 * ids so the messages are queued again.
 */

/** Start of the first line of the extension file. Uninstall and re-install recognise it by this. */
export const EXTENSION_MARKER_PREFIX = "// conveno-extension:";
export const EXTENSION_MARKER = `${EXTENSION_MARKER_PREFIX} 1`;

/** Plain JavaScript source with the conveno command baked in. No imports beyond Node built-ins and the SDK. */
export function extensionSource(command: readonly string[]): string {
  return `${EXTENSION_MARKER}
// Conveno extension for GitHub Copilot CLI. Written by \`conveno init\`; \`conveno uninstall\` removes it.
// It wakes an idle session when a Conveno message arrives. See https://conveno.dev.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { joinSession } from "@github/copilot-sdk/extension";

const COMMAND = ${JSON.stringify(command)};
// A listener that ends without a message (daemon not up yet, superseded) is retried after this long.
const RETRY_MS = 30000;

// A bare \`conveno\` on Windows is an npm .cmd shim. Run its node entry directly, so no shell is involved
// and killing the child kills the listener. Only if the shim cannot be read is a shell used.
const resolveCommand = () => {
  const [file, ...args] = COMMAND;
  if (process.platform !== "win32" || /\\.exe$/i.test(file)) return { file, args, shell: false };
  try {
    const dirs = /[\\/]/.test(file) ? [""] : (process.env.PATH ?? "").split(";");
    for (const dir of dirs) {
      const shim = join(dir, /\\.cmd$/i.test(file) ? file : file + ".cmd");
      if (!existsSync(shim)) continue;
      const m = /"%(?:~dp0|dp0%)\\?([^"%]*\\.[cm]?js)"/i.exec(readFileSync(shim, "utf8"));
      if (m) return { file: process.execPath, args: [join(dirname(shim), m[1]), ...args], shell: false };
    }
  } catch {}
  return { file, args, shell: true };
};
const RESOLVED = resolveCommand();

const run = (extra, stdio) =>
  spawn(RESOLVED.file, [...RESOLVED.args, ...extra], { stdio, shell: RESOLVED.shell, windowsHide: true });

// With a shell on Windows, child.kill() only ends cmd.exe and orphans the listener: kill the whole tree.
const kill = (child) => {
  if (process.platform === "win32" && RESOLVED.shell && child.pid) {
    const t = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    t.once("error", () => child.kill());
    return;
  }
  child.kill();
};

const session = await joinSession({});

// Listen's output: "#conveno-ids <id>,<id>" on the first line, then the prompt.
const split = (out) => {
  const m = /^#conveno-ids ([^\\n]*)\\n/.exec(out);
  if (!m) return { ids: [], text: out.trim() };
  return { ids: m[1].split(",").filter(Boolean), text: out.slice(m[0].length).trim() };
};

const requeue = (ids) =>
  new Promise((resolve) => {
    if (ids.length === 0) return resolve();
    const child = run(["hook", "copilot", "Requeue"], ["pipe", "ignore", "ignore"]);
    child.once("error", () => resolve());
    child.once("close", () => resolve());
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ hook_event_name: "Requeue", sessionId: session.sessionId, ids }));
  });

let busy = false;
let listener;
let retry;

const stop = () => {
  clearTimeout(retry);
  retry = undefined;
  if (!listener) return;
  const child = listener;
  listener = undefined;
  kill(child);
};

const send = async (text) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await session.send({ prompt: text, mode: "enqueue" });
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  return false;
};

const arm = () => {
  if (busy || listener) return;
  const child = run(["hook", "copilot", "Listen"], ["pipe", "pipe", "ignore"]);
  listener = child;
  let out = "";
  let ended = false;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ hook_event_name: "Listen", sessionId: session.sessionId }));
  const finish = async (code) => {
    if (ended) return;
    ended = true;
    const current = listener === child;
    if (current) listener = undefined;
    const { ids, text } = split(out);
    // Whenever the output is not sent (stopped by a user turn, failed exit, busy), the daemon has
    // already handed these messages over, so put them back.
    if (!current || code !== 0 || !text || busy) {
      await requeue(ids);
      if (current && !busy && !listener) retry = setTimeout(arm, RETRY_MS);
      return;
    }
    busy = true;
    if (!(await send(text))) {
      await requeue(ids);
      busy = false;
      retry = setTimeout(arm, RETRY_MS);
    }
  };
  child.once("error", () => void finish(1));
  child.once("close", (code) => void finish(code));
};

session.on("user.message", () => {
  busy = true;
  stop();
});
session.on("assistant.turn_start", () => {
  busy = true;
  stop();
});
session.on("session.idle", () => {
  busy = false;
  arm();
});

const quit = () => {
  stop();
  process.exit(0);
};
process.once("SIGTERM", quit);
process.once("SIGINT", quit);
process.once("disconnect", quit);

arm();
`;
}
