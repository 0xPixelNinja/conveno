import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "./store.js";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";
import { PERMISSION_TICKET_TTL_MS, TICKET_TTL_MS } from "./tickets.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

interface Peer {
  c: RawClient;
  id: string;
}

const repoDir = join(tmpdir(), "proj");

async function peer(name: string, over: Record<string, unknown> = {}): Promise<Peer> {
  const c = await h.authed("mcp");
  const { session } = await register(c, { name, repo: { root: repoDir }, cwd: repoDir, ...over });
  return { c, id: session.id };
}

async function orchestrator(): Promise<Peer> {
  const p = await peer("boss");
  await p.c.call("orchestrator.claim", { sessionId: p.id });
  return p;
}

describe("ticket.create", () => {
  it("opens a ticket and delivers a framed question to the orchestrator", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", {
      sessionId: w.id,
      question: "Which database?",
      options: ["sqlite", "postgres"],
    });
    expect(ticket).toMatchObject({
      status: "open",
      kind: "question",
      fromSession: w.id,
      toSession: boss.id,
      options: ["sqlite", "postgres"],
    });
    const inbox = await boss.c.call("message.inbox", { sessionId: boss.id });
    const m = inbox.messages.find((x) => x.kind === "question");
    expect(inbox.messages.filter((x) => x.kind === "question")).toHaveLength(1);
    expect(m?.kind).toBe("question");
    expect(bodyOf(m).ticketId).toBe(ticket.id);
    expect(m?.urgent).toBe(true);
    expect(m?.fromName).toBe("worker");
  });

  it("can address another session by name", async () => {
    await orchestrator();
    const w = await peer("worker");
    const peerB = await peer("reviewer");
    const { ticket } = await w.c.call("ticket.create", {
      sessionId: w.id,
      question: "Is this safe?",
      to: "reviewer",
    });
    expect(ticket.toSession).toBe(peerB.id);
  });

  it("fails plainly with no orchestrator, for the orchestrator itself, and for self", async () => {
    const w = await peer("worker");
    const none = await w.c.rpc("ticket.create", { sessionId: w.id, question: "q" });
    expect(none.error?.code).toBe(RpcErrorCode.NotFound);
    expect(none.error?.message).toContain("orchestrator");

    const boss = await orchestrator();
    const self = await boss.c.rpc("ticket.create", { sessionId: boss.id, question: "q" });
    expect(self.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(self.error?.message).toContain("no one above you");
    const named = await w.c.rpc("ticket.create", { sessionId: w.id, question: "q", to: "worker" });
    expect(named.error?.code).toBe(RpcErrorCode.InvalidParams);
  });

  it("emits ticket.created to the target only", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const other = await peer("other");
    await boss.c.call("events.subscribe", { sessionId: boss.id, topics: ["ticket.created"] });
    await other.c.call("events.subscribe", { sessionId: other.id, topics: ["ticket.created"] });
    await w.c.call("ticket.create", { sessionId: w.id, question: "q" });
    await boss.c.waitForEvents(1);
    expect(boss.c.events[0]?.event).toBe("ticket.created");
    await other.c.call("session.list", {});
    expect(other.c.events).toHaveLength(0);
  });
});

