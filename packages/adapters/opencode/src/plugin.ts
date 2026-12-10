/**
 * The OpenCode 2 plugin Conveno installs as the folder `<config dir>/plugins/conveno/` (OpenCode
 * 2.2.1 or newer): `index.js`, the server plugin below, and from 2.4.5 `tui.js`, which runs in each
 * terminal window (`tuiPluginSource`). OpenCode 2 loads every `.js` and `.ts` file and every folder
 * in the global `plugins/` folder (https://opencode.ai/docs/plugins/, "Discover";
 * `packages/core/src/plugin/source-directory.ts` at tag v2.4.5); in a folder, `index.js` is the
 * server part and `tui.js` the terminal part. Conveno 0.2 wrote a single `plugins/conveno.js`, which
 * setup replaces. A file whose default export is `{ id, setup }`, the object `Plugin.define`
 * returns, needs no import of `@opencode/plugin`. The plugin is loaded when its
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
 *   Each prompt's progress goes to `Report`: `held` once OpenCode took it into a running turn
 *   (a wake of an idle session, or at the end of a turn, starts at once and is never held), `delivered` on
 *   `session.inbox.delivered`, `unknown` when sending failed and may have landed.
 *   `session.inbox.cancelled` (the user removed the queued item, the session was stopped or moved)
 *   runs `Requeue`.
 * - Needs you. `permission.asked` and `form.created` (the agent's questions are forms) run `Ask`,
 *   which shows the request on Conveno's screen and, when the person answers there, prints the
 *   reply; the plugin sends it with `ctx.permission.reply` or `ctx.session.form.reply` (2.4.5).
 *   An answer in OpenCode's own window, or a cancel, runs `Settled`. Requests already waiting at
 *   setup are shown again.
 * - Just before a session goes idle (`experimental.idle`, first in 2.2.1) it runs `Idle` and admits
 *   waiting messages into the same execution with `delivery: "queue"`.
 * - `session.execution.succeeded` runs `Idle`; `failed`, or `interrupted` by the user or for
 *   inactivity, runs `Stopped`. Then `Listen` waits in the background for work while the session is
 *   idle. An execution that a newer one superseded, or that a shutdown cut off, does nothing.
 *   Both carry the agent's last answer (the text parts of its newest assistant message, from
 *   \`session.text.ended\`) and how the turn ended, so the daemon can tell a helper's starter when it finishes.
 * - A prompt the user sends (the `prompt` hook sees an admission without our metadata) runs
 *   `Start` when its execution starts, or at once when the session is already busy: the session is
 *   busy and a new chain of messages begins.
 * - At setup, after a server restart or a plugin reload, it re-arms the idle wake for the newest
 *   top-level sessions of its folder (three) with `Rearm`, unless busy. `Rearm` only arms a session
 *   a window already holds: it never takes an old conversation for a window on its home screen.
 *   Each session has its own listener, because each window of a folder has a session of its own.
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
}

// Ends a hook and everything it started. Through the Windows shell the child is cmd.exe with the
// hook under it, and killing only cmd.exe would leave a listener running that takes messages with
// nowhere to hand them. taskkill /T ends the whole tree.
function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (SHELL && child.pid !== undefined) {
    const k = spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
      stdio: "ignore",
      windowsHide: true,
    });
    k.once("error", () => child.kill());
    return;
  }
  child.kill();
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
// How long the idle hook waits for the turn's last text to arrive.
const TEXT_WAIT_MS = 1500;
// How many of the newest sessions of the folder are looked at after a restart.
const REARM_SESSIONS = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default {
  id: "conveno",
  setup(ctx) {
    const controller = new AbortController();
    const directory = ctx.location.directory;
    // Idle-wake listeners, one per session: windows of one folder each have a session of their own.
    const listeners = new Map();
    // Sessions with a running execution, from the execution events.
    const busy = new Set();
    // Sessions where the user sent a prompt that has not started an execution yet.
    const userPrompt = new Set();
    // Our prompts the server holds and has not shown yet: inbox id -> { sessionID, ids, delivered, chain }.
    const pending = new Map();
    // Delivery reports of one prompt run one after another, so "held" never lands after "delivered".
    const report = (item, state) => {
      item.chain = item.chain.then(() => run("Report", item.sessionID, directory, { ids: item.ids, state }).done);
      return item.chain;
    };

    const stop = (sessionID) => {
      for (const [id, current] of listeners) {
        if (sessionID !== undefined && id !== sessionID) continue;
        killTree(current.child);
        listeners.delete(id);
      }
    };

    const prompt = async (sessionID, out, forceQueue) => {
      const { ids, text } = split(out);
      if (!text) return;
      const id = ids.length > 0 ? inboxID(sessionID, ids) : undefined;
      const metadata = ids.length > 0 ? { conveno: { ids } } : undefined;
      const item = id ? { sessionID, ids, delivered: false, chain: Promise.resolve() } : undefined;
      if (id) pending.set(id, item);
      for (let attempt = 0; ; attempt++) {
        // "steer" reaches a busy agent before its next model call; "queue" waits for it to finish.
        // The idle hook runs while the execution is still open but about to end, so it queues.
        const steer = !forceQueue && busy.has(sessionID);
        const delivery = steer ? "steer" : "queue";
        try {
          await ctx.session.prompt({ sessionID, text, delivery, ...(id ? { id, metadata } : {}) });
          // Steered into a running turn: taken but not shown until its next step, unless it already
          // was. An idle session, or one whose turn is ending (the idle hook), starts on it at
          // once, so that is not held: "delivered" follows on its own.
          if (steer && item && !item.delivered && pending.get(id) === item) void report(item, "held");
          return;
        } catch (err) {
          if (rejected(err) || attempt >= RETRY_MS.length) {
            if (id) pending.delete(id);
            // Refused for good: the messages go back to queued for the next turn. After the last
            // retry the server may still hold the item, so the messages are reported unknown and
            // never sent again on their own.
            if (rejected(err) && ids.length > 0) await run("Requeue", sessionID, directory, { ids }).done;
            else if (item && !item.delivered) await report(item, "unknown");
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

    // The user's prompt started a turn: Conveno starts a new chain, and what waits for a next turn
    // (held notices) is steered into it.
    const startTurn = async (sessionID) => {
      if (!(await ours(sessionID))) return;
      const out = await run("Start", sessionID, directory).done;
      if (out) await prompt(sessionID, out);
    };

    // Wait in the background for work while the session is idle.
    const listen = async (sessionID, event) => {
      stop(sessionID);
      const current = { ...run(event, sessionID, directory), sessionID };
      listeners.set(sessionID, current);
      const text = await current.done;
      if (listeners.get(sessionID) === current) listeners.delete(sessionID);
      // A wake that raced a new execution is steered into it: its messages were handed over.
      if (text) await prompt(sessionID, text);
    };

    // The agent's last answer in each session: the text parts of its newest assistant message,
    // from session.text.ended. It goes with the end of the turn, as the helper's result.
    const answers = new Map();
    // Sessions with a session.text.ended since their last report, and hooks waiting for one.
    const fresh = new Set();
    const textWaiters = new Map();
    // experimental.idle runs a moment before the turn's last session.text.ended reaches this loop:
    // wait for it, a bounded time, so the answer goes with the end of the turn.
    const waitForText = (sessionID, ms) =>
      fresh.has(sessionID)
        ? Promise.resolve()
        : new Promise((resolve) => {
            const done = () => {
              clearTimeout(timer);
              if (textWaiters.get(sessionID) === done) textWaiters.delete(sessionID);
              resolve();
            };
            const timer = setTimeout(done, ms);
            textWaiters.set(sessionID, done);
          });
    const answerOf = (sessionID, outcome) => {
      fresh.delete(sessionID);
      const a = answers.get(sessionID);
      const text = a ? a.texts.filter((t) => typeof t === "string").join("\\n\\n") : "";
      return { outcome, ...(text ? { finalText: text, turnID: a.messageID } : {}) };
    };

    const onEnd = async (sessionID, event, outcome) => {
      if (!(await ours(sessionID))) return;
      stop(sessionID);
      void retitle(sessionID);
      const now = await run(event, sessionID, directory, answerOf(sessionID, outcome)).done;
      if (now) return prompt(sessionID, now);
      await listen(sessionID, "Listen");
    };

    // Requests waiting on the person (permissions and forms): request id -> { root, child }. The
    // request id is the need's id on Conveno's screen.
    const needs = new Map();
    // Requests answered from Conveno's screen: the daemon already knows their need is over.
    const answered = new Set();
    // Answering a form from a plugin needs OpenCode 2.4.5; older ones show the form as "in-window".
    const canAnswer = {
      permission: typeof ctx.permission?.reply === "function",
      form: typeof ctx.session.form?.reply === "function",
    };

    // The top-level session of this folder that a session (or one of its subagents) belongs to.
    const rootOf = async (sessionID) => {
      try {
        let id = sessionID;
        for (let i = 0; i < 8; i++) {
          const info = await ctx.session.get({ sessionID: id });
          if (!info.parentID) return info.location?.directory === directory ? id : undefined;
          id = info.parentID;
        }
      } catch {
        // Gone already.
      }
      return undefined;
    };

    // Show the request on Conveno's screen. Only a person answers it there; the hook prints the
    // reply when they did, and the plugin hands it to OpenCode.
    const ask = async (kind, sessionID, request) => {
      if (!request?.id || !sessionID || needs.has(request.id)) return;
      const entry = { root: undefined, child: undefined };
      needs.set(request.id, entry);
      const root = await rootOf(sessionID);
      if (needs.get(request.id) !== entry) return;
      if (!root) {
        needs.delete(request.id);
        return;
      }
      entry.root = root;
      const current = run("Ask", root, directory, { kind, request, canAnswer: canAnswer[kind] });
      entry.child = current.child;
      const out = await current.done;
      entry.child = undefined;
      if (!out || needs.get(request.id) !== entry) return;
      let reply;
      try {
        reply = JSON.parse(out);
      } catch {
        return;
      }
      answered.add(request.id);
      try {
        if (kind === "permission" && reply.permission) {
          await ctx.permission.reply({ sessionID, requestID: request.id, ...reply.permission });
        } else if (kind === "form" && reply.form) {
          await ctx.session.form.reply({ sessionID, formID: request.id, answer: reply.form.answer });
        } else {
          answered.delete(request.id);
        }
      } catch {
        // Answered or cancelled in OpenCode meanwhile; that event settles the need.
        answered.delete(request.id);
      }
    };

    // The request was answered in OpenCode, answered by us, or went away.
    const settled = (id, reason) => {
      const entry = needs.get(id);
      if (!entry) return;
      needs.delete(id);
      killTree(entry.child);
      if (answered.delete(id)) return;
      if (entry.root) void run("Settled", entry.root, directory, { needId: id, reason }).done;
    };

    const release = (sessionID) => {
      stop(sessionID);
      busy.delete(sessionID);
      userPrompt.delete(sessionID);
      for (const [id, entry] of needs) if (entry.root === sessionID) settled(id, "cancelled");
      void run("Deleted", sessionID, directory).done;
    };

    const hook = typeof ctx.session.hook === "function" ? ctx.session.hook : undefined;

    // Runs just before the session goes idle. Messages that arrived during the turn are admitted
    // here, so the same execution carries on instead of the session going idle first.
    hook
      ?.call(ctx.session, "experimental.idle", async ({ sessionID }) => {
        if (!(await ours(sessionID))) return;
        await waitForText(sessionID, TEXT_WAIT_MS);
        const now = await run("Idle", sessionID, directory, answerOf(sessionID, "completed")).done;
        if (now) await prompt(sessionID, now, true);
      })
      ?.catch?.(() => {});

    // Every prompt passes here when the server admits it. One without our metadata came from the
    // user (or another client), so its turn starts a new chain. Never wait here: it holds up the prompt.
    hook
      ?.call(ctx.session, "prompt", async ({ sessionID, metadata }) => {
        if (metadata && typeof metadata === "object" && metadata.conveno) return;
        if (busy.has(sessionID)) {
          void startTurn(sessionID);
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
            "session.step.started",
            "session.text.started",
            "session.text.ended",
            "session.inbox.delivered",
            "session.inbox.cancelled",
            "session.deleted",
            "session.archived",
            "session.moved",
            "permission.asked",
            "permission.replied",
            "form.created",
            "form.replied",
            "form.cancelled",
          ],
          signal: controller.signal,
        })) {
          const data = event.data ?? {};
          const { sessionID } = data;
          switch (event.type) {
            case "session.execution.started":
              busy.add(sessionID);
              answers.delete(sessionID);
              fresh.delete(sessionID);
              stop(sessionID);
              if (userPrompt.delete(sessionID)) {
                void startTurn(sessionID);
              }
              break;
            case "session.execution.succeeded":
              busy.delete(sessionID);
              void onEnd(sessionID, "Idle", "completed");
              break;
            case "session.execution.failed":
              busy.delete(sessionID);
              void onEnd(sessionID, "Stopped", "failed");
              break;
            case "session.execution.interrupted":
              busy.delete(sessionID);
              if (data.reason === "user" || data.reason === "inactivity") void onEnd(sessionID, "Stopped", "interrupted");
              break;
            case "session.step.started":
            case "session.text.started":
              // A new step or text part: the text that ended before it is not the last one.
              fresh.delete(sessionID);
              break;
            case "session.text.ended": {
              const a = answers.get(sessionID);
              if (a && a.messageID === data.assistantMessageID) a.texts[data.ordinal ?? a.texts.length] = data.text;
              else answers.set(sessionID, { messageID: data.assistantMessageID, texts: [data.text] });
              fresh.add(sessionID);
              textWaiters.get(sessionID)?.();
              break;
            }
            case "session.inbox.delivered": {
              const item = pending.get(data.inboxID);
              if (!item) break;
              pending.delete(data.inboxID);
              item.delivered = true;
              void report(item, "delivered");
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
            case "permission.asked":
              void ask("permission", sessionID, data);
              break;
            case "permission.replied":
              settled(data.requestID, "answered_elsewhere");
              break;
            case "form.created":
              void ask("form", data.form?.sessionID, data.form);
              break;
            case "form.replied":
              settled(data.id, "answered_elsewhere");
              break;
            case "form.cancelled":
              settled(data.id, "cancelled");
              break;
            case "session.moved":
              if (data.location?.directory === directory) {
                if (!busy.has(sessionID)) {
                  void ours(sessionID).then((mine) => mine && !busy.has(sessionID) && listen(sessionID, "Rearm"));
                }
              } else if (listeners.has(sessionID) || busy.has(sessionID)) {
                release(sessionID);
              }
              break;
          }
        }
      } catch {
        // The subscription ended with the plugin.
      }
    })();

    // After a server restart or a reload of this file nothing else arms the idle wake: look at the
    // newest top-level sessions of this folder. Only a session a window holds is armed (Rearm never
    // moves a window to a conversation), so a window on its home screen is left to its own listener
    // in the terminal plugin, and a session a window opens later is picked up when it holds it.
    void (async () => {
      try {
        const page = await ctx.session.list({
          directory,
          parentID: null,
          archived: false,
          order: "desc",
          limit: REARM_SESSIONS,
        });
        for (const info of page?.data ?? []) {
          if (!info || info.parentID || info.location?.directory !== directory) continue;
          // Requests that were already waiting go back on Conveno's screen.
          const listed = (r) => (Array.isArray(r) ? r : Array.isArray(r?.data) ? r.data : []);
          try {
            for (const req of listed(await ctx.permission.list({ sessionID: info.id }))) {
              void ask("permission", info.id, req);
            }
            if (typeof ctx.session.form?.list === "function") {
              for (const form of listed(await ctx.session.form.list({ sessionID: info.id }))) {
                void ask("form", info.id, form);
              }
            }
          } catch {
            // Nothing waiting.
          }
          const t = info.time ?? {};
          if (t.busy !== undefined && (t.idle === undefined || t.busy > t.idle)) continue;
          if (controller.signal.aborted || listeners.has(info.id) || busy.has(info.id)) continue;
          void listen(info.id, "Rearm");
        }
      } catch {
        // Nothing to arm.
      }
    })();

    return () => {
      controller.abort();
      stop();
      // A reloaded plugin shows the requests again with the same ids.
      for (const entry of needs.values()) killTree(entry.child);
    };
  },
};
`;
}

/**
 * The terminal part of the plugin, `<config dir>/plugins/conveno/tui.js` (OpenCode 2.4.5 or newer).
 * OpenCode runs it inside every terminal window it opens, from the home screen on, with the same
 * `client` the window uses. The server plugin cannot do this: it lives in the shared background
 * service, which does not know which window is on its home screen, and OpenCode 2 has no route
 * for another program to start a session in a window.
 *
 * It makes one session of Conveno for the window (`session.window`, keyed by the window's process
 * id, so two windows in one folder stay apart), reports the conversation the window shows, and,
 * while the window shows the home screen, waits for messages (`Listen`). When some come it waits
 * until nobody has typed for two seconds, creates a session with the window's model and the
 * `build` agent, shows it (`ui.router.navigate`) and sends the messages as its first prompt, with
 * the same id and metadata as the server plugin. The home screen's draft stays where it was. After
 * that the server plugin carries the conversation on. Plain JavaScript, no imports beyond Node
 * built-ins.
 */
