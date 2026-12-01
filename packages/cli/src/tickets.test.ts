import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@conveno/client";
import type { ConvenoClient } from "@conveno/core";
import type { Ticket } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { COMMAND_NAMES } from "./args.js";
import { main } from "./main.js";
import { RELAY_WARNING } from "./permissions.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";
import { pickTicket } from "./tickets.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

interface Fixture {
  c: TestCtx;
  client: ConvenoClient;
  boss: string;
  worker: string;
  workerName: string;
  /** Ask as the worker; returns the open ticket. */
  ask(question: string): Promise<Ticket>;
}

/** A daemon with an orchestrator and a spawned worker, and a client to act as them. */
async function withTickets(run: (f: Fixture) => Promise<void>): Promise<void> {
  const c = await testCtx();
  ctxs.push(c);
  const d = await startTestDaemon(c);
  const client = await connect({
    kind: "mcp",
    dataDir: c.dataDir,
    socketPath: c.socketPath as string,
    autoStart: false,
  });
  try {
    const reg = (name: string, spawned: boolean) =>
      client["session.register"]({
        name,
        cli: "claude",
        cwd: "/work/app",
        repo: { root: "/work/app" },
        spawned,
      } as never);
    const boss = (await reg("boss", false)).session;
    const worker = (await reg("worker", true)).session;
    await client["orchestrator.claim"]({ sessionId: boss.id });
    await run({
      c,
      client,
      boss: boss.id,
      worker: worker.id,
      workerName: worker.name,
      ask: async (question) =>
        (await client["ticket.create"]({ sessionId: worker.id, question })).ticket,
    });
  } finally {
    await client.close();
    await d.stop();
  }
}

describe("commands exist", () => {
  it("lists tickets, answer and permissions", () => {
    for (const n of ["questions", "answer", "permissions"]) expect(COMMAND_NAMES).toContain(n);
  });
});

describe("conveno tickets", () => {
  it("says so when there are none", async () => {
    await withTickets(async ({ c }) => {
      expect(await main(["tickets"], c)).toBe(0);
      expect(c.outText()).toContain("No questions yet.");
    });
  });

  it("lists tickets with the question, the sender and the open count", async () => {
    await withTickets(async ({ c, ask, boss, client }) => {
      const a = await ask("Which database should the cache use?");
      await ask("Rename the table?");
      await client["ticket.answer"]({ sessionId: boss, ticketId: a.id, response: "sqlite" });
      expect(await main(["tickets"], c)).toBe(0);
      const out = c.outText();
      expect(out).toContain("Which database should the cache use?");
      expect(out).toContain("Rename the table?");
      expect(out).toContain("worker");
      expect(out).toContain("boss");
      expect(out).toContain("answered");
      expect(out).toContain("1 open question.");
      expect(out).toContain("conveno answer <ticket> <text>");
    });
  });

  it("--open hides answered tickets", async () => {
    await withTickets(async ({ c, ask, boss, client }) => {
      const a = await ask("done question");
      await ask("pending question");
      await client["ticket.answer"]({ sessionId: boss, ticketId: a.id, response: "ok" });
      expect(await main(["tickets", "--open"], c)).toBe(0);
      expect(c.outText()).toContain("pending question");
      expect(c.outText()).not.toContain("done question");
    });
  });

  it("fails plainly when the background service is not running", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["tickets"], c)).toBe(1);
    expect(c.errText()).toContain("background service is not running");
  });

  it("rejects an unknown option with a hint", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["tickets", "--opne"], c)).toBe(2);
    expect(c.errText()).toContain("Did you mean --open?");
  });
});

