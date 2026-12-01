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
import { joinSession } from "@github/copilot-sdk/extension";

const COMMAND = ${JSON.stringify(command)};
// A bare \`conveno\` on Windows is a .cmd shim, which only a shell can start. Every argument is a plain word.
const SHELL = process.platform === "win32" && !/\\.exe$/i.test(COMMAND[0]);
// A listener that ends without a message (daemon not up yet, superseded) is retried after this long.
const RETRY_MS = 30000;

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
    const [file, ...args] = COMMAND;
    const child = spawn(file, [...args, "hook", "copilot", "Requeue"], {
      stdio: ["pipe", "ignore", "ignore"],
      shell: SHELL,
      windowsHide: true,
    });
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
  child.kill();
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
  const [file, ...args] = COMMAND;
  const child = spawn(file, [...args, "hook", "copilot", "Listen"], {
    stdio: ["pipe", "pipe", "ignore"],
    shell: SHELL,
    windowsHide: true,
  });
  listener = child;
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ hook_event_name: "Listen", sessionId: session.sessionId }));
  const finish = async (code) => {
    if (listener !== child) return;
    listener = undefined;
    const { ids, text } = split(code === 0 ? out : "");
    if (text) {
      busy = true;
      if (!(await send(text))) {
        await requeue(ids);
        busy = false;
        retry = setTimeout(arm, RETRY_MS);
      }
    } else if (!busy) {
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