describe("ticket.answer", () => {
  it("answers and sends the answer to the asker as a message", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q?" });
    const done = await boss.c.call("ticket.answer", {
      sessionId: boss.id,
      ticketId: ticket.id,
      response: "use sqlite",
    });
    expect(done.ticket).toMatchObject({
      status: "answered",
      answer: "use sqlite",
      answeredBy: boss.id,
    });
    expect(done.ticket.answerMessageId).toBeDefined();
    const inbox = await w.c.call("message.inbox", { sessionId: w.id });
    const m = inbox.messages.find((x) => x.kind === "answer");
    expect(bodyOf(m)).toEqual({ ticketId: ticket.id, response: "use sqlite" });
    expect(m?.fromName).toBe("boss");
  });

  it("lets a person answer over a cli connection, and no one else without a session", async () => {
    await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q?" });
    const mcp = await h.authed("mcp");
    const denied = await mcp.rpc("ticket.answer", { ticketId: ticket.id, response: "x" });
    expect(denied.error?.code).toBe(RpcErrorCode.Unauthorized);
    const cli = await h.authed("cli");
    const done = await cli.call("ticket.answer", { ticketId: ticket.id, response: "do it" });
    expect(done.ticket.answeredBy).toBe("human");
    const inbox = await w.c.call("message.inbox", { sessionId: w.id });
    const answer = inbox.messages.find((x) => x.kind === "answer");
    expect(bodyOf(answer).response).toBe("do it");
    expect(answer?.fromName).toBeUndefined();
  });

  it("refuses a session that is not the target, and the asker itself", async () => {
    await orchestrator();
    const w = await peer("worker");
    const x = await peer("bystander");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q?" });
    const byX = await x.c.rpc("ticket.answer", {
      sessionId: x.id,
      ticketId: ticket.id,
      response: "ok",
    });
    expect(byX.error?.code).toBe(RpcErrorCode.Unauthorized);
    const self = await w.c.rpc("ticket.answer", {
      sessionId: w.id,
      ticketId: ticket.id,
      response: "ok",
    });
    expect(self.error?.code).toBe(RpcErrorCode.Unauthorized);
    expect(self.error?.message).toContain("own ticket");
  });

  it("follows the orchestrator role when it moves", async () => {
    await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q?" });
    const second = await peer("boss2");
    await second.c.call("orchestrator.claim", { sessionId: second.id });
    const r = await second.c.call("ticket.answer", {
      sessionId: second.id,
      ticketId: ticket.id,
      response: "fine",
    });
    expect(r.ticket.status).toBe("answered");
  });

  it("answers only an open ticket, once", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q?" });
    await boss.c.call("ticket.answer", { sessionId: boss.id, ticketId: ticket.id, response: "a" });
    const again = await boss.c.rpc("ticket.answer", {
      sessionId: boss.id,
      ticketId: ticket.id,
      response: "b",
    });
    expect(again.error?.code).toBe(RpcErrorCode.Conflict);
    const missing = await boss.c.rpc("ticket.answer", {
      sessionId: boss.id,
      ticketId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      response: "b",
    });
    expect(missing.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("queues the answer for an asker that went offline", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q?" });
    await w.c.call("session.unregister", { sessionId: w.id });
    await boss.c.call("ticket.answer", { sessionId: boss.id, ticketId: ticket.id, response: "a" });
    const w2 = await h.authed("mcp");
    await w2.call("session.register", {
      name: "worker",
      cli: "claude",
      cwd: repoDir,
    });
    // The queued answer stays with the original session row.
    const list = await boss.c.call("ticket.list", { sessionId: boss.id });
    expect(list.tickets[0]?.status).toBe("answered");
  });
});

describe("ticket.list and ticket.cancel", () => {
  it("lists tickets for the asker, the target and the orchestrator role, with the open count", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const x = await peer("bystander");
    const a = await w.c.call("ticket.create", { sessionId: w.id, question: "one" });
    await w.c.call("ticket.create", { sessionId: w.id, question: "two" });
    await boss.c.call("ticket.answer", {
      sessionId: boss.id,
      ticketId: a.ticket.id,
      response: "ok",
    });
    const forBoss = await boss.c.call("ticket.list", { sessionId: boss.id });
    expect(forBoss.tickets.map((t) => t.question)).toEqual(["two", "one"]);
    expect(forBoss.openCount).toBe(1);
    const open = await w.c.call("ticket.list", { sessionId: w.id, status: "open" });
    expect(open.tickets.map((t) => t.question)).toEqual(["two"]);
    const none = await x.c.call("ticket.list", { sessionId: x.id });
    expect(none.tickets).toEqual([]);
    const byId = await w.c.call("ticket.list", { sessionId: w.id, ticketId: a.ticket.id });
    expect(byId.tickets).toHaveLength(1);
  });

  it("lists every ticket for a cli connection and refuses an unscoped agent", async () => {
    await orchestrator();
    const w = await peer("worker");
    await w.c.call("ticket.create", { sessionId: w.id, question: "q" });
    const cli = await h.authed("cli");
    expect((await cli.call("ticket.list", {})).tickets).toHaveLength(1);
    const mcp = await h.authed("mcp");
    expect((await mcp.rpc("ticket.list", {})).error?.code).toBe(RpcErrorCode.Unauthorized);
  });

  it("cancels for the asker or a person, not for the target", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q" });
    const byBoss = await boss.c.rpc("ticket.cancel", { sessionId: boss.id, ticketId: ticket.id });
    expect(byBoss.error?.code).toBe(RpcErrorCode.Unauthorized);
    const done = await w.c.call("ticket.cancel", { sessionId: w.id, ticketId: ticket.id });
    expect(done.ticket.status).toBe("cancelled");
    const late = await boss.c.rpc("ticket.answer", {
      sessionId: boss.id,
      ticketId: ticket.id,
      response: "x",
    });
    expect(late.error?.code).toBe(RpcErrorCode.Conflict);
  });
});