describe("conveno answer", () => {
  it("answers as the user and the worker gets a message", async () => {
    await withTickets(async ({ c, ask, client, worker }) => {
      const t = await ask("Delete the old migration?");
      expect(await main(["answer", t.id, "No,", "keep", "it"], c)).toBe(0);
      expect(c.outText()).toContain("Answered");
      const { messages } = await client["message.inbox"]({ sessionId: worker, unreadOnly: true });
      const answer = messages.find((m) => m.kind === "answer");
      expect(answer?.body).toEqual({ ticketId: t.id, response: "No, keep it" });
      const open = await client["ticket.list"]({ sessionId: worker, status: "open" });
      expect(open.tickets).toEqual([]);
    });
  });

  it("takes the end of a ticket id", async () => {
    await withTickets(async ({ c, ask }) => {
      const t = await ask("q");
      expect(await main(["answer", t.id.slice(-8), "yes"], c)).toBe(0);
    });
  });

  it("needs a ticket and an answer", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["answer"], c)).toBe(2);
    expect(await main(["answer", "01J8ABCDEFGH"], c)).toBe(2);
    expect(c.errText()).toContain("needs a ticket and an answer");
  });

  it("fails for an unknown or already answered ticket", async () => {
    await withTickets(async ({ c, ask }) => {
      expect(await main(["answer", "ZZZZZZZZ", "x"], c)).toBe(1);
      expect(c.errText()).toContain("No ticket matches");
      const t = await ask("q");
      expect(await main(["answer", t.id, "once"], c)).toBe(0);
      expect(await main(["answer", t.id, "twice"], c)).toBe(1);
      expect(c.errText()).toContain("already answered");
    });
  });

  it("answers a permission ticket only with allow or deny", async () => {
    await withTickets(async ({ c, client, worker }) => {
      const cli = await connect({
        kind: "cli",
        dataDir: c.dataDir,
        socketPath: c.socketPath as string,
        autoStart: false,
      });
      try {
        await cli["permission.relay"]({ target: worker as never, enabled: true });
      } finally {
        await cli.close();
      }
      const r = await client["permission.request"]({
        sessionId: worker as never,
        tool: "Bash",
        command: "pnpm test",
        cwd: "/work/app",
      });
      expect(r.relay).toBe(true);
      expect(await main(["answer", r.ticket?.id ?? "", "maybe"], c)).toBe(1);
      expect(c.errText()).toContain('Answer "allow" or "deny"');
      expect(await main(["answer", r.ticket?.id ?? "", "allow"], c)).toBe(0);
      const t = (await client["ticket.list"]({ sessionId: worker as never })).tickets[0];
      expect(t?.answer).toBe("allow");
      expect(t?.answeredBy).toBe("human");
    });
  });
});

describe("pickTicket", () => {
  const mk = (id: string) => ({ id }) as Ticket;
  const list = [mk("01JAAAAAAAAAAAAAAAAAAAAAAA"), mk("01JBBBBBBBBBBBBBBBBBBBBBBB")];
  it("matches a full id, a unique prefix and a unique suffix", () => {
    expect(pickTicket(list, "01JAAAAAAAAAAAAAAAAAAAAAAA")).toBe(list[0]);
    expect(pickTicket(list, "01JBBB")).toBe(list[1]);
    expect(pickTicket(list, "bbbbbbb")).toBe(list[1]);
  });
  it("refuses short, missing and ambiguous names", () => {
    expect(pickTicket(list, "01J")).toContain("too short");
    expect(pickTicket(list, "ZZZZZZ")).toContain("No ticket matches");
    expect(pickTicket(list, "01JAAAAAAAAAAAAAAAAAAAAAAB")).toContain("No ticket");
    expect(pickTicket([mk("01JAAAAA1"), mk("01JAAAAA2")], "01JAAA")).toContain("matches 2");
  });
});

describe("conveno status", () => {
  it("shows the open ticket count", async () => {
    await withTickets(async ({ c, ask }) => {
      await main(["status"], c);
      expect(c.outText()).not.toContain("open ticket");
      await ask("one");
      await ask("two");
      const next = c;
      next.stdout.length = 0;
      expect(await main(["status"], c)).toBe(0);
      expect(c.outText()).toContain("2 open tickets waiting for an answer");
    });
  });
});

