import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NOT_FROM_USER_NOTICE } from "@conveno/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type DaemonProc,
  type FakeSession,
  makeEnv,
  makeRepo,
  nameOf,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
} from "./harness.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI_BIN = join(here, "..", "..", "cli", "dist", "bin.js");

interface Ran {
  code: number;
  out: string;
  err: string;
}

const ticketIdIn = (text: string): string => /([0-9A-HJKMNP-TV-Z]{26})/.exec(text)?.[1] ?? "";

/** An orchestrator and a worker on one real daemon, and the built `conveno` for the person. */
describe("tickets against the real daemon", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let boss: FakeSession;
  let worker: FakeSession;
  let workerName = "";

  const conveno = (...args: string[]): Promise<Ran> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [CLI_BIN, ...args],
        {
          env: { ...process.env, ...t.env, NO_COLOR: "1" },
          windowsHide: true,
          timeout: 60_000,
        },
        (error, out, err) => {
          const code = typeof error?.code === "number" ? error.code : error ? 1 : 0;
          resolve({ code, out, err });
        },
      );
    });

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    boss = await startFakeSession(t, "claude", makeRepo(t, "lead"));
    worker = await startFakeSession(t, "codex", makeRepo(t, "task"));
    workerName = nameOf((await worker.call("whoami")).text);
    await boss.call("orchestrate");
  });

  afterAll(async () => {
    await Promise.all([boss?.close(), worker?.close()]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  it("ask without a wait returns a ticket id, and the orchestrator sees the question", async () => {
    const asked = await worker.call("ask", {
      question: "Use sqlite or postgres for the cache?",
      choices: ["sqlite", "postgres"],
    });
    expect(asked.isError).toBe(false);
    const id = ticketIdIn(asked.text);
    expect(id).not.toBe("");

    const list = await boss.call("tickets");
    expect(list.text).toContain(id);
    expect(list.text).toContain("Choices: sqlite | postgres");
    expect(list.text).toContain(NOT_FROM_USER_NOTICE);
    const inbox = await boss.call("inbox");
    expect(inbox.text).toContain(`Question (ticket ${id})`);

    // The person sees it too, through the real command.
    const status = await conveno("status");
    expect(status.out).toContain("1 open ticket waiting for an answer");
    const cli = await conveno("tickets", "--open");
    expect(cli.code).toBe(0);
    expect(cli.out).toContain("Use sqlite or postgres for the cache?");

    // The orchestrator answers; the worker gets a message.
    const answered = await boss.call("answer", { ticket_id: id, answer: "sqlite, keep it simple" });
    expect(answered.isError).toBe(false);
    const late = await worker.call("inbox");
    expect(late.text).toContain(`Answer (ticket ${id}): sqlite, keep it simple`);
    expect((await conveno("status")).out).not.toContain("open ticket");
  });

  it("ask with wait_seconds blocks until the person answers with conveno answer", async () => {
    const waiting = worker.call("ask", { question: "Drop the legacy table?", wait_seconds: 20 });
    let id = "";
    for (let i = 0; i < 60 && !id; i++) {
      id = /Ticket ([0-9A-Z]{26}) \[open/.exec((await boss.call("tickets")).text)?.[1] ?? "";
      if (!id) await new Promise((r) => setTimeout(r, 100));
    }
    expect(id).not.toBe("");
    const ran = await conveno("answer", id, "No,", "keep", "it");
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("Answered");
    const r = await waiting;
    expect(r.isError).toBe(false);
    expect(r.text).toContain(`Answer to ticket ${id} from the user`);
    expect(r.text).toContain("No, keep it");
    // Shown to the worker once: it is not delivered again as a message.
    expect((await worker.call("inbox")).text).not.toContain(`Answer (ticket ${id})`);
  });

  it("a wait that runs out returns the ticket id, and the late answer arrives as a message", async () => {
    const started = Date.now();
    const r = await worker.call("ask", { question: "Is the plan safe?", wait_seconds: 1 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(r.text).toContain("No answer yet");
    const id = ticketIdIn(r.text);
    expect(id).not.toBe("");
    await boss.call("answer", { ticket_id: id, answer: "Yes, go ahead" });
    const inbox = await worker.call("inbox");
    expect(inbox.text).toContain(`Answer (ticket ${id}): Yes, go ahead`);
    expect(inbox.text).toContain(NOT_FROM_USER_NOTICE);
  });

  it("the worker cannot answer its own ticket", async () => {
    const id = ticketIdIn((await worker.call("ask", { question: "Mine?" })).text);
    const r = await worker.call("answer", { ticket_id: id, answer: "yes" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("own ticket");
  });

  it("the permission relay refuses a session a person drives", async () => {
    const ran = await conveno("permissions", "relay", "on", workerName);
    expect(ran.code).toBe(1);
    expect(ran.err).toContain("person is driving");
    const list = await conveno("permissions");
    expect(list.out).toContain("off for every session");
  });
});
