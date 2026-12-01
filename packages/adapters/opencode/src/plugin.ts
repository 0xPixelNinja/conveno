/**
 * The OpenCode 1.x plugin Conveno installs as `<config dir>/plugins/conveno.js`. OpenCode 1.x loads
 * every `.js` file in the global `plugins/` folder at startup (https://opencode.ai/docs/plugins/,
 * "From local files") and calls each exported function with a context that holds an SDK `client`.
 *
 * The plugin does no Conveno work itself; it runs `conveno hook opencode <event>`, which finds the
 * session by its host process (this OpenCode process) like every other hook:
 *
 * - On `session.idle` of a top-level session it runs `Idle`. With messages waiting,
 *   that prints the continuation prompt, and the plugin sends it with `client.session.promptAsync`.
 * - Otherwise it starts `Listen`, which waits in the background and prints a prompt when work
 *   arrives while the session is idle; the plugin sends that the same way.
 * - `promptAsync` always answers 204, so a prompt that cannot run shows up later as a `session.error`
 *   event. The plugin remembers the ids it just sent and hands them back with `Requeue` if that
 *   event arrives before the session turns busy. (The event shape is `{ sessionID?, error }`,
 *   `packages/schema/src/v1/session.ts` at v2.4.3; that it comes before `busy` is UNVERIFIED.)
 * - When the session turns busy, the plugin is disposed, or a newer listener starts, the listener
 *   is stopped. It also stops by itself when OpenCode exits.
 */

/** Start of the first line of every Conveno plugin file, whatever the OpenCode line it is for. */
export const PLUGIN_MARKER_PREFIX = "// conveno-plugin:";

/** First line of the 1.x plugin. Uninstall and re-install recognise a plugin by the marker prefix. */
export const PLUGIN_MARKER = `${PLUGIN_MARKER_PREFIX} 1`;

/**
 * The part both plugins share: the import, the baked-in command, and `run`, which starts
 * `conveno hook opencode <event>` and resolves with what it prints. Plain JavaScript source text.
 */
export function runHelper(command: readonly string[]): string {
  return `import { spawn } from "node:child_process";

const COMMAND = ${JSON.stringify(command)};
// A bare \`conveno\` on Windows is a .cmd shim, which only a shell can start. Every argument is a plain word.
const SHELL = process.platform === "win32" && !/\\.exe$/i.test(COMMAND[0]);

// A hook that hands messages over starts its output with "#conveno-ids <id>,<id>" and the prompt
// follows. If sending the prompt fails, the plugin hands those ids back with \`Requeue\`.
function split(out) {
  const m = /^#conveno-ids ([^\\n]*)\\n/.exec(out);
  if (!m) return { ids: [], text: out };
  return { ids: m[1].split(",").filter(Boolean), text: out.slice(m[0].length).trim() };
}

function run(event, sessionID, directory, extra) {
  const [file, ...args] = COMMAND;
  const child = spawn(file, [...args, "hook", "opencode", event], {
    stdio: ["pipe", "pipe", "ignore"],
    shell: SHELL,
    windowsHide: true,
  });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  const done = new Promise((resolve) => {
    child.once("error", () => resolve(""));
    child.once("close", (code) => resolve(code === 0 ? out.trim() : ""));
  });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ hook_event_name: event, sessionID, directory, ...extra }));
  return { child, done };
}`;
}

/** The plugin source with the conveno command baked in. Plain JavaScript, no imports beyond Node built-ins. */
export function pluginSource(command: readonly string[]): string {
  return `${PLUGIN_MARKER}
// Conveno plugin for OpenCode. Written by \`conveno init\`; \`conveno uninstall\` removes it.
// It hands Conveno messages to an idle session. See https://conveno.dev.
${runHelper(command)}

export const ConvenoPlugin = async ({ client }) => {
  let listener;

  const stop = () => {
    if (!listener) return;
    listener.child.kill();
    listener = undefined;
  };

  // Ids of the batch just sent to a session, until it turns busy, the next prompt replaces it, or
  // SENT_TTL_MS pass. A session.error before that means the prompt did not run. An idle event does
  // not clear it: a cancel with no runner can publish one before the error. The TTL stops a much
  // later error (of a turn that did run) from requeueing messages that were delivered.
  const SENT_TTL_MS = 30000;
  const sent = new Map();
  const requeue = (sessionID, ids) =>
    ids.length > 0 ? run("Requeue", sessionID, undefined, { ids }).done : undefined;

  const prompt = async (sessionID, out) => {
    const { ids, text } = split(out);
    try {
      sent.delete(sessionID);
      if (ids.length > 0) sent.set(sessionID, { ids, at: Date.now() });
      const res = await client.session.promptAsync({
        path: { id: sessionID },
        body: { parts: [{ type: "text", text }] },
      });
      if (res?.error) throw new Error("prompt failed");
    } catch {
      // The session is gone or busy again: hand the messages back so the next turn gets them.
      sent.delete(sessionID);
      await requeue(sessionID, ids);
    }
  };

  const titles = new Map();
  const retitle = async (sessionID) => {
    try {
      const name = await run("Title", sessionID).done;
      if (!name || titles.get(sessionID) === name) return;
      await client.session.update({ path: { id: sessionID }, body: { title: name } });
      titles.set(sessionID, name);
    } catch {
      // The title is cosmetic.
    }
  };

  const topLevel = async (sessionID) => {
    try {
      const res = await client.session.get({ path: { id: sessionID } });
      return !res?.data?.parentID;
    } catch {
      return false;
    }
  };

  const onIdle = async (sessionID) => {
    if (!(await topLevel(sessionID))) return;
    stop();
    void retitle(sessionID);
    const now = await run("Idle", sessionID).done;
    if (now) return prompt(sessionID, now);
    const current = { ...run("Listen", sessionID), sessionID };
    listener = current;
    const text = await current.done;
    if (listener === current) listener = undefined;
    if (text) await prompt(sessionID, text);
  };

  return {
    event: async ({ event }) => {
      if (event.type === "session.idle") void onIdle(event.properties.sessionID);
      else if (event.type === "session.error") {
        const id = event.properties?.sessionID;
        const entry = id && sent.get(id);
        if (entry) {
          sent.delete(id);
          if (Date.now() - entry.at <= SENT_TTL_MS) await requeue(id, entry.ids);
        }
      } else if (event.type === "session.status" && event.properties.status?.type === "busy") {
        sent.delete(event.properties.sessionID);
        if (event.properties.sessionID === listener?.sessionID) stop();
      }
    },
    dispose: async () => stop(),
  };
};
`;
}
