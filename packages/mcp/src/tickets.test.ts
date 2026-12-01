import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOT_FROM_USER_NOTICE } from "@conveno/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer } from "./index.js";
import { FakeDaemon } from "./test-utils.js";
import { ASK_MAX_WAIT_SECONDS, formatTickets } from "./tickets.js";

interface Peer {
  mcp: ReturnType<typeof createServer>;
  client: Client;
  text(name: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

let daemon: FakeDaemon;
let root: string;
const peers: Peer[] = [];

async function startPeer(): Promise<Peer> {
  const mcp = createServer({
    cli: "claude",
    client: daemon.client(),
    host: { hostPid: 1, hostPids: [1] },
    cwd: root,
    dataDir: join(root, "data"),
    ticketPollMs: 10,
  });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcp.connect(a), client.connect(b)]);
  const peer: Peer = {
    mcp,
    client,
    async text(name, args = {}) {
      const r = (await client.callTool({ name, arguments: args })) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: r.content[0]?.text ?? "", isError: r.isError === true };
    },
  };
  peers.push(peer);
  return peer;
}

beforeEach(async () => {
  daemon = new FakeDaemon();
  root = await mkdtemp(join(tmpdir(), "conveno-mcp-tickets-"));
});

afterEach(async () => {
  for (const p of peers.splice(0)) await p.mcp.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

async function pair(): Promise<{ boss: Peer; worker: Peer }> {
  const boss = await startPeer();
  const worker = await startPeer();
  await boss.text("rename", { name: "boss" });
  await worker.text("rename", { name: "worker" });
  await boss.text("orchestrate");
  return { boss, worker };
}

const ticketId = (text: string): string => /ticket ([0-9A-Z]{26})/.exec(text)?.[1] ?? "";

describe("ask, tickets and answer", () => {
  it("describes when to ask and when to answer", async () => {
    const p = await startPeer();
    const { tools } = await p.client.listTools();
    const by = (n: string) => tools.find((t) => t.name === n)?.description ?? "";
    expect(by("ask")).toMatch(/instead of guessing/);
    expect(by("ask")).toContain("wait_seconds");
    expect(by("ask")).toContain("`to: you` to ask the person at the computer");
    expect(by("ask")).toContain("Answer (ticket");
    expect(by("answer")).toMatch(/before you assign new work/);
    expect(by("answer")).toContain("`allow`");
    expect(by("answer")).toContain("EXPERIMENTAL");
    expect(by("tickets")).toContain("EXPERIMENTAL");
    expect(by("tickets")).toMatch(/before assigning new work/);
  });

  it("returns a ticket id at once without wait_seconds, and the answer arrives as a message", async () => {
    const { boss, worker } = await pair();
    const asked = await worker.text("ask", { question: "Which database?", choices: ["a", "b"] });
    expect(asked.isError).toBe(false);
    const id = ticketId(asked.text);
    expect(id).not.toBe("");

    const bossTickets = await boss.text("tickets");
    expect(bossTickets.text).toContain(id);
    expect(bossTickets.text).toContain("Which database?");
    expect(bossTickets.text).toContain("Choices: a | b");
    expect(bossTickets.text).toContain(NOT_FROM_USER_NOTICE);
    expect(bossTickets.text).toContain("Open tickets: 1.");
    // The question also reached the orchestrator as a framed message.
    const inbox = await boss.text("inbox");
    expect(inbox.text).toContain(`Question (ticket ${id})`);
    expect(inbox.text).toContain("call the answer tool");

    const done = await boss.text("answer", { ticket_id: id, answer: "a, it is simpler" });
    expect(done.isError).toBe(false);
    const late = await worker.text("inbox");
    expect(late.text).toContain(`Answer (ticket ${id}): a, it is simpler`);
    expect(late.text).toContain(NOT_FROM_USER_NOTICE);
    expect((await boss.text("tickets")).text).toContain("No tickets. Open tickets: 0.");
    expect((await boss.text("tickets", { status: "answered" })).text).toContain(
      "Answer from you: a, it is simpler",
    );
  });

  it("blocks with wait_seconds and returns the answer when it comes in time", async () => {
    const { boss, worker } = await pair();
    const waiting = worker.text("ask", { question: "Delete the table?", wait_seconds: 5 });
    await new Promise((r) => setTimeout(r, 60));
    const open = await boss.text("tickets");
    const id = /Ticket ([0-9A-Z]{26})/.exec(open.text)?.[1] ?? "";
    expect(id).not.toBe("");
    await boss.text("answer", { ticket_id: id, answer: "No. Keep it." });
    const r = await waiting;
    expect(r.isError).toBe(false);
    expect(r.text).toContain(`Answer to ticket ${id} from boss`);
    expect(r.text).toContain("No. Keep it.");
    expect(r.text).toContain(NOT_FROM_USER_NOTICE);
    // Shown once: the same answer is not delivered again as a message.
    expect((await worker.text("inbox")).text).not.toContain("Answer (ticket");
  });

  it("returns the ticket id when the wait runs out, and the late answer is a message", async () => {
    const { boss, worker } = await pair();
    const started = Date.now();
    const r = await worker.text("ask", { question: "Is it safe?", wait_seconds: 1 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(r.text).toMatch(/No answer yet from the orchestrator/);
    expect(r.text).toMatch(/do not guess/);
    const id = ticketId(r.text);
    expect(id).not.toBe("");
    await boss.text("answer", { ticket_id: id, answer: "Yes" });
    expect((await worker.text("inbox")).text).toContain(`Answer (ticket ${id}): Yes`);
  });

  it("reports a ticket that was cancelled while waiting", async () => {
    const { worker } = await pair();
    const waiting = worker.text("ask", { question: "q", wait_seconds: 5 });
    await new Promise((r) => setTimeout(r, 60));
    const [t] = [...daemon.tickets.values()];
    await daemon.client()["ticket.cancel"]({ sessionId: t?.fromSession, ticketId: t?.id } as never);
    expect((await waiting).text).toContain("is cancelled");
  });

  it("caps wait_seconds in the schema", async () => {
    const { worker } = await pair();
    const r = await worker.client
      .callTool({
        name: "ask",
        arguments: { question: "q", wait_seconds: ASK_MAX_WAIT_SECONDS + 1 },
      })
      .catch((e: unknown) => e);
    expect(JSON.stringify(r)).toMatch(/wait_seconds|too_big|120/);
  });

  it("ask can address another session by name", async () => {
    const { worker } = await pair();
    const reviewer = await startPeer();
    await reviewer.text("rename", { name: "reviewer" });
    const r = await worker.text("ask", { question: "Look at this?", to: "reviewer" });
    expect(r.text).toContain("Asked reviewer");
    expect((await reviewer.text("inbox")).text).toContain("Look at this?");
  });

  it("fails with a plain error when nobody holds the orchestrator role", async () => {
    const worker = await startPeer();
    const r = await worker.text("ask", { question: "q" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("orchestrator");
  });

  it("refuses an answer from the asker", async () => {
    const { worker } = await pair();
    const id = ticketId((await worker.text("ask", { question: "q" })).text);
    const r = await worker.text("answer", { ticket_id: id, answer: "me" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("own ticket");
  });
});

describe("ask to you", () => {
  it("opens a ticket addressed to the person at the computer", async () => {
    const worker = await startPeer();
    const r = await worker.text("ask", { question: "Ship it?", to: "you" });
    expect(r.isError).toBe(false);
    const listed = await worker.text("tickets");
    expect(listed.text).toContain("to the user");
  });
});

describe("formatTickets", () => {
  it("shows permission requests as such", () => {
    const me = { id: "ME" } as never;
    const text = formatTickets(
      [
        {
          id: "T1",
          fromSession: "W",
          toSession: "ME",
          kind: "permission",
          question: "Tool: Bash\nCommand: ls",
          status: "open",
          createdAt: new Date().toISOString(),
        } as never,
      ],
      new Map([["W", "worker"]]),
      me,
      Date.now(),
      1,
    );
    expect(text).toContain("[open, permission request] from worker to you");
    expect(text).toContain("Command: ls");
  });
});
