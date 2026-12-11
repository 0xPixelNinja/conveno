// A small ACP agent for tests, built on the official SDK. It makes no model calls. What it does is
// read from the prompt text:
//   SLOW:<ms>            wait that long before answering (session/cancel ends the wait)
//   TOOL:<kind>:<title>  report a tool call and ask session/request_permission for it
//   MCPTOOL:<server>:<tool>  ask session/request_permission for an MCP tool call as Antigravity
//                        1.5.26 does: title "MCP Tool <tool>", kind execute, the server in rawInput
//   ELICIT:<json>        ask elicitation/create: {"message": "...", "properties": {...}}; the reply is said
//   AFTER:<kind>:<title> report one more tool call after the permission answer
//   STOP:<reason>        end the turn with that stopReason (refusal, max_tokens, ...)
//   LONG:<anything>      with FAKE_AGENT_LONG=<n>, also say n characters
//   CRASH              exit with code 3 in the middle of the turn
//   AUTHFAIL, FAIL       refuse the prompt, as an agent that is not signed in or is rate limited would
// With FAKE_AGENT_MODELS set (e.g. "default,opus,sonnet"), session/new offers a model config option
// (current: the first), and an effort option (low,high; "max" is added while the model is opus).
// With FAKE_AGENT_SET_FAIL set, session/set_config_option fails.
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
const picked = { model: undefined, effort: undefined };

const modelOptions = () => {
  const models = process.env.FAKE_AGENT_MODELS;
  if (!models) return [];
  const values = models.split(",");
  const model = picked.model ?? values[0];
  const efforts = model === "opus" ? ["low", "high", "max"] : ["low", "high"];
  const effort = efforts.includes(picked.effort) ? picked.effort : "low";
  const opt = (id, name, category, current, vals) => ({
    id,
    name,
    category,
    type: "select",
    currentValue: current,
    options: vals.map((value) => ({ value, name: value })),
  });
  return [
    opt("model", "Model", "model", model, values),
    opt("effort", "Effort", "thought_level", effort, efforts),
  ];
};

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
    const extra = modelOptions();
    return {
      sessionId: `fake-${n}`,
      ...(process.env.FAKE_AGENT_MODEL_OPTIONS
        ? { configOptions: JSON.parse(process.env.FAKE_AGENT_MODEL_OPTIONS) }
        : extra.length > 0
          ? { configOptions: extra }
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
    if (process.env.FAKE_AGENT_SET_FAIL) throw new Error("cannot set that");
    if (params.configId === "model" || params.configId === "effort") {
      picked[params.configId] = params.value;
      return { configOptions: modelOptions() };
    }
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
    if (tool && text.includes("NARRATE")) await say("narration. ");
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

    const mcpTool = /MCPTOOL:([a-z_]+):([a-z_]+)/.exec(text);
    if (mcpTool) {
      const res = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: `mcp-${Date.now()}`,
          title: `MCP Tool ${mcpTool[2]}`,
          kind: "execute",
          status: "pending",
          rawInput: { Arguments: {}, ServerName: mcpTool[1], ToolName: mcpTool[2] },
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      const picked = res.outcome.outcome === "selected" ? res.outcome.optionId : "cancelled";
      await say(`permission ${picked}. `);
    }

    const elicit = /ELICIT:(\{[^\n]+\})/.exec(text);
    if (elicit) {
      const q = JSON.parse(elicit[1]);
      const res = await client.request(methods.client.elicitation.create, {
        sessionId: params.sessionId,
        mode: "form",
        message: q.message,
        requestedSchema: { type: "object", properties: q.properties },
      });
      await say(`elicit ${JSON.stringify(res)}. `);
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

    if (process.env.FAKE_AGENT_LONG && text.includes("LONG:")) {
      await say("x".repeat(Number(process.env.FAKE_AGENT_LONG)));
    }
    // A first task arrives framed ("...\nTask:\n<task>"); echo the task itself.
    const task = text.includes("\nTask:\n") ? text.split("\nTask:\n")[1] : text;
    await say(`echo: ${task.split("\n")[0]}`);
    current = undefined;
    const stop = /STOP:([a-z_]+)/.exec(text);
    return { stopReason: cancelled ? "cancelled" : (stop?.[1] ?? "end_turn") };
  });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
