import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "@conveno/client";
import { ConvenoError } from "@conveno/core";
import { startDaemon } from "@conveno/daemon";
import { RpcErrorCode } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { AllowListPolicy, type AskPersonDeps, AskPersonPolicy } from "./permission.js";

const ask = (title: string, kind?: string) => ({
  toolCallId: "c1",
  title,
  ...(kind ? { kind } : {}),
  options: [
    { optionId: "yes", name: "Allow once", kind: "allow_once" },
    { optionId: "no", name: "Reject", kind: "reject_once" },
  ],
});

type Answer = Awaited<ReturnType<AskPersonDeps["ask"]>>["answer"];

const make = (answers: Answer[], unanswered: "deny" | "allow" = "deny", timeoutMs = 60_000) => {
  const asked: { title?: string; kind?: string; timeoutMs: number; unanswered: string }[] = [];
  const waiting: (string | null)[] = [];
  const policy = new AskPersonPolicy(new AllowListPolicy(() => false), {
    unanswered,
    timeoutMs,
    ask: async (p) => {
      asked.push(p);
      return { answer: answers.shift() ?? "unanswered" };
    },
    waiting: (t) => {
      waiting.push(t);
    },
  });
  return { policy, asked, waiting };
};
const signal = new AbortController().signal;

describe("AskPersonPolicy", () => {
  it("asks the person for what the inner policy denies, and allows on allow_once", async () => {
    const { policy, asked, waiting } = make(["allow_once"]);
    const d = await policy.decide(ask("rm -rf build", "execute"), signal);
    expect(d.allowed).toBe(true);
    expect(d.outcome).toEqual({ outcome: "selected", optionId: "yes" });
    expect(asked).toEqual([
      { title: "rm -rf build", kind: "execute", timeoutMs: 60_000, unanswered: "deny" },
    ]);
    expect(waiting).toEqual(["rm -rf build", null]);
  });

  it("does not ask when the inner policy allows", async () => {
    const policy = new AskPersonPolicy(new AllowListPolicy(() => false), {
      unanswered: "deny",
      ask: async () => {
        throw new Error("must not ask");
      },
    });
    expect((await policy.decide(ask("mcp_conveno_send", "other"), signal)).allowed).toBe(true);
  });

  it("remembers always for the same kind and title only", async () => {
    const { policy, asked } = make(["allow_always", "deny"]);
    expect((await policy.decide(ask("npm test", "execute"), signal)).allowed).toBe(true);
    expect((await policy.decide(ask("npm test", "execute"), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(1);
    const other = await policy.decide(ask("npm publish", "execute"), signal);
    expect(other.allowed).toBe(false);
    expect(other.why).toBe("denied by the user");
    expect(asked).toHaveLength(2);
    // The agent is told allow_once, never allow_always.
    const again = await policy.decide(ask("npm test", "execute"), signal);
    expect(again.outcome).toEqual({ outcome: "selected", optionId: "yes" });
  });

  it("denies when the person says no", async () => {
    const d = await make(["deny"]).policy.decide(ask("x", "execute"), signal);
    expect(d).toMatchObject({ allowed: false, why: "denied by the user" });
    expect(d.outcome).toEqual({ outcome: "selected", optionId: "no" });
  });

  it("follows the setting when nobody answers", async () => {
    const denied = await make(["unanswered"]).policy.decide(ask("x", "execute"), signal);
    expect(denied).toMatchObject({ allowed: false, why: "no answer in 1 min" });
    const allowed = await make(["unanswered"], "allow").policy.decide(ask("x", "execute"), signal);
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toContain("no answer in 1 min");
  });

  it("says the helper went offline when the ask ended that way", async () => {
    const denied = await make(["worker_offline"]).policy.decide(ask("x", "execute"), signal);
    expect(denied).toMatchObject({ allowed: false, why: "the helper went offline while waiting" });
    const allowed = await make(["worker_offline"], "allow").policy.decide(
      ask("x", "execute"),
      signal,
    );
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toContain("the helper went offline while waiting");
  });

  it("follows the setting when the service refuses to ask", async () => {
    const mk = (unanswered: "deny" | "allow") =>
      new AskPersonPolicy(new AllowListPolicy(() => false), {
        unanswered,
        ask: async () => {
          throw new ConvenoError(RpcErrorCode.LimitExceeded, "too many");
        },
      });
    const denied = await mk("deny").decide(ask("x", "execute"), signal);
    expect(denied).toMatchObject({ allowed: false, why: "nobody could be asked" });
    expect((await mk("allow").decide(ask("x", "execute"), signal)).allowed).toBe(true);
  });

  it("cancels when the turn is aborted while waiting, and clears the status", async () => {
    const ctl = new AbortController();
    const waiting: (string | null)[] = [];
    const policy = new AskPersonPolicy(new AllowListPolicy(() => false), {
      unanswered: "deny",
      ask: () => new Promise(() => undefined),
      waiting: (t) => {
        waiting.push(t);
      },
    });
    const p = policy.decide(ask("x", "execute"), ctl.signal);
    await new Promise((r) => setTimeout(r, 10));
    ctl.abort();
    expect((await p).outcome).toEqual({ outcome: "cancelled" });
    expect(waiting).toEqual(["x", null]);
  });

  it("names the user in the reason when they allowed or denied", async () => {
    const mk = (a: Answer) =>
      new AskPersonPolicy(new AllowListPolicy(() => false), {
        unanswered: "deny",
        ask: async () => ({ answer: a }),
      });
    expect((await mk("deny").decide(ask("x"), signal)).why).toBe("denied by the user");
    expect((await mk("allow_once").decide(ask("x"), signal)).reason).toBe(
      "allowed x (other): the user said yes",
    );
    expect((await mk("allow_always").decide(ask("x"), signal)).reason).toBe(
      "allowed x (other): the user said always",
    );
  });

  it("takes the request off the person's screen when the turn is cancelled", async () => {
    const ctl = new AbortController();
    let cleared = 0;
    const policy = new AskPersonPolicy(new AllowListPolicy(() => false), {
      unanswered: "deny",
      ask: () => new Promise(() => undefined),
      cancelled: () => {
        cleared++;
      },
    });
    const deciding = policy.decide(ask("x"), ctl.signal);
    ctl.abort();
    expect((await deciding).outcome).toEqual({ outcome: "cancelled" });
    expect(cleared).toBe(1);
  });
});

describe("AskPersonPolicy when the connection is lost", () => {
  const lost = () => {
    throw new Error("The connection to the Conveno daemon was lost while sending permission.ask.");
  };
  const mk = (
    replies: (() => Promise<{ answer: Answer }> | { answer: Answer })[],
    timeoutMs: number,
  ) => {
    const asked: number[] = [];
    const policy = new AskPersonPolicy(new AllowListPolicy(() => false), {
      unanswered: "allow",
      timeoutMs,
      retryMs: 10,
      ask: async (p) => {
        asked.push(p.timeoutMs);
        return (replies.shift() ?? lost)();
      },
    });
    return { policy, asked };
  };

  it("never approves, and denies once the time limit passes", async () => {
    const { policy, asked } = mk([], 100);
    const d = await policy.decide(ask("x", "execute"), signal);
    expect(d).toMatchObject({ allowed: false, why: "lost contact with Conveno while waiting" });
    expect(asked.length).toBeGreaterThan(1);
  });

  it("asks again with the time that is left, and takes the person's answer", async () => {
    const { policy, asked } = mk([lost, () => ({ answer: "allow_once" })], 60_000);
    expect((await policy.decide(ask("x", "execute"), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toBeLessThan(60_000);
    expect(asked[1]).toBeGreaterThan(0);
  });

  it("keeps the setting when the service reports no answer after reconnecting", async () => {
    const { policy } = mk([lost, () => ({ answer: "unanswered" })], 60_000);
    expect((await policy.decide(ask("x", "execute"), signal)).allowed).toBe(true);
  });

  it("does not approve on an error that follows the lost connection", async () => {
    const offline = () => {
      throw new ConvenoError(RpcErrorCode.NotFound, "offline");
    };
    const { policy } = mk([lost, offline, () => ({ answer: "deny" })], 60_000);
    const d = await policy.decide(ask("x", "execute"), signal);
    expect(d).toMatchObject({ allowed: false, why: "denied by the user" });
  });

  it("stops asking when the turn is cancelled", async () => {
    const ctl = new AbortController();
    const { policy, asked } = mk([], 0);
    const deciding = policy.decide(ask("x"), ctl.signal);
    await new Promise((r) => setTimeout(r, 50));
    ctl.abort();
    expect((await deciding).outcome).toEqual({ outcome: "cancelled" });
    const count = asked.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(asked.length).toBe(count);
  });

  it("does not approve when the real service goes away mid-question", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-ask-"));
    const socketPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\${dir.split(/[\\/]/).pop()}`
        : join(dir, "d.sock");
    const daemon = await startDaemon({ dataDir: dir, socketPath, sweepIntervalMs: 3_600_000 });
    const client = await connect({ kind: "cli", autoStart: false, dataDir: dir, socketPath });
    try {
      const { session } = await client["session.register"]({
        cli: "claude",
        cwd: dir,
        hostPid: process.pid,
      });
      const policy = new AskPersonPolicy(new AllowListPolicy(() => false), {
        unanswered: "allow",
        timeoutMs: 1_500,
        retryMs: 100,
        // The closed in-process service must not time the question out during the test.
        ask: (p) => client["permission.ask"]({ sessionId: session.id, ...p, timeoutMs: 600_000 }),
      });
      const deciding = policy.decide(ask("x", "execute"), signal);
      await new Promise((r) => setTimeout(r, 200));
      await daemon.close();
      expect((await deciding).allowed).toBe(false);
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close().catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
