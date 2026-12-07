/**
 * The OpenCode 2 plugin Conveno installs as `<config dir>/plugins/conveno.js` (OpenCode 2.2.1 or
 * newer). OpenCode 2 loads every `.js` and `.ts` file in the global `plugins/` folder
 * (https://opencode.ai/docs/plugins/, "Discover"; `packages/core/src/plugin/source-directory.ts`
 * at tag v2.4.5). A standalone file whose default export is `{ id, setup }`, the object
 * `Plugin.define` returns, needs no import of `@opencode/plugin`. The plugin is loaded when its
 * folder is first used after the server starts, and loaded again when the file changes; `setup`
 * runs each time and the function it returns runs on unload.
 *
 * The plugin runs inside the OpenCode server process, which is also the parent of the MCP server it
 * starts, so `conveno hook opencode <event>` finds the session by host process like every other
 * hook. It does no Conveno work itself:
 *
 * - Delivery. Every prompt it sends has a stable id, `msg_conveno_<hash>` of the session and the
 *   Conveno message ids, and `metadata.conveno.ids`. OpenCode treats a repeated id as the same item
 *   (`packages/core/src/session/inbox.ts`, `reconcile`: first admission wins), so a failed send is
 *   retried with the same id and can never show the messages twice. Only a definite rejection (no
 *   such session, the id belongs to another session, a bad request) hands them back with `Requeue`.
 *   `session.inbox.delivered` of our id runs `Delivered`; `session.inbox.cancelled` (the user
 *   removed the queued item) runs `Requeue`.
 * - Just before a session goes idle (`experimental.idle`, first in 2.2.1) it runs `Idle` and admits
 *   waiting messages into the same execution with `delivery: "queue"`.
 * - `session.execution.succeeded` runs `Idle`; `failed`, or `interrupted` by the user or for
 *   inactivity, runs `Stopped`. Then `Listen` waits in the background for work while the session is
 *   idle. An execution that a newer one superseded, or that a shutdown cut off, does nothing.
 * - A prompt the user sends (the `prompt` hook sees an admission without our metadata) runs
 *   `Start` when its execution starts, or at once when the session is already busy: the session is
 *   busy and a new chain of messages begins.
 * - At setup, after a server restart or a plugin reload, it re-arms the idle wake for the newest
 *   top-level session of its folder with `Rearm`, unless that session is busy.
 * - `session.deleted`, `session.archived`, or `session.moved` to another folder runs `Deleted`; a
 *   session moved into this folder is re-armed.
 * - The session title follows the Conveno name (`ctx.session.update`).
 *
 * A prompt sent while the session is busy uses `delivery: "steer"`, which reaches the agent before
 * its next model call; an idle session gets `"queue"`.
 */

/** Start of the first line of every Conveno plugin file. 1.x files started with it too, so uninstall still finds them. */
export const PLUGIN_MARKER_PREFIX = "// conveno-plugin:";

/** First line of the plugin. */
export const PLUGIN_MARKER = `${PLUGIN_MARKER_PREFIX} 2`;

/**
 * The import, the baked-in command, and `run`, which starts `conveno hook opencode <event>` and
 * resolves with what it prints. Plain JavaScript source text.
 */
function runHelper(command: readonly string[]): string {
  return `import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

const COMMAND = ${JSON.stringify(command)};
// A bare \`conveno\` on Windows is a .cmd shim, which only a shell can start. Every argument is a plain word.
const SHELL = process.platform === "win32" && !/\\.exe$/i.test(COMMAND[0]);

// A hook that hands messages over starts its output with "#conveno-ids <id>,<id>" and the prompt
// follows.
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
  // This server process is the host of every Conveno MCP server it starts: naming it saves the
  // hook a process walk, and a listener started before its MCP server registered can still bind.
  child.stdin.end(
    JSON.stringify({ hook_event_name: event, sessionID, directory, hostPid: process.pid, ...extra }),
  );
  return { child, done };
}`;
}

