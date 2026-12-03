// A small ACP agent for tests, built on the official SDK. It makes no model calls. What it does is
// read from the prompt text:
//   SLOW:<ms>            wait that long before answering (session/cancel ends the wait)
//   TOOL:<kind>:<title>  report a tool call and ask session/request_permission for it
//   AFTER:<kind>:<title> report one more tool call after the permission answer
//   CRASH              exit with code 3 in the middle of the turn
//   AUTHFAIL, FAIL       refuse the prompt, as an agent that is not signed in or is rate limited would
// With FAKE_AGENT_FAIL_NEW set, session/new fails as an agent that is not signed in would.
// Every turn answers with an agent message "echo: <first line of the prompt>". With FAKE_AGENT_LOG
// set, each request it receives is appended to that file as one JSON line, and so is each agent
// message it sends (method `said`).
import { appendFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

const logPath = process.env.FAKE_AGENT_LOG;
const record = (method, params) => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify({ method, params })}\n`);
};

let current; // { cancel(): void } for the prompt being answered
let n = 0;

const app = agent({ name: "fake-agent" })
  .onRequest(methods.agent.initialize, ({ params }) => {
    record("initialize", params);
    record("env", { acpWorker: process.env.CONVENO_ACP_WORKER ?? null });
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {},
      agentInfo: { name: "fake-agent", version: "1.2.3" },
    };
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    record("session/new", params);
    if (process.env.FAKE_AGENT_FAIL_NEW) throw new Error("Authentication required");
    n += 1;
    const modes = process.env.FAKE_AGENT_MODES;
    const configModes = process.env.FAKE_AGENT_CONFIG_MODES;
    return {
      sessionId: `fake-${n}`,
      ...(process.env.FAKE_AGENT_MODEL_OPTIONS
        ? { configOptions: JSON.parse(process.env.FAKE_AGENT_MODEL_OPTIONS) }
        : {}),
      ...(configModes
        ? {
            configOptions: [
              {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: "build",
                options: configModes.split(",").map((value) => ({ value, name: value })),
              },
            ],
          }
        : {}),
      ...(modes
        ? {
            modes: {
              currentModeId: "default",
              availableModes: modes.split(",").map((id) => ({ id, name: id })),
            },
          }
        : {}),
    };
  })
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    record("session/set_mode", params);
    return {};
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    record("session/set_config_option", params);
    return { configOptions: [] };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    record("session/cancel", params);
    current?.cancel();
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    record("session/prompt", params);
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("\n");
    const say = (t) => {
      record("said", { text: t });
      return client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } },
      });
    };

    let cancelled = false;
    let wake = () => undefined;
    current = {
      cancel: () => {
        cancelled = true;
        wake();
      },
    };

    if (text.includes("AUTHFAIL")) throw new Error("Authentication required");
    if (text.includes("FAIL:")) throw new Error(`Rate limited ${text.split("FAIL:")[1]?.trim()}`);

    if (text.includes("CRASH")) {
      setTimeout(() => process.exit(3), 20);
      await new Promise(() => undefined);
    }

    const slow = /SLOW:(\d+)/.exec(text);
    if (slow) {
      await new Promise((r) => {
        const t = setTimeout(r, Number(slow[1]));
        wake = () => {
          clearTimeout(t);
          r(undefined);
        };
      });
      if (cancelled) return { stopReason: "cancelled" };
    }

    const tool = /TOOL:([a-z_]+):([^\n]+)/.exec(text);
    if (tool) {
      const toolCallId = `call-${Date.now()}`;
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId,
          title: tool[2].trim(),
          kind: tool[1],
          status: "pending",
        },
      });
      const res = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId },
        options: [
          { optionId: "yes", name: "Allow once", kind: "allow_once" },
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      });
      const picked = res.outcome.outcome === "selected" ? res.outcome.optionId : "cancelled";
      await say(`permission ${picked}. `);
    }

    // AFTER:<kind>:<title> reports one more tool call once the permission answer is in.
    const after = /AFTER:([a-z_]+):([^\n]+)/.exec(text);
    if (after) {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: `after-${Date.now()}`,
          title: after[2].trim(),
          kind: after[1],
          status: "pending",
        },
      });
    }

    await say(`echo: ${text.split("\n")[0]}`);
    current = undefined;
    return { stopReason: cancelled ? "cancelled" : "end_turn" };
  });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