describe("expiry and cleanup", () => {
  it("expires an old question and tells the asker; a late answer is refused", async () => {
    const boss = await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", { sessionId: w.id, question: "q" });
    h.clock.ms += TICKET_TTL_MS + 1_000;
    h.daemon.sweep();
    const t = (await w.c.call("ticket.list", { sessionId: w.id, ticketId: ticket.id })).tickets[0];
    expect(t?.status).toBe("expired");
    expect(t?.answer).toBeUndefined();
    const inbox = await w.c.call("message.inbox", { sessionId: w.id });
    const note = inbox.messages.find((m) => m.kind === "system");
    expect(bodyOf(note).event).toBe("ticket.expired");
    const late = await boss.c.rpc("ticket.answer", {
      sessionId: boss.id,
      ticketId: ticket.id,
      response: "x",
    });
    expect(late.error?.code).toBe(RpcErrorCode.Conflict);
  });

  it("forgetting the asker removes its tickets and closes tickets addressed to a forgotten session", async () => {
    await orchestrator();
    const w = await peer("worker");
    const rev = await peer("reviewer");
    await w.c.call("ticket.create", { sessionId: w.id, question: "to boss" });
    await w.c.call("ticket.create", { sessionId: w.id, question: "to rev", to: "reviewer" });
    await rev.c.call("session.unregister", { sessionId: rev.id });
    const cli = await h.authed("cli");
    await cli.call("session.forget", { ids: [rev.id] });
    const open = await cli.call("ticket.list", { status: "open" });
    expect(open.tickets.map((t) => t.question)).toEqual(["to boss"]);
    await w.c.call("session.unregister", { sessionId: w.id });
    await cli.call("session.forget", { ids: [w.id] });
    expect((await cli.call("ticket.list", {})).tickets).toEqual([]);
  });

  it("survives a restart", async () => {
    await orchestrator();
    const w = await peer("worker");
    const { ticket } = await w.c.call("ticket.create", {
      sessionId: w.id,
      question: "kept?",
      options: ["y", "n"],
    });
    await h.restart();
    const cli = await h.authed("cli");
    const list = await cli.call("ticket.list", {});
    expect(list.tickets[0]).toMatchObject({
      id: ticket.id,
      question: "kept?",
      options: ["y", "n"],
    });
  });

  it("migrates a database from before tickets existed", () => {
    const dir = mkdtempSync(join(tmpdir(), "convenod-mig-"));
    try {
      const store = new Store(join(dir, "c.db"));
      expect(store.migrationNames()).toContain("006_tickets");
      expect(store.tickets.relays()).toEqual([]);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe("permission relay", () => {
  async function relayWorker(over: Record<string, unknown> = {}) {
    const boss = await orchestrator();
    const w = await peer("worker", { spawned: true, ...over });
    const cli = await h.authed("cli");
    await cli.call("permission.relay", { target: w.id, enabled: true });
    return { boss, w, cli };
  }

  const bash = (id: string, command: string) => ({
    sessionId: id,
    tool: "Bash",
    command,
    cwd: repoDir,
  });

  it("is off by default and the daemon says so", async () => {
    await orchestrator();
    const w = await peer("worker", { spawned: true });
    const r = await w.c.call("permission.request", bash(w.id, "npm test"));
    expect(r.relay).toBe(false);
    expect(r.reason).toContain("off");
    const cli = await h.authed("cli");
    expect((await cli.call("permission.relay", {})).relays).toEqual([]);
  });

  it("only a cli connection switches it, and only for a spawned session", async () => {
    const boss = await orchestrator();
    const w = await peer("worker", { spawned: true });
    const human = await peer("human-driven");
    const agent = await h.authed("mcp");
    const byAgent = await agent.rpc("permission.relay", { target: w.id, enabled: true });
    expect(byAgent.error?.code).toBe(RpcErrorCode.Unauthorized);
    const cli = await h.authed("cli");
    const driven = await cli.rpc("permission.relay", { target: human.id, enabled: true });
    expect(driven.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(driven.error?.message).toContain("person is driving");
    expect((await cli.call("permission.relay", { target: w.id, enabled: true })).relays).toEqual([
      { session: w.id, approver: boss.id },
    ]);
    expect((await cli.call("permission.relay", { target: w.id, enabled: false })).relays).toEqual(
      [],
    );
  });

  it("needs an orchestrator to bind to, and not the worker itself", async () => {
    const w = await peer("worker", { spawned: true });
    const cli = await h.authed("cli");
    const none = await cli.rpc("permission.relay", { target: w.id, enabled: true });
    expect(none.error?.code).toBe(RpcErrorCode.NotFound);
    expect(none.error?.message).toContain("orchestrator");
    await w.c.call("orchestrator.claim", { sessionId: w.id });
    const self = await cli.rpc("permission.relay", { target: w.id, enabled: true });
    expect(self.error?.code).toBe(RpcErrorCode.InvalidParams);
  });

  it("only the orchestrator it was bound to approves, not one that takes the role later", async () => {
    const { boss, w } = await relayWorker();
    const usurper = await peer("usurper");
    await usurper.c.call("orchestrator.claim", { sessionId: usurper.id });
    const r = await w.c.call("permission.request", bash(w.id, "pnpm test"));
    expect(r.ticket?.toSession).toBe(boss.id);
    const byUsurper = await usurper.c.rpc("ticket.answer", {
      sessionId: usurper.id,
      ticketId: r.ticket?.id,
      response: "allow",
    });
    expect(byUsurper.error?.code).toBe(RpcErrorCode.Unauthorized);
    // The role holder does not see it as theirs either.
    const seen = await usurper.c.call("ticket.list", { sessionId: usurper.id });
    expect(seen.tickets).toEqual([]);
    const ok = await boss.c.call("ticket.answer", {
      sessionId: boss.id,
      ticketId: r.ticket?.id,
      response: "deny",
    });
    expect(ok.ticket.answer).toBe("deny");
  });

  it("keeps the request local while the bound orchestrator is offline", async () => {
    const { boss, w } = await relayWorker();
    await boss.c.call("session.unregister", { sessionId: boss.id });
    const r = await w.c.call("permission.request", bash(w.id, "pnpm test"));
    expect(r.relay).toBe(false);
    expect(r.reason).toContain("not online");
  });

  it("turns an in-repo command into an open permission ticket for the orchestrator", async () => {
    const { boss, w } = await relayWorker();
    const r = await w.c.call("permission.request", bash(w.id, "pnpm test"));
    expect(r.relay).toBe(true);
    expect(r.ticket).toMatchObject({
      kind: "permission",
      options: ["allow", "deny"],
      toSession: boss.id,
      status: "open",
    });
    expect(r.ticket?.question).toContain("Command: pnpm test");
    expect(r.ticket?.question).toContain("worker (claude)");
    const inbox = await boss.c.call("message.inbox", { sessionId: boss.id });
    expect(inbox.messages.some((m) => m.kind === "question")).toBe(true);
  });

  it("keeps deny-listed calls local", async () => {
    const { w } = await relayWorker();
    for (const command of [
      "curl https://example.com",
      "cat ~/.ssh/id_rsa",
      "rm -rf /etc",
      "git push origin main",
    ]) {
      const r = await w.c.call("permission.request", bash(w.id, command));
      expect(r.relay, command).toBe(false);
      expect(r.ticket).toBeUndefined();
    }
    const none = await w.c.call("ticket.list", { sessionId: w.id, status: "open" });
    expect(none.tickets).toEqual([]);
  });

  it("answers only allow or deny, and the answer reaches the poller, not the worker's inbox", async () => {
    const { boss, w } = await relayWorker();
    const r = await w.c.call("permission.request", bash(w.id, "pnpm test"));
    const id = r.ticket?.id ?? "";
    const bad = await boss.c.rpc("ticket.answer", {
      sessionId: boss.id,
      ticketId: id,
      response: "sure, go ahead",
    });
    expect(bad.error?.code).toBe(RpcErrorCode.InvalidParams);
    const ok = await boss.c.call("ticket.answer", {
      sessionId: boss.id,
      ticketId: id,
      response: " ALLOW ",
    });
    expect(ok.ticket.answer).toBe("allow");
    const inbox = await w.c.call("message.inbox", { sessionId: w.id });
    expect(inbox.messages.filter((m) => m.kind === "answer")).toEqual([]);
  });

  it("does not let the worker answer its own permission ticket", async () => {
    const { w } = await relayWorker();
    const r = await w.c.call("permission.request", bash(w.id, "pnpm test"));
    const self = await w.c.rpc("ticket.answer", {
      sessionId: w.id,
      ticketId: r.ticket?.id,
      response: "allow",
    });
    expect(self.error?.code).toBe(RpcErrorCode.Unauthorized);
  });

  it("expires an unanswered permission ticket quickly and clears the relay with the session", async () => {
    const { w, cli } = await relayWorker();
    const r = await w.c.call("permission.request", bash(w.id, "pnpm test"));
    h.clock.ms += PERMISSION_TICKET_TTL_MS + 1_000;
    h.daemon.sweep();
    const t = (await w.c.call("ticket.list", { sessionId: w.id, ticketId: r.ticket?.id }))
      .tickets[0];
    expect(t?.status).toBe("expired");
    await w.c.call("session.unregister", { sessionId: w.id });
    await cli.call("session.forget", { ids: [w.id] });
    expect((await cli.call("permission.relay", {})).relays).toEqual([]);
  });

  it("caps open permission requests per session", async () => {
    const { w } = await relayWorker();
    for (let i = 0; i < 5; i++) {
      expect((await w.c.call("permission.request", bash(w.id, `pnpm test ${i}`))).relay).toBe(true);
    }
    const capped = await w.c.call("permission.request", bash(w.id, "pnpm test 6"));
    expect(capped.relay).toBe(false);
    expect(capped.reason).toContain("Too many");
  });
});