export function tuiPluginSource(command: readonly string[]): string {
  return `${PLUGIN_MARKER}
// Conveno plugin for OpenCode 2, terminal part. Written by \`conveno setup\`; \`conveno uninstall\` removes it.
// It starts a session when Conveno has a message for a window that is on its home screen. See https://conveno.dev.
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

// A message waits this long after the last key, so a person who is typing is not pulled away.
const QUIET_MS = 2000;
// How often the route is looked at, and how often the daemon is told where this window is.
const WATCH_MS = 500;
const BEAT_MS = 45000;
// A listener that ended without a message (the daemon was away) is started again after this long.
const REARM_MS = [2000, 5000, 15000, 30000];

export default {
  id: "conveno",
  setup(ctx) {
    // Never let a problem here reach the window.
    try {
      return start(ctx);
    } catch {
      return undefined;
    }
  },
};

function start(ctx) {
  const directory = ctx.location?.directory ?? ctx.data?.location?.default?.()?.directory;
  if (!directory || !ctx.ui?.router || !ctx.client?.session) return undefined;
  // This window. The server plugin and the MCP server are shared by every window of the folder.
  const tuiPid = process.pid;
  let closed = false;
  let lastKey = 0;
  let listener;
  let waking = false;
  let rearms = 0;
  let rearmTimer;
  let notBefore = 0;
  let seen;

  const route = () => {
    try {
      return ctx.ui.router.current();
    } catch {
      return undefined;
    }
  };
  const home = () => route()?.type === "home";
  // The top-level session the window shows (a subagent's view counts as its parent).
  const shown = () => {
    const r = route();
    if (r?.type !== "session") return undefined;
    try {
      return ctx.data.session.root(r.sessionID) ?? r.sessionID;
    } catch {
      return r.sessionID;
    }
  };

  const typed = () => {
    lastKey = Date.now();
  };
  try {
    ctx.renderer?.keyInput?.on?.("keypress", typed);
  } catch {
    // Without key times a wake goes ahead at once.
  }

  // Tell the daemon which session this window holds: its home screen, or the conversation it shows.
  const report = () => run("Window", shown(), directory, { tuiPid }).done;

  const stop = () => {
    if (!listener) return;
    killTree(listener.child);
    listener = undefined;
  };

  // Waiting messages for this window while it shows the home screen.
  const arm = () => {
    if (closed || waking || listener || !home() || Date.now() < notBefore) return;
    const current = run("Listen", undefined, directory, { tuiPid });
    const since = Date.now();
    listener = current;
    void current.done.then(async (out) => {
      const stopped = listener !== current;
      if (!stopped) listener = undefined;
      if (closed) return;
      if (out) {
        rearms = 0;
        await wake(out);
        return;
      }
      if (stopped) return;
      // No message: another listener took over, or the daemon is away. Start again, slowly.
      if (Date.now() - since > 60000) rearms = 0;
      if (home()) {
        const wait = REARM_MS[Math.min(rearms++, REARM_MS.length - 1)];
        notBefore = Date.now() + wait;
        clearTimeout(rearmTimer);
        rearmTimer = setTimeout(arm, wait);
      }
    });
  };

  // Messages came for the home screen: open a session for them, show it, and send them.
  const wake = async (out) => {
    const { ids, text } = split(out);
    if (!text) return arm();
    waking = true;
    try {
      // Wait for a quiet keyboard; if the window moved on meanwhile, the session's own plugin
      // delivers them.
      while (!closed && home() && Date.now() - lastKey < QUIET_MS) await sleep(250);
      if (closed) return;
      if (!home()) {
        if (ids.length > 0) await run("Requeue", undefined, directory, { tuiPid, ids }).done;
        return;
      }
      let sessionID;
      try {
        const m = ctx.ui.model?.current?.();
        const made = await ctx.client.session.create({
          location: { directory },
          agent: "build",
          ...(m
            ? { model: { id: m.modelID, providerID: m.providerID, ...(m.variant ? { variant: m.variant } : {}) } }
            : {}),
        });
        sessionID = (made?.data ?? made)?.id;
      } catch {
        sessionID = undefined;
      }
      if (!sessionID) {
        if (ids.length > 0) await run("Requeue", undefined, directory, { tuiPid, ids }).done;
        return;
      }
      // The daemon learns the conversation before it starts, then the window shows it.
      await run("Window", sessionID, directory, { tuiPid }).done;
      seen = sessionID;
      ctx.ui.router.navigate({ type: "session", sessionID });
      await send(sessionID, ids, text);
    } finally {
      waking = false;
      arm();
    }
  };

  const send = async (sessionID, ids, text) => {
    const id = ids.length > 0 ? inboxID(sessionID, ids) : undefined;
    const metadata = ids.length > 0 ? { conveno: { ids } } : undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        // A new session is idle, so the prompt starts a turn at once.
        await ctx.client.session.prompt({ sessionID, text, delivery: "queue", ...(id ? { id, metadata } : {}) });
        if (ids.length > 0) await run("Report", sessionID, directory, { tuiPid, ids, state: "delivered" }).done;
        return;
      } catch (err) {
        if (rejected(err) || attempt >= RETRY_MS.length) {
          if (ids.length > 0) {
            if (rejected(err)) await run("Requeue", sessionID, directory, { tuiPid, ids }).done;
            else await run("Report", sessionID, directory, { tuiPid, ids, state: "unknown" }).done;
          }
          return;
        }
        await sleep(RETRY_MS[attempt]);
      }
    }
  };

  // The route has no change event: look at it, report a change, and keep the home listener on
  // exactly while the window shows the home screen.
  const look = () => {
    if (closed) return;
    const now = shown() ?? (home() ? "home" : "other");
    if (now !== seen) {
      seen = now;
      void report();
    }
    if (home()) arm();
    else if (listener) stop();
  };
  const watch = setInterval(look, WATCH_MS);
  const beat = setInterval(() => void report(), BEAT_MS);
  void report().then(look);

  return () => {
    closed = true;
    clearInterval(watch);
    clearInterval(beat);
    clearTimeout(rearmTimer);
    try {
      ctx.renderer?.keyInput?.off?.("keypress", typed);
    } catch {
      // Gone with the window.
    }
    stop();
  };
}
`;
}