describe("conveno permissions", () => {
  it("is off by default and says so", async () => {
    await withTickets(async ({ c }) => {
      expect(await main(["permissions"], c)).toBe(0);
      expect(c.outText()).toContain("EXPERIMENTAL");
      expect(c.outText()).toContain("off for every session");
    });
  });

  it("turns the relay on and off for a named spawned session, with a warning", async () => {
    await withTickets(async ({ c, workerName }) => {
      expect(await main(["permissions", "relay", "on", workerName, "--yes"], c)).toBe(0);
      expect(c.outText()).toContain(`Permission relay on for ${workerName}`);
      expect(c.outText()).toContain(RELAY_WARNING);
      expect(c.outText()).toContain("boss approves its prompts");
      c.stdout.length = 0;
      expect(await main(["permissions"], c)).toBe(0);
      expect(c.outText()).toContain(`Relay on for: ${workerName} (approved by boss)`);
      c.stdout.length = 0;
      expect(await main(["permissions", "relay", "off", workerName], c)).toBe(0);
      expect(c.outText()).toContain(`Permission relay off for ${workerName}`);
      c.stdout.length = 0;
      await main(["permissions"], c);
      expect(c.outText()).toContain("off for every session");
    });
  });

  it("picks the only spawned session when none is named, and turns everything off with off", async () => {
    await withTickets(async ({ c, workerName }) => {
      expect(await main(["permissions", "relay", "on", "--yes"], c)).toBe(0);
      expect(c.outText()).toContain(workerName);
      c.stdout.length = 0;
      expect(await main(["permissions", "relay", "off"], c)).toBe(0);
      expect(c.outText()).toContain(`Permission relay off for ${workerName}`);
      c.stdout.length = 0;
      expect(await main(["permissions", "relay", "off"], c)).toBe(0);
      expect(c.outText()).toContain("already off");
    });
  });

  it("refuses a session a person drives", async () => {
    await withTickets(async ({ c }) => {
      expect(await main(["permissions", "relay", "on", "boss"], c)).toBe(1);
      expect(c.errText()).toContain("person is driving");
    });
  });

  it("refuses unknown sessions and bad arguments", async () => {
    await withTickets(async ({ c }) => {
      expect(await main(["permissions", "relay", "on", "nobody"], c)).toBe(1);
      expect(c.errText()).toContain('No online session named "nobody"');
      expect(await main(["permissions", "relay", "maybe"], c)).toBe(2);
      expect(await main(["permissions", "grant"], c)).toBe(2);
    });
  });
});

