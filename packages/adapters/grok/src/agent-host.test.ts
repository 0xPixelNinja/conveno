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
  leasePath,
  readLease,
  sendMessage,
  sessionStatus,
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
  let reply: (path: string) => { status: number; body: string; delayMs?: number };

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
        seen.push({
          path: req.url ?? "",
          type: req.headers["content-type"],
          body: raw === "" ? undefined : JSON.parse(raw),
        });
        const r = reply(req.url ?? "");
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
    expect(await sendMessage(socket, SID, 'say "hi"\nnow')).toEqual({ turnId: "f039" });
    expect(seen).toEqual([
      {
        path: "/agent.v1.AgentHostService/SendMessage",
        type: "application/json",
        body: { sessionId: SID, text: 'say "hi"\nnow' },
      },
    ]);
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