/** The plugin source with the conveno command baked in. Plain JavaScript, no imports beyond Node built-ins. */
export function pluginSource(command: readonly string[]): string {
  return `${PLUGIN_MARKER}
// Conveno plugin for OpenCode 2. Written by \`conveno setup\`; \`conveno uninstall\` removes it.
// It hands Conveno messages to an idle session. See https://conveno.dev.
${runHelper(command)}

// The same messages for the same session always get the same id, so a retry is the same item.
function inboxID(sessionID, ids) {
  const hash = createHash("sha256").update(sessionID + "\\n" + ids.join(",")).digest("hex");
  return "msg_conveno_" + hash.slice(0, 32);
}

// Errors that sending again cannot fix: the server refused this item.
const REJECTED = new Set([
  "Session.NotFoundError",
  "Session.PromptConflictError",
  "SchemaError",
  "InvalidRequestError",
  "ConflictError",
  "NotFoundError",
]);
const rejected = (err) =>
  REJECTED.has(err?._tag) || (typeof err?.status === "number" && err.status >= 400 && err.status < 500);

const RETRY_MS = [250, 1000, 3000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default {
  id: "conveno",
  setup(ctx) {
    const controller = new AbortController();
    const directory = ctx.location.directory;
    let listener;
    // Sessions with a running execution, from the execution events.
    const busy = new Set();
    // Sessions where the user sent a prompt that has not started an execution yet.
    const userPrompt = new Set();
    // Our prompts the server holds and has not shown yet: inbox id -> { sessionID, ids }.
    const pending = new Map();

    const stop = (sessionID) => {
      if (!listener || (sessionID !== undefined && listener.sessionID !== sessionID)) return;
      listener.child.kill();
      listener = undefined;
    };

    const prompt = async (sessionID, out, forceQueue) => {
      const { ids, text } = split(out);
      if (!text) return;
      const id = ids.length > 0 ? inboxID(sessionID, ids) : undefined;
      const metadata = ids.length > 0 ? { conveno: { ids } } : undefined;
      if (id) pending.set(id, { sessionID, ids });
      for (let attempt = 0; ; attempt++) {
        // "steer" reaches a busy agent before its next model call; "queue" waits for it to finish.
        // The idle hook runs while the execution is still open but about to end, so it queues.
        const delivery = !forceQueue && busy.has(sessionID) ? "steer" : "queue";
        try {
          await ctx.session.prompt({ sessionID, text, delivery, ...(id ? { id, metadata } : {}) });
          return;
        } catch (err) {
          if (rejected(err) || attempt >= RETRY_MS.length) {
            if (id) pending.delete(id);
            // Refused for good: the messages go back to queued for the next turn. After the last
            // retry the server may still hold the item, so the messages stay with it.
            if (rejected(err) && ids.length > 0) await run("Requeue", sessionID, directory, { ids }).done;
            return;
          }
          await sleep(RETRY_MS[attempt]);
        }
      }
    };

    // The server sends every plugin the events of every folder it serves. Only top-level sessions
    // of this plugin's own folder are ours.
    const ours = async (sessionID) => {
      try {
        const info = await ctx.session.get({ sessionID });
        return !info.parentID && info.location.directory === directory;
      } catch {
        return false;
      }
    };

    // The session title follows the Conveno name; it is cosmetic, so failures are ignored.
    const titles = new Map();
    const retitle = async (sessionID) => {
      try {
        const name = await run("Title", sessionID, directory).done;
        if (!name || titles.get(sessionID) === name) return;
        await ctx.session.update({ sessionID, title: name });
        titles.set(sessionID, name);
      } catch {
        // Ignored.
      }
    };

    // Wait in the background for work while the session is idle.
    const listen = async (sessionID, event) => {
      stop();
      const current = { ...run(event, sessionID, directory), sessionID };
      listener = current;
      const text = await current.done;
      if (listener === current) listener = undefined;
      // A wake that raced a new execution is steered into it: its messages were handed over.
      if (text) await prompt(sessionID, text);
    };

    const onEnd = async (sessionID, event) => {
      if (!(await ours(sessionID))) return;
      stop();
      void retitle(sessionID);
      const now = await run(event, sessionID, directory).done;
      if (now) return prompt(sessionID, now);
      await listen(sessionID, "Listen");
    };

    const release = (sessionID) => {
      stop(sessionID);
      busy.delete(sessionID);
      userPrompt.delete(sessionID);
      void run("Deleted", sessionID, directory).done;
    };

    const hook = typeof ctx.session.hook === "function" ? ctx.session.hook : undefined;

    // Runs just before the session goes idle. Messages that arrived during the turn are admitted
    // here, so the same execution carries on instead of the session going idle first.
    hook
      ?.call(ctx.session, "experimental.idle", async ({ sessionID }) => {
        if (!(await ours(sessionID))) return;
        const now = await run("Idle", sessionID, directory).done;
        if (now) await prompt(sessionID, now, true);
      })
      ?.catch?.(() => {});

    // Every prompt passes here when the server admits it. One without our metadata came from the
    // user (or another client), so its turn starts a new chain. Never wait here: it holds up the prompt.
    hook
      ?.call(ctx.session, "prompt", async ({ sessionID, metadata }) => {
        if (metadata && typeof metadata === "object" && metadata.conveno) return;
        if (busy.has(sessionID)) {
          void ours(sessionID).then((mine) => mine && run("Start", sessionID, directory).done);
        } else {
          userPrompt.add(sessionID);
        }
      })
      ?.catch?.(() => {});

    void (async () => {
      try {
        if (typeof ctx.event?.subscribe !== "function") return;
        for await (const event of ctx.event.subscribe({
          types: [
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.inbox.delivered",
            "session.inbox.cancelled",
            "session.deleted",
            "session.archived",
            "session.moved",
          ],
          signal: controller.signal,
        })) {
          const data = event.data ?? {};
          const { sessionID } = data;
          switch (event.type) {
            case "session.execution.started":
              busy.add(sessionID);
              stop(sessionID);
              if (userPrompt.delete(sessionID)) {
                void ours(sessionID).then((mine) => mine && run("Start", sessionID, directory).done);
              }
              break;
            case "session.execution.succeeded":
              busy.delete(sessionID);
              void onEnd(sessionID, "Idle");
              break;
            case "session.execution.failed":
              busy.delete(sessionID);
              void onEnd(sessionID, "Stopped");
              break;
            case "session.execution.interrupted":
              busy.delete(sessionID);
              if (data.reason === "user" || data.reason === "inactivity") void onEnd(sessionID, "Stopped");
              break;
            case "session.inbox.delivered": {
              const item = pending.get(data.inboxID);
              if (!item) break;
              pending.delete(data.inboxID);
              void run("Delivered", item.sessionID, directory, { ids: item.ids }).done;
              break;
            }
            case "session.inbox.cancelled": {
              const item = pending.get(data.inboxID);
              if (!item) break;
              pending.delete(data.inboxID);
              void run("Requeue", item.sessionID, directory, { ids: item.ids }).done;
              break;
            }
            case "session.deleted":
            case "session.archived":
              release(sessionID);
              break;
            case "session.moved":
              if (data.location?.directory === directory) {
                if (!busy.has(sessionID)) {
                  void ours(sessionID).then((mine) => mine && !busy.has(sessionID) && listen(sessionID, "Rearm"));
                }
              } else if (listener?.sessionID === sessionID || busy.has(sessionID)) {
                release(sessionID);
              }
              break;
          }
        }
      } catch {
        // The subscription ended with the plugin.
      }
    })();

    // After a server restart or a reload of this file nothing else arms the idle wake: arm it for
    // the newest top-level session of this folder unless it is busy.
    void (async () => {
      try {
        const page = await ctx.session.list({
          directory,
          parentID: null,
          archived: false,
          order: "desc",
          limit: 1,
        });
        const info = page?.data?.[0];
        if (!info || info.parentID || info.location?.directory !== directory) return;
        const t = info.time ?? {};
        if (t.busy !== undefined && (t.idle === undefined || t.busy > t.idle)) return;
        if (controller.signal.aborted || listener || busy.has(info.id)) return;
        await listen(info.id, "Rearm");
      } catch {
        // Nothing to arm.
      }
    })();

    return () => {
      controller.abort();
      stop();
    };
  },
};
`;
}
