import { PLUGIN_MARKER_PREFIX, runHelper } from "./plugin.js";

/**
 * The OpenCode 2.x plugin Conveno installs as `<config dir>/plugins/conveno.js`, the same path as
 * the 1.x one. OpenCode 2.x loads every `.js` and `.ts` file in the global `plugins/` folder
 * (https://opencode.ai/docs/plugins/, "Discover"; `packages/core/src/plugin/module.ts` at tag
 * v2.4.3 accepts a standalone file whose default export is `{ id, setup }`, the object
 * `Plugin.define` returns, so the file needs no import of `@opencode/plugin`).
 *
 * The plugin runs inside the OpenCode server process, which is also the parent of the MCP server
 * it starts, so `conveno hook opencode <event>` finds the session by host process like every other
 * hook. It does no Conveno work itself:
 *
 * - Just before a session goes idle (`experimental.idle`, `packages/plugin/src/promise/session.ts`
 *   at v2.4.3) it runs `Idle` and admits waiting messages into the same execution. Every prompt
 *   uses `delivery: "queue"`, so it never cuts into a running turn.
 * - The session title follows the Conveno name (`ctx.session.update`).
 * - When an execution of a top-level session in this plugin's directory ends
 *   (`session.execution.succeeded`) it runs `Idle`. With messages waiting, that prints
 *   the continuation prompt, and the plugin sends it with `ctx.session.prompt`
 *   (`POST /api/session/{id}/prompt`).
 * - After a failed or interrupted execution it runs `Stopped`, which records the end without
 *   continuing. An execution that a newer one superseded, or that a shutdown cut off, does nothing.
 * - Then it starts `Listen`, which waits in the background and prints a prompt when work arrives
 *   while the session is idle; the plugin sends that the same way.
 * - `session.execution.started`, a newer listener, or unloading the plugin stops the listener.
 *
 * - When a session is deleted (`session.deleted`) it runs `Deleted`, which releases the Conveno
 *   session so it goes offline at once instead of waiting for the MCP server to lapse it.
 *
 * A prompt sent while the session is busy (between `session.execution.started` and the end event)
 * uses `delivery: "steer"`, which reaches the agent before its next model call
 * (`packages/schema/src/session-inbox.ts` at v2.4.3); an idle session gets `"queue"`.
 *
 * `session.idle` (deprecated) and `session.status` are not used: 2.4.3 does not deliver them to
 * plugins (README, "Events"); the durable `session.execution.*` events replace them. Of the APIs
 * used here, `experimental.idle`, `delivery` and the execution events are feature-detected at run
 * time; the first 2.x release that has all three is UNVERIFIED.
 */

/** First line of the 2.x plugin. */
export const PLUGIN_MARKER_V2 = `${PLUGIN_MARKER_PREFIX} 2`;

/** The plugin source with the conveno command baked in. Plain JavaScript, no imports beyond Node built-ins. */
export function pluginSourceV2(command: readonly string[]): string {
  return `${PLUGIN_MARKER_V2}
// Conveno plugin for OpenCode 2.x. Written by \`conveno init\`; \`conveno uninstall\` removes it.
// It hands Conveno messages to an idle session. See https://conveno.dev.
${runHelper(command)}

export default {
  id: "conveno",
  setup(ctx) {
    const controller = new AbortController();
    let listener;
    // Sessions with a running execution, from the execution events.
    const busy = new Set();

    const stop = () => {
      if (!listener) return;
      listener.child.kill();
      listener = undefined;
    };

    const prompt = async (sessionID, out, forceQueue) => {
      const { ids, text } = split(out);
      // "steer" reaches a busy agent before its next model call; "queue" waits for it to finish.
      // The idle hook runs while the execution is still open but about to end, so it queues.
      const delivery = !forceQueue && busy.has(sessionID) ? "steer" : "queue";
      try {
        try {
          await ctx.session.prompt({ sessionID, text, delivery });
        } catch (err) {
          // A server that does not know \`delivery\` rejects it; send without it (the server's default).
          if (!/delivery/i.test(String(err?.message ?? err))) throw err;
          await ctx.session.prompt({ sessionID, text });
        }
      } catch {
        // The session is gone or busy again: hand the messages back so the next turn gets them.
        if (ids.length > 0) await run("Requeue", sessionID, ctx.location.directory, { ids }).done;
      }
    };

    // The server sends every plugin the events of every location it serves. Only top-level
    // sessions of this plugin's own directory are ours.
    const ours = async (sessionID) => {
      try {
        const info = await ctx.session.get({ sessionID });
        return !info.parentID && info.location.directory === ctx.location.directory;
      } catch {
        return false;
      }
    };

    // The session title follows the Conveno name; it is cosmetic, so failures are ignored.
    const titles = new Map();
    const retitle = async (sessionID) => {
      try {
        const name = await run("Title", sessionID, ctx.location.directory).done;
        if (!name || titles.get(sessionID) === name) return;
        await ctx.session.update({ sessionID, title: name });
        titles.set(sessionID, name);
      } catch {
        // Ignored.
      }
    };

    // Runs just before the session goes idle. Messages that arrived during the turn are admitted
    // here, so the same execution carries on instead of the session going idle first.
    if (typeof ctx.session.hook === "function") {
      void ctx.session
        .hook("experimental.idle", async ({ sessionID }) => {
          if (!(await ours(sessionID))) return;
          const now = await run("Idle", sessionID, ctx.location.directory).done;
          if (now) await prompt(sessionID, now, true);
        })
        .catch(() => {});
    }

    const onEnd = async (sessionID, event) => {
      if (!(await ours(sessionID))) return;
      stop();
      void retitle(sessionID);
      const now = await run(event, sessionID, ctx.location.directory).done;
      if (now) return prompt(sessionID, now);
      const current = { ...run("Listen", sessionID, ctx.location.directory), sessionID };
      listener = current;
      const text = await current.done;
      if (listener === current) listener = undefined;
      if (text) await prompt(sessionID, text);
    };

    void (async () => {
      try {
        if (typeof ctx.event?.subscribe !== "function") return;
        for await (const event of ctx.event.subscribe({
          types: [
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.deleted",
          ],
          signal: controller.signal,
        })) {
          const { sessionID } = event.data;
          if (event.type === "session.execution.started") busy.add(sessionID);
          else busy.delete(sessionID);
          if (event.type === "session.deleted") {
            // The session is gone: release its Conveno session so it goes offline now.
            if (sessionID === listener?.sessionID) stop();
            void run("Deleted", sessionID, ctx.location.directory).done;
          } else if (event.type === "session.execution.started") {
            if (sessionID === listener?.sessionID) stop();
          } else if (event.type === "session.execution.succeeded") {
            void onEnd(sessionID, "Idle");
          } else if (
            event.type === "session.execution.failed" ||
            (event.type === "session.execution.interrupted" &&
              (event.data.reason === "user" || event.data.reason === "inactivity"))
          ) {
            void onEnd(sessionID, "Stopped");
          }
        }
      } catch {
        // The subscription ended with the plugin.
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
