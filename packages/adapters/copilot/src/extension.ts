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
 * ids so the messages are queued again. On SIGTERM it does the same for a listener it stops.
 *
 * Listen and Requeue run under this process, not under Copilot, so they name the session by
 * Copilot's `sessionId`, and Listen also passes `process.ppid`: Copilot forks every extension
 * (copilot-sdk docs/extensions.md), so that is the CLI that hosts the session.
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
// A listener that ends without a message (daemon not up yet, superseded) is retried, first soon,
// then less often, up to this long.
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30000;
// On SIGTERM, wait at most this long for messages a listener already took to go back to the queue.
const QUIT_MS = 3000;

// The first PATH entry that holds this file.
const onPath = (name) => {
  for (const dir of (process.env.PATH ?? "").split(";")) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return undefined;
};

// A bare \`conveno\` on Windows is an npm .cmd shim. Run its node entry directly, so no shell is involved
// and killing the child kills the listener. The node is the one the shim itself would run: node.exe
// next to the shim, else node.exe on PATH (npm cmd-shim). Not process.execPath: in a native Copilot
// build that is copilot.exe. Only if neither can be found is a shell used.
const resolveCommand = () => {
  const [file, ...args] = COMMAND;
  if (process.platform !== "win32" || /\\.exe$/i.test(file)) return { file, args, shell: false };
  try {
    const dirs = /[\\\\/]/.test(file) ? [""] : (process.env.PATH ?? "").split(";");
    for (const dir of dirs) {
      const shim = join(dir, /\\.cmd$/i.test(file) ? file : file + ".cmd");
      if (!existsSync(shim)) continue;
      const m = /"%(?:~dp0|dp0%)\\\\?([^"%]*\\.[cm]?js)"/i.exec(readFileSync(shim, "utf8"));
      if (!m) continue;
      const local = join(dirname(shim), "node.exe");
      const node = existsSync(local) ? local : onPath("node.exe");
      if (node) return { file: node, args: [join(dirname(shim), m[1]), ...args], shell: false };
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
let quitting = false;
let listener;
let retry;
let retryMs = RETRY_MIN_MS;
// Listeners that have not finished putting back what they took. SIGTERM waits for them.
const endings = new Set();

const stop = () => {
  clearTimeout(retry);
  retry = undefined;
  if (!listener) return;
  const child = listener;
  listener = undefined;
  kill(child);
};

const later = () => {
  if (quitting) return;
  retry = setTimeout(arm, retryMs);
  retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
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
  if (busy || listener || quitting) return;
  const child = run(["hook", "copilot", "Listen"], ["pipe", "pipe", "ignore"]);
  listener = child;
  let out = "";
  let ended = false;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stdin.on("error", () => {});
  // copilotPid: Copilot forks every extension, so the parent is the CLI that hosts the session.
  child.stdin.end(
    JSON.stringify({ hook_event_name: "Listen", sessionId: session.sessionId, copilotPid: process.ppid }),
  );
  const finish = async (code) => {
    if (ended) return;
    ended = true;
    const current = listener === child;
    if (current) listener = undefined;
    const { ids, text } = split(out);
    // Whenever the output is not sent (stopped by a user turn, failed exit, busy, quitting), the
    // daemon has already handed these messages over, so put them back.
    if (!current || code !== 0 || !text || busy || quitting) {
      await requeue(ids);
      if (current && !busy && !listener) later();
      return;
    }
    busy = true;
    if (await send(text)) {
      retryMs = RETRY_MIN_MS;
      return;
    }
    await requeue(ids);
    busy = false;
    later();
  };
  let done;
  const ending = new Promise((resolve) => {
    done = resolve;
  });
  endings.add(ending);
  void ending.then(() => endings.delete(ending));
  child.once("error", () => done(finish(1)));
  child.once("close", (code) => done(finish(code)));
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

// Stop the listener and let it put back what it took before exiting, within QUIT_MS.
const quit = async () => {
  if (quitting) return;
  quitting = true;
  stop();
  await Promise.race([
    Promise.all([...endings]),
    new Promise((resolve) => setTimeout(resolve, QUIT_MS)),
  ]);
  process.exit(0);
};
process.once("SIGTERM", quit);
process.once("SIGINT", quit);
process.once("disconnect", quit);

arm();
`;
}
