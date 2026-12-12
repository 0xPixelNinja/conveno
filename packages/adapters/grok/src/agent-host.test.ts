import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AGENT_HOST_MIN_VERSION,
  AgentHostError,
  agentHostSupported,
  call,
  hostAnswer,
  lastAnswer,
  leasePath,
  readLease,
  sendMessage,
  sessionState,
  sessionStatus,
  turnEndOf,
  turnError,
} from "./agent-host.js";

const SID = "7e57295b-4def-4f92-9496-7e73d9fd77c9";

describe("agentHostSupported", () => {
  it("accepts Grok 2 from the minimum version", () => {
    expect(AGENT_HOST_MIN_VERSION).toBe("2.0.15");
    for (const v of ["2.0.15", "2.0.16", "2.1.0", "2.10.0", "2.0.15-beta.1", "2.0.15 "]) {
      expect(agentHostSupported(v), v).toBe(true);
    }
  });
  it("refuses Grok 1, an older Grok 2, another major and anything unreadable", () => {
    for (const v of ["1.0.106", "2.0.14", "2.0.0", "3.0.0", "", "grok", "2.0"]) {
      expect(agentHostSupported(v), v).toBe(false);
    }
    expect(agentHostSupported(undefined)).toBe(false);
  });
});

describe("readLease", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "grok-lease-"));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));
  const put = async (id: string, text: string) => {
    await mkdir(join(home, "agent-host", "session-leases"), { recursive: true });
    await writeFile(leasePath(home, id), text);
  };

  it("reads the window pid, the socket and the host pid", async () => {
    await put(
      SID,
      "1529336\n/tmp/gh/agent-host/daemon-1529336.sock\n1529439\n100337339\nce8f30c1\n",
    );
    expect(await readLease(home, SID)).toEqual({
      windowPid: 1529336,
      socket: "/tmp/gh/agent-host/daemon-1529336.sock",
      hostPid: 1529439,
    });
  });
  it("a Windows lease that names a pipe is read", async () => {
    const named = join(home, "agent-host", "daemon-4242.sock");
    await put(SID, `4242\n${named}\n4300\n`);
    await writeFile(named, "grok-agent-host-0123abcd 51234");
    expect(await readLease(home, SID)).toEqual({
      windowPid: 4242,
      socket: "\\\\.\\pipe\\grok-agent-host-0123abcd",
      hostPid: 4300,
    });
  });
  it("is undefined without a file, with a file of another shape or with an unsafe id", async () => {
    expect(await readLease(home, SID)).toBeUndefined();
    await put(SID, "not a pid\n/x.sock\n");
    expect(await readLease(home, SID)).toBeUndefined();
    await put(SID, "12\nrelative.sock\n");
    expect(await readLease(home, SID)).toBeUndefined();
    await put(SID, "12\n\\\\.\\pipe\\agent-host\n");
    expect(await readLease(home, SID)).toBeUndefined();
    await put(SID, "12\n/tmp/a\u0001b.sock\n");
    expect(await readLease(home, SID)).toBeUndefined();
    await put(SID, "12\nC:\\Users\\x\\.grok\\agent-host\\daemon-12.sock\n");
    expect(await readLease(home, SID)).toBeUndefined();
    expect(await readLease(home, "../x")).toBeUndefined();
    expect(await readLease(home, "-x")).toBeUndefined();
  });
});