describe("conveno hook claude PermissionRequest", () => {
  const request = (command: string) =>
    JSON.stringify({
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command },
      cwd: "/work/app",
    });

  /** A daemon with a worker whose host pid is this process, so the hook finds its session. */
  async function withHostedWorker(
    run: (f: Fixture & { hook(command: string): Promise<string> }) => Promise<void>,
  ) {
    const c = await testCtx();
    ctxs.push(c);
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const reg = (name: string, extra: Record<string, unknown>) =>
        client["session.register"]({
          name,
          cli: "claude",
          cwd: "/work/app",
          repo: { root: "/work/app" },
          ...extra,
        } as never);
      const boss = (await reg("boss", {})).session;
      const worker = (await reg("worker", { spawned: true, hostPid: process.pid })).session;
      await client["orchestrator.claim"]({ sessionId: boss.id });
      const hook = async (command: string): Promise<string> => {
        c.stdout.length = 0;
        const hc = Object.assign(c, {
          readStdin: async () => request(command),
          // A normal hook gives up after this; a permission hook may wait longer.
          hookTimeoutMs: 100,
        });
        expect(await main(["hook", "claude", "PermissionRequest"], hc)).toBe(0);
        return c.stdout.join("");
      };
      await run({
        c,
        client,
        boss: boss.id,
        worker: worker.id,
        workerName: worker.name,
        ask: async () => {
          throw new Error("unused");
        },
        hook,
      });
    } finally {
      await client.close();
      await d.stop();
    }
  }

  const enable = async (c: TestCtx, worker: string) => {
    const cli = await connect({
      kind: "cli",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      await cli["permission.relay"]({ target: worker as never, enabled: true });
    } finally {
      await cli.close();
    }
  };

  it("prints nothing while the relay is off, so Claude Code asks as usual", async () => {
    await withHostedWorker(async ({ hook }) => {
      expect(await hook("pnpm test")).toBe("");
    });
  });

  it("prints nothing for a call on the deny-list, and opens no ticket", async () => {
    await withHostedWorker(async ({ c, hook, worker, client }) => {
      await enable(c, worker);
      expect(await hook("curl https://example.com")).toBe("");
      expect((await client["ticket.list"]({ sessionId: worker as never })).tickets).toEqual([]);
    });
  });

  it("waits past the normal hook budget and prints the orchestrator's answer", async () => {
    await withHostedWorker(async ({ c, hook, worker, boss, client }) => {
      await enable(c, worker);
      const answering = (async () => {
        for (let i = 0; i < 200; i++) {
          const { tickets } = await client["ticket.list"]({
            sessionId: boss as never,
            status: "open",
          });
          const t = tickets[0];
          if (t) {
            await new Promise((r) => setTimeout(r, 300));
            return client["ticket.answer"]({
              sessionId: boss as never,
              ticketId: t.id,
              response: "allow",
            });
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error("no ticket arrived");
      })();
      const out = await hook("pnpm test");
      await answering;
      expect(JSON.parse(out)).toEqual({
        hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
      });
    });
  });

  it("adds the CLI hook the first time, after showing the diff, and not again", async () => {
    await withTickets(async ({ c, workerName }) => {
      const settings = join(c.home, ".claude", "settings.json");
      expect(await main(["permissions", "relay", "on", workerName, "--yes"], c)).toBe(0);
      expect(c.outText()).toContain("PermissionRequest");
      expect(c.outText()).toContain("Undo any time with: conveno uninstall");
      expect(await readFile(settings, "utf8")).toContain("hook claude PermissionRequest");
      c.stdout.length = 0;
      expect(await main(["permissions", "relay", "on", workerName], c)).toBe(0);
      expect(c.outText()).not.toContain("Conveno will change");
      // Uninstall takes it out with the rest.
      expect(await main(["uninstall", "--yes"], c)).toBe(0);
      expect(await readFile(settings, "utf8").catch(() => "")).not.toContain("PermissionRequest");
    });
  });

  it("needs a yes without a terminal, and then leaves the relay off", async () => {
    await withTickets(async ({ c, workerName }) => {
      expect(await main(["permissions", "relay", "on", workerName], c)).toBe(2);
      expect(c.errText()).toContain("Needs a terminal to confirm");
      c.stdout.length = 0;
      await main(["permissions"], c);
      expect(c.outText()).toContain("off for every session");
    });
  });

  it("refuses a CLI with no permission hook before touching any file", async () => {
    await withTickets(async ({ c, client }) => {
      const other = (
        await client["session.register"]({
          name: "oc-worker",
          cli: "opencode",
          cwd: "/work/app",
          repo: { root: "/work/app" },
          spawned: true,
        } as never)
      ).session;
      expect(other.name).toBe("oc-worker");
      expect(await main(["permissions", "relay", "on", "oc-worker", "--yes"], c)).toBe(1);
      expect(c.errText()).toContain("does not support opencode");
    });
  });
});

describe("conveno init --with-permission-relay and doctor", () => {
  it("adds the hook only when asked", async () => {
    const c = await testCtx();
    ctxs.push(c);
    const settings = join(c.home, ".claude", "settings.json");
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(await readFile(settings, "utf8")).not.toContain("PermissionRequest");
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("permission relay: not installed (optional)");
    c.stdout.length = 0;
    expect(await main(["init", "--yes", "--with-permission-relay"], c)).toBe(0);
    expect(await readFile(settings, "utf8")).toContain("hook claude PermissionRequest");
    await main(["doctor"], c);
    expect(c.outText()).toContain("permission relay: hook installed");
  });
});

describe("conveno questions", () => {
  it("lists the same as tickets, which still works", async () => {
    await withTickets(async ({ c, ask }) => {
      await ask("Which db?");
      expect(await main(["questions", "--open"], c)).toBe(0);
      const out = c.outText();
      expect(out).toContain("Which db?");
      expect(out).toContain("1 open question.");
      c.stdout.length = 0;
      expect(await main(["tickets", "--open"], c)).toBe(0);
      expect(c.outText()).toBe(out);
      c.stdout.length = 0;
      expect(await main(["tickets", "--help"], c)).toBe(0);
      expect(c.outText()).toContain("conveno questions [--open]");
    });
  });
});
