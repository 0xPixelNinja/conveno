import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "@conveno/client";
import {
  type AcpLaunchSpec,
  type ConvenoClient,
  ConvenoError,
  NOT_FROM_USER_NOTICE,
  readSpawnRecord,
  writeSpawnRecord,
} from "@conveno/core";
import { type DaemonHandle, startDaemon } from "@conveno/daemon";
import { type Message, RpcErrorCode, type Session } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpPathEnv, runAcpHost, sessionGone, stopRequestPath } from "./host.js";
import { startAgentProcess } from "./process.js";

const FAKE_AGENT = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));

let dir: string;
let daemon: DaemonHandle;
let socketPath: string;
let clients: ConvenoClient[];
let agentLog: string;
/** Hosts a test started and has not seen exit, stopped in afterEach so no agent holds `dir` open. */
let running: Set<Started>;

async function client(): Promise<ConvenoClient> {
  const c = await connect({ kind: "cli", autoStart: false, dataDir: dir, socketPath });
  clients.push(c);
  return c;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "conveno-acp-"));
  socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\convenod-acp-test-${randomBytes(6).toString("hex")}`
      : join(dir, "d.sock");
  daemon = await startDaemon({
    dataDir: dir,
    socketPath,
    idleExitMs: Number.POSITIVE_INFINITY,
    sweepIntervalMs: 3_600_000,
  });
  clients = [];
  running = new Set();
  agentLog = join(dir, "agent.jsonl");
});

afterEach(async () => {
  // A test that failed early leaves its host and agent running: stop them before removing `dir`.
  for (const s of running) {
    try {
      writeFileSync(stopRequestPath(s.spec.record), "");
    } catch {}
    await Promise.race([s.exit.catch(() => undefined), new Promise((r) => setTimeout(r, 5_000))]);
  }
  for (const c of clients) await c.close().catch(() => undefined);
  await daemon.close();
  // Windows can hold a file for a moment after the process that had it open exits.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const waitFor = async <T>(what: string, fn: () => Promise<T | undefined> | T | undefined) => {
  const end = Date.now() + 20_000;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

const agentRequests = (): { method: string; params: Record<string, unknown> }[] =>
  existsSync(agentLog)
    ? readFileSync(agentLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> })
    : [];

const said = () =>
  agentRequests()
    .filter((r) => r.method === "said")
    .map((r) => r.params.text as string);

const promptsSent = () =>
  agentRequests()
    .filter((r) => r.method === "session/prompt")
    .map((r) => ((r.params.prompt as { text: string }[])[0] as { text: string }).text);

interface Started {
  spec: AcpLaunchSpec;
  main: Session;
  bossClient: ConvenoClient;
  exit: Promise<number>;
  worker(): Promise<Session>;
}

async function start(
  over: Partial<AcpLaunchSpec> = {},
  agentEnv: Record<string, string> = {},
  hostDeps: { askTimeoutMs?: number } = {},
): Promise<Started> {
  const bossClient = await client();
  const { session: main } = await bossClient["session.register"]({ cli: "claude", cwd: dir });
  const record = join(dir, "spawn", "w1.json");
  writeSpawnRecord(record, {
    name: "w1",
    cli: "opencode",
    startedAt: new Date().toISOString(),
    acp: true,
    spawnedBy: main.id,
  });
  const spec: AcpLaunchSpec = {
    file: process.execPath,
    args: [FAKE_AGENT],
    cwd: dir,
    cli: "opencode",
    name: "w1",
    record,
    spawnedBy: main.id,
    from: main.name,
    access: "edit",
    mcp: { command: process.execPath, args: ["/conveno.js", "mcp", "--cli", "opencode"] },
    ...over,
  };
  const hostClient = await client();
  const exit = runAcpHost(spec, {
    client: hostClient,
    startAgent: (s) =>
      startAgentProcess({
        file: s.file,
        args: s.args,
        cwd: s.cwd,
        env: { ...process.env, FAKE_AGENT_LOG: agentLog, ...agentEnv },
      }),
    log: () => undefined,
    wakePollMs: 5_000,
    stopPollMs: 50,
    stopGraceMs: 1_000,
    askTimeoutMs: 1_000,
    ...hostDeps,
  });
  const worker = async () => {
    const { sessions } = await bossClient["session.list"]({ includeOffline: true });
    const s = sessions.find((x) => x.name === "w1");
    if (!s) throw new Error("no helper");
    return s;
  };
  const started: Started = { spec, main, bossClient, exit, worker };
  running.add(started);
  void exit.then(
    () => running.delete(started),
    () => running.delete(started),
  );
  return started;
}

const stop = async (s: Started) => {
  writeFileSync(stopRequestPath(s.spec.record), "");
  return s.exit;
};

const send = (s: Started, text: string) =>
  s.bossClient["message.send"]({
    sessionId: s.main.id,
    to: "w1",
    kind: "text",
    body: { text },
  } as Parameters<ConvenoClient["message.send"]>[0]);

/** The helper is no longer online: the daemon dropped its row, or it still shows as offline. */
const gone = async (s: Started): Promise<boolean> => {
  const w = await s.worker().catch(() => undefined);
  return w === undefined || w.status === "offline";
};

const inboxOf = async (s: Started): Promise<Message[]> =>
  (await s.bossClient["message.inbox"]({ sessionId: s.main.id, unreadOnly: false })).messages;

describe("conveno acp-host with a fake ACP agent", () => {
  it("registers the helper, passes the Conveno MCP server, runs the first task and goes idle", async () => {
    const s = await start({ task: "first task" });
    await waitFor("the answer", () => said().includes("echo: first task"));
    const w = await waitFor("idle", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "idle" ? x : undefined;
    });
    expect(w).toMatchObject({
      cli: "opencode",
      spawned: true,
      spawnedBy: s.main.id,
      deliveryTier: "acp",
      cliVersion: "1.2.3",
      hostPid: process.pid,
      // The agent's session/new id, since its hooks are switched off.
      nativeId: "fake-1",
    });
    // The agent starts with the marker that silences Conveno's hooks inside the helper.
    expect(agentRequests().find((r) => r.method === "env")?.params).toEqual({ acpWorker: "1" });
    expect(readSpawnRecord(s.spec.record)).toMatchObject({ sessionId: w.id });
    const created = agentRequests().find((r) => r.method === "session/new");
    expect(created?.params).toMatchObject({
      cwd: dir,
      mcpServers: [
        {
          name: "conveno",
          command: process.execPath,
          args: ["/conveno.js", "mcp", "--cli", "opencode"],
          env: mcpPathEnv(process.env),
        },
      ],
    });
    const init = agentRequests().find((r) => r.method === "initialize");
    expect(init?.params).toMatchObject({ clientCapabilities: { terminal: false } });
    expect(await stop(s)).toBe(0);
  });

  it("passes the CLI's session meta to session/new", async () => {
    const s = await start({ sessionMeta: { yoloMode: false } });
    await waitFor("session/new", () => agentRequests().some((r) => r.method === "session/new"));
    const created = agentRequests().find((r) => r.method === "session/new");
    expect(created?.params).toMatchObject({ _meta: { yoloMode: false } });
    expect(await stop(s)).toBe(0);
  });

  it("wakes an idle helper the moment a message arrives, framed as not from the user", async () => {
    const s = await start();
    await waitFor("idle", async () =>
      (await s.worker().catch(() => undefined))?.status === "idle" ? true : undefined,
    );
    // Wait for the listener so the wake comes from the event, not the 5 s poll.
    await new Promise((r) => setTimeout(r, 100));
    const sent = await send(s, "please look at the tests");
    expect(sent.delivery).toBe("acp");
    const prompt = await waitFor("a prompt", () => promptsSent()[0]);
    expect(prompt).toContain("Conveno started this turn; the user did not type it.");
    expect(prompt).toContain(NOT_FROM_USER_NOTICE);
    expect(prompt).toContain("please look at the tests");
    await waitFor("the answer", () => said().some((x) => x.startsWith("echo: [conveno]")));
    expect(await stop(s)).toBe(0);
  });

  it("queues a message that arrives mid-turn and sends it right after the turn ends", async () => {
    const s = await start({ task: "SLOW:600" });
    await waitFor("the first prompt", () => promptsSent()[0]);
    expect((await s.worker()).status).toBe("busy");
    await send(s, "second thing");
    // Still one prompt while the first turn runs: ACP allows one prompt at a time.
    expect(promptsSent()).toHaveLength(1);
    const second = await waitFor("the second prompt", () => promptsSent()[1]);
    expect(second).toContain("second thing");
    expect(await stop(s)).toBe(0);
  });

  it("allows every kind of tool call with full access", async () => {
    const s = await start({ task: "TOOL:execute:rm -rf build", access: "full" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    expect(await stop(s)).toBe(0);
  });

  it("denies a command the preset does not cover", async () => {
    const s = await start({ task: "TOOL:execute:rm -rf build" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission no")));
    expect(await stop(s)).toBe(0);
  });

  it("allows a plain read-only command under the edit preset", async () => {
    const s = await start({ task: "TOOL:execute:ls -la" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    expect(await stop(s)).toBe(0);
  });

  it("denies what the access preset does not cover and tells the spawner", async () => {
    const s = await start({ task: "TOOL:execute:rm -rf build", access: "read" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission no")));
    const note = await waitFor("the note", async () =>
      (await inboxOf(s)).find(
        (m) => m.kind === "text" && m.body.text.includes("not allowed in its last turn"),
      ),
    );
    expect(note.kind === "text" && note.body.text).toContain(
      "rm -rf build (execute): no answer in 1 s",
    );
    expect(await stop(s)).toBe(0);
  });

  const leadAnswers = (on = true) =>
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ leadAnswersHelpers: on }));

  const answerAsk = async (s: Started, answer: "allow_once" | "allow_always" | "deny") => {
    const requestId = await waitFor("the request", async () => {
      for (const m of await inboxOf(s)) {
        const body = m.body as { event?: string; detail?: string };
        const id =
          body.event === "permission.asked" ? /request (\S+),/.exec(body.detail ?? "") : null;
        if (id?.[1]) return id[1];
      }
      return undefined;
    });
    const w = await s.worker();
    expect(w.statusText).toBe("waiting for permission: rm -rf build");
    await s.bossClient["permission.answer"]({ sessionId: s.main.id, requestId, answer });
  };

  /** The person at Conveno's screen: only a `cli` connection may call `needs.answer`. */
  const person = () => client();

  const needOf = async (s: Started, kind: "permission" | "question") =>
    waitFor("the need", async () =>
      (await s.worker().catch(() => undefined))?.needsYou?.find((n) => n.kind === kind),
    );

  it("shows a denied call to the person, and allows it when they say yes", async () => {
    const s = await start(
      { task: "TOOL:execute:rm -rf build", access: "read" },
      {},
      { askTimeoutMs: 20_000 },
    );
    const need = await needOf(s, "permission");
    expect(need).toMatchObject({ text: "rm -rf build", tool: "execute", answerable: "here" });
    // The lead gets no "answer_permission" notice by default.
    expect(
      (await inboxOf(s)).some((m) => (m.body as { event?: string }).event === "permission.asked"),
    ).toBe(false);
    const tui = await person();
    await tui["needs.answer"]({
      sessionId: (await s.worker()).id,
      id: need.id,
      answer: { optionId: "allow" },
      via: "tui",
    });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    expect((await s.worker()).needsYou).toBeUndefined();
    expect(await stop(s)).toBe(0);
  });

  it("waits as long as it takes when the time is 'until I answer' (0), with no expiry", async () => {
    const s = await start(
      { task: "TOOL:execute:rm -rf build", access: "read" },
      {},
      { askTimeoutMs: 0 },
    );
    const need = await needOf(s, "permission");
    expect(need.expiresAt).toBeUndefined();
    await new Promise((r) => setTimeout(r, 1_200));
    expect((await s.worker()).needsYou).toHaveLength(1);
    const tui = await person();
    await tui["needs.answer"]({
      sessionId: (await s.worker()).id,
      id: need.id,
      answer: { optionId: "allow" },
      via: "tui",
    });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    expect(await stop(s)).toBe(0);
  });

  it("denies a call the person says no to, and names them in the note", async () => {
    const s = await start(
      { task: "TOOL:execute:rm -rf build", access: "read" },
      {},
      { askTimeoutMs: 20_000 },
    );
    const need = await needOf(s, "permission");
    const tui = await person();
    await tui["needs.answer"]({
      sessionId: (await s.worker()).id,
      id: need.id,
      answer: { optionId: "deny" },
      via: "tui",
    });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission no")));
    const note = await waitFor("the note", async () =>
      (await inboxOf(s)).find(
        (m) => m.kind === "text" && m.body.text.includes("not allowed in its last turn"),
      ),
    );
    expect(note.kind === "text" && note.body.text).toContain("denied by the user");
    expect(await stop(s)).toBe(0);
  });

  it("takes the need off the screen when nobody answers in time", async () => {
    const s = await start({ task: "TOOL:execute:rm -rf build", access: "read" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission no")));
    expect((await s.worker()).needsYou).toBeUndefined();
    expect(await stop(s)).toBe(0);
  });

  it("advertises form elicitation", async () => {
    const s = await start();
    await waitFor("initialize", () => agentRequests().find((r) => r.method === "initialize"));
    const init = agentRequests().find((r) => r.method === "initialize");
    expect(init?.params).toMatchObject({ clientCapabilities: { elicitation: { form: {} } } });
    expect(await stop(s)).toBe(0);
  });

  const elicit = (message: string, properties: unknown) =>
    `ELICIT:${JSON.stringify({ message, properties })}`;

  it("shows a one-choice question to the person and hands the choice back", async () => {
    const s = await start(
      {
        task: elicit("Which database?", {
          db: { type: "string", title: "Database", enum: ["pg", "sqlite"] },
        }),
      },
      {},
      { askTimeoutMs: 20_000 },
    );
    const need = await needOf(s, "question");
    expect(need).toMatchObject({
      text: "Which database?",
      allowText: false,
      answerable: "here",
      options: [
        { id: "pg", label: "pg", effect: "other" },
        { id: "sqlite", label: "sqlite", effect: "other" },
      ],
    });
    const tui = await person();
    await tui["needs.answer"]({
      sessionId: (await s.worker()).id,
      id: need.id,
      answer: { optionId: "sqlite" },
      via: "tui",
    });
    await waitFor("the reply", () =>
      said().some((x) => x === 'elicit {"action":"accept","content":{"db":"sqlite"}}. '),
    );
    expect(await stop(s)).toBe(0);
  });

  it("takes a typed answer for a text question", async () => {
    const s = await start(
      { task: elicit("What name?", { name: { type: "string", description: "Any name" } }) },
      {},
      { askTimeoutMs: 20_000 },
    );
    const need = await needOf(s, "question");
    expect(need).toMatchObject({ allowText: true, text: "What name?\nname: Any name" });
    const tui = await person();
    await tui["needs.answer"]({
      sessionId: (await s.worker()).id,
      id: need.id,
      answer: { text: "Ada" },
      via: "tui",
    });
    await waitFor("the reply", () =>
      said().some((x) => x === 'elicit {"action":"accept","content":{"name":"Ada"}}. '),
    );
    expect(await stop(s)).toBe(0);
  });

  it("shows a choice with an other field as one question and takes typed text", async () => {
    const s = await start(
      {
        task: elicit("Questions", {
          q0: { type: "string", oneOf: [{ const: "Red", title: "Red" }] },
          q0_custom: { type: "string", title: "Color (other)" },
        }),
      },
      {},
      { askTimeoutMs: 20_000 },
    );
    const need = await needOf(s, "question");
    expect(need).toMatchObject({ allowText: true, options: [{ id: "Red" }] });
    const tui = await person();
    await tui["needs.answer"]({
      sessionId: (await s.worker()).id,
      id: need.id,
      answer: { text: "Green" },
      via: "tui",
    });
    await waitFor("the reply", () =>
      said().some((x) => x === 'elicit {"action":"accept","content":{"q0_custom":"Green"}}. '),
    );
    expect(await stop(s)).toBe(0);
  });

  it("declines a form with more than one field", async () => {
    const s = await start({
      task: elicit("Details?", { a: { type: "string" }, b: { type: "string" } }),
    });
    await waitFor("the reply", () => said().some((x) => x === 'elicit {"action":"decline"}. '));
    expect(await stop(s)).toBe(0);
  });

  it("cancels a question nobody answers in time and clears it", async () => {
    const s = await start({ task: elicit("Name?", { name: { type: "string" } }) });
    await waitFor("the reply", () => said().some((x) => x === 'elicit {"action":"cancel"}. '));
    expect((await s.worker()).needsYou).toBeUndefined();
    expect(await stop(s)).toBe(0);
  });

  it("asks the spawner about a denied call, and allows it when told to", async () => {
    leadAnswers();
    const s = await start(
      { task: "TOOL:execute:rm -rf build", access: "read" },
      {},
      { askTimeoutMs: 20_000 },
    );
    await answerAsk(s, "allow_once");
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    expect(await stop(s)).toBe(0);
  });

  it("denies a call the spawner says no to", async () => {
    leadAnswers();
    const s = await start(
      { task: "TOOL:execute:rm -rf build", access: "read" },
      {},
      { askTimeoutMs: 20_000 },
    );
    await answerAsk(s, "deny");
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission no")));
    const note = await waitFor("the note", async () =>
      (await inboxOf(s)).find(
        (m) => m.kind === "text" && m.body.text.includes("not allowed in its last turn"),
      ),
    );
    expect(note.kind === "text" && note.body.text).toContain(
      `rm -rf build (execute): denied by ${s.main.name}`,
    );
    // The row says so too, as for a helper nobody spawned, until the helper's next turn.
    await waitFor("the status", async () => {
      const x = await s.worker();
      return x.status === "idle" && x.statusText === "denied: rm -rf build" ? x : undefined;
    });
    await s.bossClient["message.send"]({
      sessionId: s.main.id,
      to: "w1",
      kind: "text",
      body: { text: "try something else" },
    } as Parameters<ConvenoClient["message.send"]>[0]);
    await waitFor("the next turn", async () => {
      const x = await s.worker();
      return x.status === "idle" && x.statusText !== "denied: rm -rf build" ? x : undefined;
    });
    expect(await stop(s)).toBe(0);
  });

  it("shows a denial the spawner never answered on the row", async () => {
    const s = await start({ task: "TOOL:execute:rm -rf build", access: "read" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission no")));
    await waitFor("the status", async () => {
      const x = await s.worker();
      return x.status === "idle" && x.statusText === "denied: rm -rf build" ? x : undefined;
    });
    expect(await stop(s)).toBe(0);
  });

  it("allows a call nobody answered when the setting says allow", async () => {
    const s = await start({
      task: "TOOL:execute:rm -rf build",
      access: "read",
      unanswered: "allow",
    });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    expect(await stop(s)).toBe(0);
  });

  it("shows a denial on a helper nobody spawned until its next turn", async () => {
    const s = await start({ task: "think about it" });
    const hostClient = await client();
    const { spawnedBy: _spawner, ...noSpawner } = s.spec;
    writeSpawnRecord(join(dir, "spawn", "w2.json"), {
      name: "w2",
      cli: "opencode",
      startedAt: new Date().toISOString(),
      acp: true,
    });
    const exit = runAcpHost(
      {
        ...noSpawner,
        name: "w2",
        record: join(dir, "spawn", "w2.json"),
        task: "TOOL:execute:rm -rf build",
        access: "read",
      },
      {
        client: hostClient,
        startAgent: (x) =>
          startAgentProcess({
            file: x.file,
            args: x.args,
            cwd: x.cwd,
            env: { ...process.env, FAKE_AGENT_LOG: agentLog },
          }),
        log: () => undefined,
        wakePollMs: 5_000,
        stopPollMs: 50,
        stopGraceMs: 1_000,
        askTimeoutMs: 1_000,
      },
    );
    const w2 = await waitFor("the status", async () => {
      const { sessions } = await s.bossClient["session.list"]({ includeOffline: true });
      const x = sessions.find((y) => y.name === "w2");
      return x?.status === "idle" && x.statusText === "denied: rm -rf build" ? x : undefined;
    });
    expect(w2.statusText).toBe("denied: rm -rf build");
    writeFileSync(stopRequestPath(join(dir, "spawn", "w2.json")), "");
    await exit;
    expect(await stop(s)).toBe(0);
  });

  it("keeps the denied status when the agent goes on with other tool calls", async () => {
    const s = await start({ task: "think about it" });
    const hostClient = await client();
    const { spawnedBy: _spawner, ...noSpawner } = s.spec;
    writeSpawnRecord(join(dir, "spawn", "w3.json"), {
      name: "w3",
      cli: "claude",
      startedAt: new Date().toISOString(),
      acp: true,
    });
    const exit = runAcpHost(
      {
        ...noSpawner,
        name: "w3",
        cli: "claude",
        record: join(dir, "spawn", "w3.json"),
        task: "TOOL:switch_mode:Approve Plan\nAFTER:read:src/a.ts",
        access: "read",
      },
      {
        client: hostClient,
        startAgent: (x) =>
          startAgentProcess({
            file: x.file,
            args: x.args,
            cwd: x.cwd,
            env: { ...process.env, FAKE_AGENT_LOG: agentLog },
          }),
        log: () => undefined,
        wakePollMs: 5_000,
        stopPollMs: 50,
        stopGraceMs: 1_000,
        askTimeoutMs: 1_000,
      },
    );
    await waitFor("the end of the turn", () =>
      said().includes("echo: TOOL:switch_mode:Approve Plan"),
    );
    const w3 = await waitFor("the status", async () => {
      const { sessions } = await s.bossClient["session.list"]({ includeOffline: true });
      const x = sessions.find((y) => y.name === "w3");
      return x?.status === "idle" ? x : undefined;
    });
    expect(w3.statusText).toBe("denied: Approve Plan");
    writeFileSync(stopRequestPath(join(dir, "spawn", "w3.json")), "");
    await exit;
    expect(await stop(s)).toBe(0);
  });

  it("does not say the helper was silent when its session sent a message under another title", async () => {
    const s = await start({ task: "SLOW:1000 work" });
    const w = await waitFor("busy", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "busy" ? x : undefined;
    });
    // As Codex's code mode or OpenCode would: the send is not a tool call the host can name.
    await s.bossClient["message.send"]({
      sessionId: w.id,
      to: s.main.name,
      kind: "text",
      body: { text: "done, here is the result" },
    } as Parameters<ConvenoClient["message.send"]>[0]);
    await waitFor("idle", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "idle" ? x : undefined;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(
      (await inboxOf(s)).filter((m) => m.kind === "text" && m.body.text.includes("[conveno]")),
    ).toEqual([]);
    expect(await stop(s)).toBe(0);
  });

  it("does not say the helper was silent after a turn for a message it already answered", async () => {
    const s = await start({ task: "SLOW:1000 work" });
    const w = await waitFor("busy", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "busy" ? x : undefined;
    });
    // The spawner adds to the task mid-turn, and the helper replies to both in this turn.
    await s.bossClient["message.send"]({
      sessionId: s.main.id,
      to: "w1",
      kind: "text",
      body: { text: "also check the tests" },
    } as Parameters<ConvenoClient["message.send"]>[0]);
    await s.bossClient["message.send"]({
      sessionId: w.id,
      to: s.main.name,
      kind: "text",
      body: { text: "done, and the tests pass" },
    } as Parameters<ConvenoClient["message.send"]>[0]);
    // The next turn hands it the message it already answered; it sends nothing more.
    await waitFor("the second turn", () =>
      promptsSent().some((x) => x.includes("also check the tests")) ? true : undefined,
    );
    await waitFor("idle", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "idle" ? x : undefined;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(
      (await inboxOf(s)).filter((m) => m.kind === "text" && m.body.text.includes("[conveno]")),
    ).toEqual([]);
    expect(await stop(s)).toBe(0);
  });

  it("always allows Conveno's own tools, whatever the access preset says", async () => {
    const s = await start({ task: "TOOL:other:mcp_conveno_send", access: "read" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission yes")));
    const idle = await waitFor("idle", async () =>
      (await s.worker().catch(() => undefined))?.status === "idle" ? true : undefined,
    );
    expect(idle).toBe(true);
    // It sent something, and nothing was denied: no note about the turn.
    expect(
      (await inboxOf(s)).filter((m) => m.kind === "text" && m.body.text.includes("[conveno]")),
    ).toEqual([]);
    expect(await stop(s)).toBe(0);
  });

  it("allows Antigravity's MCP Tool calls to Conveno's server only", async () => {
    const s = await start({ task: "MCPTOOL:conveno:send", access: "read" });
    await waitFor("the answer", () => said().some((x) => x.startsWith("permission allow")));
    await waitFor("idle", async () =>
      (await s.worker().catch(() => undefined))?.status === "idle" ? true : undefined,
    );
    expect(await stop(s)).toBe(0);

    // Another server's tool with the same name is not Conveno's: read access denies it.
    const o = await start({ task: "MCPTOOL:other:send", access: "read" });
    await waitFor("the note", async () =>
      (await inboxOf(o)).find((m) => m.kind === "text" && m.body.text.includes("not allowed")),
    );
    expect(said().some((x) => x.startsWith("permission deny"))).toBe(true);
    expect(await stop(o)).toBe(0);
  });

  it("sends the helper's answer to the spawner as its reply when it did not send", async () => {
    const s = await start({ task: "think about it" });
    const w = await waitFor("idle", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "idle" ? x : undefined;
    });
    const reply = await waitFor("the reply", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text === "echo: think about it"),
    );
    // A normal message from the helper, not a notice about it.
    expect(reply.from).toBe(w.id);
    expect(reply.kind === "text" && reply.body.text).not.toContain("[conveno]");
    expect(await stop(s)).toBe(0);
  });

  it("frames the first task: who it is from, and that the answer goes back by itself", async () => {
    const s = await start({ task: "look at the tests" });
    const prompt = await waitFor("a prompt", () => promptsSent()[0]);
    expect(prompt).toContain(`from ${s.main.name}, the lead session that started you`);
    expect(prompt).toContain("final answer goes back to");
    expect(prompt).toContain("automatically");
    expect(prompt).toContain("Do not start a Conveno watcher");
    expect(prompt.endsWith("Task:\nlook at the tests")).toBe(true);
    expect(await stop(s)).toBe(0);
  });

  it("does not send the answer again when the helper already sent to the lead", async () => {
    const s = await start({ task: "SLOW:1000 work" });
    const w = await waitFor("busy", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "busy" ? x : undefined;
    });
    await s.bossClient["message.send"]({
      sessionId: w.id,
      to: s.main.name,
      kind: "text",
      body: { text: "done, here is the result" },
    } as Parameters<ConvenoClient["message.send"]>[0]);
    await waitFor("idle", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.status === "idle" ? x : undefined;
    });
    await new Promise((r) => setTimeout(r, 300));
    const texts = (await inboxOf(s)).flatMap((m) => (m.kind === "text" ? [m.body.text] : []));
    expect(texts).toEqual(["done, here is the result"]);
    expect(await stop(s)).toBe(0);
  });

  it("sends the answer of every turn that did not send, also after a later message", async () => {
    const s = await start({ task: "first one" });
    await waitFor("the first reply", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text === "echo: first one"),
    );
    await new Promise((r) => setTimeout(r, 100));
    await send(s, "second one");
    await waitFor("the second reply", async () =>
      (await inboxOf(s)).find(
        (m) => m.kind === "text" && m.body.text.startsWith("echo: [conveno]"),
      ),
    );
    expect(await stop(s)).toBe(0);
  });

  it("says plainly when the turn did not end normally", async () => {
    for (const [reason, words] of [
      ["refusal", "refused"],
      ["max_tokens", "max_tokens"],
      ["max_turn_requests", "failed"],
    ] as const) {
      const s = await start({ task: `STOP:${reason}` });
      const reply = await waitFor("the reply", async () =>
        (await inboxOf(s)).find((m) => m.result?.outcome === words),
      );
      // What it wrote is the body; the lead's framing says how the turn ended.
      expect(reply.kind === "text" && reply.body.text).toContain(`echo: STOP:${reason}`);
      expect(await stop(s)).toBe(0);
    }
  });

  it("keeps only the words after the last tool call as the answer", async () => {
    const s = await start({ task: "NARRATE TOOL:read:src/a.ts", access: "edit" });
    const reply = await waitFor("the reply", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text.includes("echo:")),
    );
    const text = reply.kind === "text" ? reply.body.text : "";
    expect(text).not.toContain("narration");
    expect(text).toContain("permission yes");
    expect(await stop(s)).toBe(0);
  });

  it("cuts a very long answer", async () => {
    const s = await start(
      { task: `LONG:${"word ".repeat(2)}`, access: "edit" },
      { FAKE_AGENT_LONG: "70000" },
    );
    const reply = await waitFor("the reply", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text.includes("was cut")),
    );
    // A message holds 64 KiB: the result keeps that much, and the lead's wake shows less.
    expect(reply.kind === "text" && reply.body.text.length).toBeLessThan(66_000);
    expect(await stop(s)).toBe(0);
  });

  it("sends the answer as the result, then the denied calls", async () => {
    const s = await start({ task: "TOOL:execute:rm -rf build", access: "read" });
    await waitFor("the note", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text.includes("not allowed")),
    );
    const texts = (await inboxOf(s)).flatMap((m) => (m.kind === "text" ? [m.body.text] : []));
    // The whole inbox comes newest first.
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain("echo: TOOL:execute:rm -rf build");
    expect(texts[0]).toContain("rm -rf build (execute)");
    expect(await stop(s)).toBe(0);
  });

  it("sends nothing when the helper has no spawner", async () => {
    const s = await start({ task: "think about it" });
    // A second helper, started from a terminal: no spawner. Its answer has nowhere to go.
    const hostClient = await client();
    const { spawnedBy: _spawner, ...noSpawner } = s.spec;
    const spec = { ...noSpawner, name: "w2" };
    writeSpawnRecord(join(dir, "spawn", "w2.json"), {
      name: "w2",
      cli: "opencode",
      startedAt: new Date().toISOString(),
      acp: true,
    });
    const exit = runAcpHost(
      { ...spec, record: join(dir, "spawn", "w2.json"), task: "think about it" },
      {
        client: hostClient,
        startAgent: (x) =>
          startAgentProcess({
            file: x.file,
            args: x.args,
            cwd: x.cwd,
            env: { ...process.env, FAKE_AGENT_LOG: agentLog },
          }),
        log: () => undefined,
        wakePollMs: 5_000,
        stopPollMs: 50,
        stopGraceMs: 1_000,
        askTimeoutMs: 1_000,
      },
    );
    await waitFor("both answers", () => said().filter((x) => x.startsWith("echo:")).length >= 2);
    await waitFor("w1's reply", async () =>
      (await inboxOf(s)).some((m) => m.kind === "text") ? true : undefined,
    );
    await new Promise((r) => setTimeout(r, 300));
    const texts = (await inboxOf(s)).flatMap((m) => (m.kind === "text" ? [m.body.text] : []));
    // Only w1's answer: w2 has no one to send to.
    expect(texts).toEqual(["echo: think about it"]);
    writeFileSync(stopRequestPath(join(dir, "spawn", "w2.json")), "");
    await exit;
    expect(await stop(s)).toBe(0);
  });

  it("sets the access preset's mode when the agent offers it", async () => {
    const s = await start(
      { task: "x", access: "full", mode: "bypassPermissions" },
      { FAKE_AGENT_MODES: "default,bypassPermissions" },
    );
    await waitFor("the mode", () => agentRequests().find((r) => r.method === "session/set_mode"));
    expect(agentRequests().find((r) => r.method === "session/set_mode")?.params).toMatchObject({
      modeId: "bypassPermissions",
    });
    expect(await stop(s)).toBe(0);
  });

  it("sets a read-only mode for read access", async () => {
    const s = await start(
      { task: "x", access: "read", mode: "plan" },
      { FAKE_AGENT_MODES: "build,plan" },
    );
    await waitFor("the mode", () => agentRequests().find((r) => r.method === "session/set_mode"));
    expect(agentRequests().find((r) => r.method === "session/set_mode")?.params).toMatchObject({
      modeId: "plan",
    });
    expect(await stop(s)).toBe(0);
  });

  it("sets the mode through a config option when the agent has no mode list", async () => {
    const s = await start(
      { task: "x", access: "read", mode: "plan" },
      { FAKE_AGENT_CONFIG_MODES: "build,plan" },
    );
    await waitFor("the mode", () =>
      agentRequests().find((r) => r.method === "session/set_config_option"),
    );
    expect(
      agentRequests().find((r) => r.method === "session/set_config_option")?.params,
    ).toMatchObject({ configId: "mode", value: "plan" });
    expect(await stop(s)).toBe(0);
  });

  it("sets the model, then the effort from the list the new model offers", async () => {
    const menuPath = join(dir, "menus.json");
    const s = await start(
      { task: "x", model: "opus", effort: "max", modelMenuPath: menuPath },
      { FAKE_AGENT_MODELS: "default,opus,sonnet" },
    );
    const w = await waitFor("the label", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.model ? x : undefined;
    });
    expect(w.model).toBe("opus · max");
    const sets = agentRequests().filter((r) => r.method === "session/set_config_option");
    expect(sets.map((r) => r.params)).toMatchObject([
      { configId: "model", value: "opus" },
      { configId: "effort", value: "max" },
    ]);
    const menu = JSON.parse(readFileSync(menuPath, "utf8")) as Record<string, unknown>;
    expect(menu.opencode).toMatchObject({
      models: [{ value: "default" }, { value: "opus" }, { value: "sonnet" }],
      efforts: [{ value: "low" }, { value: "high" }, { value: "max" }],
      current: { model: "opus", effort: "max" },
    });
    expect(
      (await inboxOf(s)).filter((m) => m.kind === "text" && /model|effort/.test(m.body.text)),
    ).toHaveLength(0);
    expect(await stop(s)).toBe(0);
  });

  it("keeps the default for a model the CLI does not offer and tells the spawner", async () => {
    const s = await start(
      { task: "x", model: "opsu", effort: "high" },
      { FAKE_AGENT_MODELS: "default,opus,sonnet" },
    );
    const note = await waitFor("the note", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text.includes("opsu")),
    );
    expect(note.kind === "text" && note.body.text).toBe(
      "[conveno] Helper w1: model 'opsu' is not offered by opencode; it uses default. Offered: default, opus, sonnet.",
    );
    // The effort is still applied.
    expect((await s.worker()).model).toBe("default · high");
    expect(
      agentRequests()
        .filter((r) => r.method === "session/set_config_option")
        .map((r) => r.params.configId),
    ).toEqual(["effort"]);
    expect(await stop(s)).toBe(0);
  });

  it("keeps the default and tells the spawner when setting the model fails", async () => {
    const s = await start(
      { task: "x", model: "opus" },
      { FAKE_AGENT_MODELS: "default,opus", FAKE_AGENT_SET_FAIL: "1" },
    );
    await waitFor("the note", async () =>
      (await inboxOf(s)).find((m) => m.kind === "text" && m.body.text.includes("could not be set")),
    );
    await waitFor("the answer", () => said().includes("echo: x"));
    expect(await stop(s)).toBe(0);
  });

  it("sets nothing but tells the spawner when the agent offers no model option", async () => {
    const s = await start({ task: "x", model: "opus", effort: "high" });
    await waitFor("the answer", () => said().includes("echo: x"));
    expect(agentRequests().some((r) => r.method === "session/set_config_option")).toBe(false);
    expect((await s.worker()).model).toBeUndefined();
    await waitFor("the note", async () => {
      const texts = (await inboxOf(s)).map((m) => ("text" in m.body ? m.body.text : "")).join("\n");
      return /model 'opus' is not offered/.test(texts) && /no effort choice/.test(texts);
    });
    expect(await stop(s)).toBe(0);
  });

  it("leaves the mode alone when the agent does not list it", async () => {
    const s = await start(
      { task: "x", access: "full", mode: "bypassPermissions" },
      { FAKE_AGENT_MODES: "default" },
    );
    await waitFor("the answer", () => said().includes("echo: x"));
    expect(agentRequests().some((r) => r.method === "session/set_mode")).toBe(false);
    expect(await stop(s)).toBe(0);
  });

  it("never registers a helper whose agent cannot create a session", async () => {
    const s = await start({ task: "x" }, { FAKE_AGENT_FAIL_NEW: "1" });
    expect(await s.exit).toBe(1);
    await expect(s.worker()).rejects.toThrow("no helper");
    expect(promptsSent()).toHaveLength(0);
    expect(existsSync(s.spec.record)).toBe(false);
  });

  it("stops a helper whose first prompt needs a sign-in, and tells the spawner why", async () => {
    const s = await start({ task: "AUTHFAIL" });
    expect(await s.exit).toBe(1);
    expect(await gone(s)).toBe(true);
    const notes = (await inboxOf(s)).filter((m) => m.kind === "text");
    expect(notes).toHaveLength(1);
    const text = notes[0]?.kind === "text" ? notes[0].body.text : "";
    expect(text).toMatch(/stopped: it failed: Authentication required\. Sign in to opencode/);
    expect(existsSync(s.spec.record)).toBe(false);
  });

  it("keeps a helper running after another failed prompt and tells the spawner once", async () => {
    const s = await start({ task: "FAIL: try later" });
    const w = await waitFor("the failure on the status line", async () => {
      const x = await s.worker().catch(() => undefined);
      return x?.statusText?.startsWith("Last prompt failed") ? x : undefined;
    });
    expect(w.statusText).toContain("Rate limited try later");
    expect(w.status).toBe("idle");
    // The note goes after the status line (it looks up the helper's name first): wait for it.
    const failed = async () =>
      (await inboxOf(s)).filter(
        (m) => m.kind === "text" && m.body.text.includes("could not run a prompt"),
      );
    await waitFor("the note", async () => ((await failed()).length > 0 ? true : undefined));
    // Once the helper has stopped nothing more can come: still exactly one.
    expect(await stop(s)).toBe(0);
    expect(await failed()).toHaveLength(1);
  });

  it("reports a crash to the spawner and takes the session offline", async () => {
    const s = await start({ task: "CRASH" });
    expect(await s.exit).toBe(1);
    expect(await gone(s)).toBe(true);
    const note = (await inboxOf(s)).find(
      (m) => m.kind === "text" && m.body.text.includes("stopped"),
    );
    expect(note?.kind === "text" && note.body.text).toMatch(/it exited \(code 3\)/);
    expect(note?.kind === "text" && note.body.text).not.toMatch(/ACP/);
    expect(existsSync(s.spec.record)).toBe(false);
  });

  it("conveno stop cancels the running turn with session/cancel, then ends the agent", async () => {
    const s = await start({ task: "SLOW:30000" });
    await waitFor("the prompt", () => promptsSent()[0]);
    expect(await stop(s)).toBe(0);
    expect(agentRequests().some((r) => r.method === "session/cancel")).toBe(true);
    expect(await gone(s)).toBe(true);
    const note = (await inboxOf(s)).find(
      (m) => m.kind === "text" && m.body.text.includes("stopped by conveno stop"),
    );
    expect(note).toBeDefined();
  });

  it("names a renamed helper by its new name when it stops", async () => {
    const s = await start();
    const w = await waitFor("the helper", () => s.worker().catch(() => undefined));
    await s.bossClient["session.rename"]({ sessionId: w.id, name: "planner" });
    expect(await stop(s)).toBe(0);
    const note = (await inboxOf(s)).find(
      (m) => m.kind === "text" && m.body.text.includes("stopped"),
    );
    expect(note?.kind === "text" && note.body.text).toMatch(/^\[conveno\] Helper planner \(/);
  });
});

describe("mcpPathEnv", () => {
  it("passes only the set variables Conveno uses to find its daemon", () => {
    expect(
      mcpPathEnv({
        XDG_RUNTIME_DIR: "/run/user/1",
        HOME: "/home/a",
        XDG_DATA_HOME: "",
        SECRET: "x",
      }),
    ).toEqual([
      { name: "XDG_RUNTIME_DIR", value: "/run/user/1" },
      { name: "HOME", value: "/home/a" },
    ]);
  });
});

describe("sessionGone", () => {
  const nf = (msg: string, reason?: ConstructorParameters<typeof ConvenoError>[2]) =>
    new ConvenoError(RpcErrorCode.NotFound, msg, reason);
  it("stops a helper only when its session is gone or ended, never when it is offline", () => {
    expect(sessionGone(nf("x", "session_gone"))).toBe(true);
    expect(sessionGone(nf("x", "session_ended"))).toBe(true);
    expect(
      sessionGone(nf("Session is offline. Register the session again.", "session_offline")),
    ).toBe(false);
    expect(sessionGone(nf('No session named "main".'))).toBe(false);
    expect(sessionGone(new Error("socket closed"))).toBe(false);
  });
  it("still understands an older daemon that sends no reason", () => {
    expect(sessionGone(nf("No session with id X. Register the session again."))).toBe(true);
    expect(sessionGone(nf('Session "w" is offline. Register the session again.'))).toBe(false);
  });
});