// A Unix socket server speaking HTTP/2 like the agent host. Not on Windows.
describe.skipIf(process.platform === "win32")("calls over the host's socket", () => {
  let dir: string;
  let socket: string;
  let server: http2.Http2Server;
  let seen: { path: string; type: string | undefined; body: unknown }[];
  let reply: (path: string) => {
    status: number;
    body: string;
    delayMs?: number;
    frames?: unknown[];
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "grok-ah-"));
    socket = join(dir, "d.sock");
    seen = [];
    reply = () => ({ status: 200, body: "{}" });
    server = http2.createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const type = req.headers["content-type"];
        // A streaming call's body is one envelope: a flag byte and a length, then the JSON.
        const json = type === "application/connect+json" ? raw.slice(5) : raw;
        seen.push({ path: req.url ?? "", type, body: json === "" ? undefined : JSON.parse(json) });
        const r = reply(req.url ?? "");
        if (r.frames) {
          const frame = (flags: number, v: unknown) => {
            const b = Buffer.from(JSON.stringify(v));
            const head = Buffer.alloc(5);
            head[0] = flags;
            head.writeUInt32BE(b.length, 1);
            return Buffer.concat([head, b]);
          };
          res.writeHead(200, { "content-type": "application/connect+json" });
          for (const f of r.frames) res.write(frame(0, f));
          // The host's attach stays open for new events: never end it here.
          return;
        }
        setTimeout(() => {
          res.writeHead(r.status, { "content-type": "application/json" });
          res.end(r.body);
        }, r.delayMs ?? 0);
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  it("sends a message as Connect JSON and returns the turn id", async () => {
    reply = () => ({
      status: 200,
      body: '{"turnId":"f039","deliveredAs":"AGENT_HOST_SEND_DELIVERY_QUEUE"}',
    });
    expect(await sendMessage(socket, SID, 'say "hi"\nnow')).toEqual({
      turnId: "f039",
      deliveredAs: "AGENT_HOST_SEND_DELIVERY_QUEUE",
    });
    // The host names no model for the session and lists none: the message goes without one.
    expect(seen.at(-1)).toEqual({
      path: "/agent.v1.AgentHostService/SendMessage",
      type: "application/json",
      body: { sessionId: SID, text: 'say "hi"\nnow' },
    });
  });

  it("a woken turn uses the session's model", async () => {
    const requestedModel = {
      modelId: "grok-4.7",
      parameters: [{ id: "reasoning_effort", value: "medium" }],
    };
    reply = (path) =>
      path.endsWith("/ListSessions")
        ? {
            status: 200,
            body: JSON.stringify({
              sessions: [{ sessionId: SID, modelId: "grok-4.7", requestedModel }],
            }),
          }
        : { status: 200, body: '{"turnId":"t1"}' };
    await sendMessage(socket, SID, "hi");
    expect(seen.map((s) => s.path.split("/").pop())).toEqual(["ListSessions", "SendMessage"]);
    expect(seen[1]?.body).toMatchObject({ sessionId: SID, modelId: "grok-4.7", requestedModel });
    expect(seen[1]?.body).not.toHaveProperty("clientInstanceId");
  });

  it("a woken turn in a fresh Grok window uses the window's model", async () => {
    reply = (path) => {
      if (path.endsWith("/ListSessions")) {
        return { status: 200, body: JSON.stringify({ sessions: [{ sessionId: SID }] }) };
      }
      if (path.endsWith("/ListModels")) {
        return {
          status: 200,
          body: JSON.stringify({
            models: [{ modelId: "default" }, { modelId: "grok-4.7" }],
            defaultModelId: "grok-4.7",
          }),
        };
      }
      return { status: 200, body: '{"turnId":"t1"}' };
    };
    await sendMessage(socket, SID, "hi");
    expect(seen.map((s) => s.path.split("/").pop())).toEqual([
      "ListSessions",
      "ListModels",
      "SendMessage",
    ]);
    expect(seen[2]?.body).toEqual({ sessionId: SID, text: "hi", modelId: "grok-4.7" });
  });

  it("maps the host's session status to idle, busy or missing", async () => {
    const row = (status: string) =>
      JSON.stringify({
        sessions: [
          { sessionId: "other", status: "X" },
          { sessionId: SID, status },
        ],
      });
    reply = () => ({ status: 200, body: row("AGENT_HOST_SESSION_STATUS_IDLE") });
    expect(await sessionStatus(socket, SID)).toBe("idle");
    reply = () => ({ status: 200, body: row("AGENT_HOST_SESSION_STATUS_RUNNING") });
    expect(await sessionStatus(socket, SID)).toBe("busy");
    reply = () => ({ status: 200, body: row("AGENT_HOST_SESSION_STATUS_AWAITING_INPUT") });
    expect(await sessionStatus(socket, SID)).toBe("busy");
    reply = () => ({ status: 200, body: "{}" });
    expect(await sessionStatus(socket, SID)).toBe("missing");
    expect(seen.at(-1)?.body).toEqual({ allWorkspaces: true, sessionId: SID });
  });

  it("says how the last turn ended", async () => {
    const row = (extra: Record<string, unknown>) =>
      JSON.stringify({
        sessions: [{ sessionId: SID, status: "AGENT_HOST_SESSION_STATUS_IDLE", ...extra }],
      });
    reply = () => ({ status: 200, body: row({}) });
    expect(await sessionState(socket, SID)).toEqual({ status: "idle" });
    reply = () => ({
      status: 200,
      body: row({ lastTurnOutcome: "AGENT_HOST_TURN_OUTCOME_COMPLETED" }),
    });
    expect(await sessionState(socket, SID)).toEqual({ status: "idle", lastTurn: "completed" });
    reply = () => ({ status: 200, body: "{}" });
    expect(await sessionState(socket, SID)).toEqual({ status: "missing" });
  });

  it("maps the host's turn outcome and stop reason, names or numbers", () => {
    const o = (lastTurnOutcome?: unknown, lastTurnStopReason?: unknown) =>
      turnEndOf({ lastTurnOutcome, lastTurnStopReason });
    expect(o("AGENT_HOST_TURN_OUTCOME_COMPLETED")).toBe("completed");
    expect(o("AGENT_HOST_TURN_OUTCOME_INTERRUPTED")).toBe("interrupted");
    expect(o("AGENT_HOST_TURN_OUTCOME_FAILED")).toBe("failed");
    expect(o(1)).toBe("completed");
    expect(o(2)).toBe("interrupted");
    expect(o(3)).toBe("failed");
    // A quit of the client is a cancel; a limit or a refusal says so, whatever the outcome.
    expect(o("AGENT_HOST_TURN_OUTCOME_COMPLETED", "AGENT_HOST_TURN_STOP_REASON_CLIENT_QUIT")).toBe(
      "interrupted",
    );
    expect(o("AGENT_HOST_TURN_OUTCOME_COMPLETED", "AGENT_HOST_TURN_STOP_REASON_MAX_TOKENS")).toBe(
      "max_tokens",
    );
    expect(o("AGENT_HOST_TURN_OUTCOME_FAILED", "AGENT_HOST_TURN_STOP_REASON_REFUSAL")).toBe(
      "refused",
    );
    expect(
      o("AGENT_HOST_TURN_OUTCOME_COMPLETED", "AGENT_HOST_TURN_STOP_REASON_MAX_STEPS_REACHED"),
    ).toBe("completed");
    expect(o()).toBeUndefined();
    expect(o("AGENT_HOST_TURN_OUTCOME_UNSPECIFIED")).toBeUndefined();
  });

  describe("hostAnswer", () => {
    // Protobuf by hand: length-delimited fields and a 32-byte blob id, as the host stores a turn.
    const ld = (n: number, b: Buffer | string) => {
      const body = typeof b === "string" ? Buffer.from(b) : b;
      const len: number[] = [];
      for (let l = body.length; ; l >>= 7) {
        len.push((l & 127) | (l > 127 ? 128 : 0));
        if (l <= 127) break;
      }
      return Buffer.concat([Buffer.from([(n << 3) | 2, ...len]), body]);
    };
    const id = (n: number) => Buffer.alloc(32, n);
    const blobs = new Map<string, Buffer>();
    const put = (n: number, data: Buffer): Buffer => {
      blobs.set(id(n).toString("base64"), data);
      return id(n);
    };
    /** A turn: its prompt and steps (text 1, tool call 2, thinking 3), stored under ids from `base`. */
    const turn = (base: number, prompt: string, steps: [1 | 2 | 3, string][]): Buffer => {
      const refs = steps.map(([kind, text], i) =>
        put(base + 1 + i, ld(kind, kind === 2 ? ld(1, ld(1, text)) : ld(1, text))),
      );
      const inner = Buffer.concat([
        ld(1, put(base, ld(1, prompt))),
        ...refs.map((r) => ld(2, r)),
        ld(3, "turn-id"),
      ]);
      return put(base + 50, ld(1, inner));
    };
    beforeEach(() => blobs.clear());
    const host = (turns: Buffer[]) => {
      reply = (path) =>
        path.endsWith("/ReadSession")
          ? {
              status: 200,
              body: JSON.stringify({
                checkpoint: {
                  conversationState: { turns: turns.map((t) => t.toString("base64")) },
                },
              }),
            }
          : {
              status: 200,
              body: JSON.stringify({
                blobs: [...blobs]
                  .filter(([k]) =>
                    (
                      (seen.at(-1)?.body ?? { blobIds: [] }) as { blobIds: string[] }
                    ).blobIds.includes(k),
                  )
                  .map(([blobId, data]) => ({ blobId, data: data.toString("base64") })),
              }),
            };
    };

    it("is the last text step of the turn, not its thinking or tool calls", async () => {
      const t = turn(1, "<user_query>[conveno] say PINEAPPLE</user_query>", [
        [3, "Another session wants a word."],
        [2, "echo"],
        [1, "Done: PINEAPPLE"],
        [3, "Ok."],
      ]);
      host([t]);
      expect(await hostAnswer(socket, SID)).toBe("Done: PINEAPPLE");
    });

    it("answers the prompt Conveno sent, even when the person's turn came after it", async () => {
      const first = turn(1, "[conveno] task: say MANGO", [[1, "MANGO"]]);
      const second = turn(70, "reply with just DONE", [[1, "DONE"]]);
      host([first, second]);
      expect(await hostAnswer(socket, SID)).toBe("DONE");
      expect(await hostAnswer(socket, SID, "task: say MANGO")).toBe("MANGO");
      // A prompt that is not among the newest turns is not guessed.
      expect(await hostAnswer(socket, SID, "something else")).toBeUndefined();
    });

    it("is undefined for a turn without text (a cancel before any), and for a host that says nothing", async () => {
      host([
        turn(1, "go", [
          [3, "thinking"],
          [2, "sleep"],
        ]),
      ]);
      expect(await hostAnswer(socket, SID)).toBeUndefined();
      reply = () => ({ status: 200, body: "{}" });
      expect(await hostAnswer(socket, SID)).toBeUndefined();
      reply = () => ({
        status: 200,
        body: JSON.stringify({ checkpoint: { conversationState: { turns: ["AAAA"] } } }),
      });
      expect(await hostAnswer(socket, SID)).toBeUndefined();
      expect(await hostAnswer(socket, "../x")).toBeUndefined();
    });
  });

  it("reads why a woken turn failed from the host's record of the session", async () => {
    const settled = (turnId: string, extra: Record<string, unknown>) => ({
      eventId: turnId === "t2" ? "90" : "80",
      turnSettled: { turnId, outcome: "AGENT_HOST_TURN_OUTCOME_FAILED", ...extra },
    });
    let frames: unknown[] = [];
    reply = (path) =>
      path.endsWith("/ListSessions")
        ? {
            status: 200,
            body: JSON.stringify({ sessions: [{ sessionId: SID, lastEventId: "90" }] }),
          }
        : { status: 200, body: "", frames };
    const failure = {
      detail: "Private inference gateway rejected the credential (HTTP 401)",
      error: {
        title: "Inference gateway rejected the credential",
        detail: "x".repeat(400),
        httpStatus: 401,
      },
    };
    frames = [settled("t1", { detail: "older" }), settled("t2", failure)];
    expect(await turnError(socket, SID, "t2")).toBe(failure.detail);
    expect(seen.at(-1)).toEqual({
      path: "/agent.v1.AgentHostService/AttachSession",
      type: "application/connect+json",
      body: { sessionId: SID, lastEventId: "26" },
    });
    frames = [settled("t2", { detail: "y".repeat(300), error: failure.error })];
    expect(await turnError(socket, SID, "t2")).toBe(failure.error.title);
    frames = [settled("t2", { error: { httpStatus: 402 } })];
    expect(await turnError(socket, SID)).toBe("Grok's model endpoint refused the request (402)");
    frames = [
      {
        eventId: "90",
        turnSettled: { turnId: "t2", outcome: "AGENT_HOST_TURN_OUTCOME_COMPLETED" },
      },
    ];
    expect(await turnError(socket, SID, "t2")).toBeUndefined();
  });

  it("reports a refusal, an answer that is not JSON and a call that hangs", async () => {
    reply = () => ({ status: 400, body: '{"code":"invalid_argument","message":"x"}' });
    await expect(sendMessage(socket, SID, "x")).rejects.toMatchObject({
      kind: "rejected",
      message: expect.stringContaining("invalid_argument"),
    });
    reply = () => ({ status: 200, body: "<html>" });
    await expect(sendMessage(socket, SID, "x")).rejects.toMatchObject({ kind: "rejected" });
    reply = () => ({ status: 200, body: "{}", delayMs: 500 });
    await expect(call(socket, "SendMessage", {}, 50)).rejects.toMatchObject({ kind: "timeout" });
  });

  it("reports a socket nobody listens on as unreachable", async () => {
    const err = await sendMessage(join(dir, "none.sock"), SID, "x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentHostError);
    expect((err as AgentHostError).kind).toBe("unreachable");
  });
});

describe("lastAnswer", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "grok-transcript-"));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));
  const text = (role: string, ...blocks: unknown[]) =>
    JSON.stringify({ role, message: { content: blocks } });
  const say = (t: string) => ({ type: "text", text: t });
  const put = async (lines: string[], folder = "root-proj") => {
    const dir = join(home, "agent-host", "projects", folder, "agent-transcripts", SID);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${SID}.jsonl`), `${lines.join("\n")}\n`);
  };

  it("is the last assistant text after the last prompt", async () => {
    await put([
      text("user", say("<user_query>\nfirst\n</user_query>")),
      text("assistant", say("old answer")),
      text("user", say("<user_query>\n[conveno] do it\n</user_query>")),
      text("assistant", say("Looking."), { type: "tool_use", name: "Shell" }),
      text("assistant", { type: "tool_use", name: "Read" }),
      text("assistant", say("PINEAPPLE\n")),
    ]);
    expect(await lastAnswer(home, SID)).toBe("PINEAPPLE");
  });

  it("is the partial text of a cancelled turn, and undefined while there is none", async () => {
    await put([
      text("user", say("go")),
      text("assistant", say("Rivers are"), { type: "tool_use", name: "Shell" }),
    ]);
    expect(await lastAnswer(home, SID)).toBe("Rivers are");
    await put([text("user", say("go")), text("assistant", { type: "tool_use", name: "Shell" })]);
    expect(await lastAnswer(home, SID)).toBeUndefined();
  });

  it("answers the prompt Conveno sent, even when the person's prompt came after it", async () => {
    await put([
      text("user", say("<user_query>\n[conveno] task: say MANGO\n</user_query>")),
      text("assistant", say("MANGO")),
      text("user", say("<user_query>\nreply with just DONE\n</user_query>")),
      text("assistant", say("DONE")),
    ]);
    expect(await lastAnswer(home, SID)).toBe("DONE");
    expect(await lastAnswer(home, SID, "[conveno] task: say MANGO")).toBe("MANGO");
    // Not in the transcript (a cancelled turn Grok wrote nothing for): no answer, never an older turn's.
    expect(await lastAnswer(home, SID, "something else")).toBeUndefined();
  });

  it("finds the transcript in any project folder and is undefined without one or with a bad id", async () => {
    expect(await lastAnswer(home, SID)).toBeUndefined();
    await put([text("user", say("go")), text("assistant", say("ok"))], "root-other-folder");
    expect(await lastAnswer(home, SID)).toBe("ok");
    expect(await lastAnswer(home, "../x")).toBeUndefined();
  });
});
