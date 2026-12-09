import type { ConvenoClient } from "@conveno/core";
import type { SessionId } from "@conveno/protocol";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliClient,
  type DaemonProc,
  type FakeSession,
  idOf,
  makeEnv,
  makeRepo,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
  waitFor,
} from "./harness.js";

/**
 * A helper's permission request shown as a question box in the lead's window: a real daemon, the
 * real MCP server over stdio, and an SDK client that declares form elicitation like a host does.
 */
describe("helper needs as a question box in the lead's window", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let lead: FakeSession;
  let helper: FakeSession;
  let helperId: SessionId;
  let adapter: ConvenoClient;
  let owner: ConvenoClient;
  /** What the person does with the next box. */
  let person: (req: ElicitRequest, signal: AbortSignal) => Promise<ElicitResult>;
  const boxes: { message: string; signal: AbortSignal }[] = [];

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    const repo = makeRepo(t, "app");
    lead = await startFakeSession(
      t,
      "claude",
      repo,
      {},
      {
        capabilities: { elicitation: { form: {} } },
        onElicit: (req, extra) => {
          boxes.push({ message: String(req.params.message), signal: extra.signal });
          return person(req, extra.signal);
        },
      },
    );
    helper = await startFakeSession(t, "codex", makeRepo(t, "api"));
    helperId = idOf((await helper.call("whoami")).text) as SessionId;
    expect((await lead.call("become_lead")).text).toContain("You are now the lead");
    adapter = await cliClient(t, "adapter");
    owner = await cliClient(t, "cli");
    // The helper works on a task from the lead: only then are its questions asked in the lead's window.
    const leadId = idOf((await lead.call("whoami")).text) as SessionId;
    await adapter["message.send"]({
      sessionId: leadId,
      to: helperId,
      kind: "text",
      body: { text: "Clean the build" },
    });
  });

  afterAll(async () => {
    await Promise.all([lead?.close(), helper?.close(), adapter?.close(), owner?.close()]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  const need = (id: string) => ({
    id,
    kind: "permission" as const,
    text: "Run rm -rf build",
    tool: "Bash",
    options: [
      { id: "ok", label: "Allow once", effect: "allow_once" as const },
      { id: "no", label: "Deny", effect: "deny" as const },
    ],
    answerable: "here" as const,
  });

  it("wakes the lead with a note, and the person's pick reaches the helper", async () => {
    const set = await adapter["needs.set"]({ sessionId: helperId, need: need("p1") });
    expect(set.need.askIn).toBeDefined();
    const inbox = await waitFor("the note", async () => {
      const r = await lead.call("inbox");
      return r.text.includes("show_need") && r.text;
    });
    expect(inbox).toContain("is waiting for the user: Bash: Run rm -rf build.");

    person = async (req) => {
      const schema = (req.params as { requestedSchema?: { required?: string[] } }).requestedSchema;
      expect(schema?.required).toEqual(["choice"]);
      return { action: "accept", content: { choice: "ok" } };
    };
    const r = await lead.call("show_need");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("The user allowed it once here for");
    expect(boxes.at(-1)?.message).toContain("asks permission: Bash: Run rm -rf build");
    const got = await adapter["needs.wait"]({ sessionId: helperId, id: "p1", timeoutMs: 1_000 });
    expect(got).toMatchObject({ outcome: "answered", answer: { optionId: "ok" } });
  });

  it("closes the box when the person answers on Conveno's screen first", async () => {
    await adapter["needs.set"]({ sessionId: helperId, need: need("p2") });
    person = (_req, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    const call = lead.call("show_need");
    await waitFor("the box", () => boxes.length === 2);
    await owner["needs.answer"]({
      sessionId: helperId,
      id: "p2",
      answer: { optionId: "no" },
      via: "tui",
    });
    const r = await call;
    expect(r.text).toContain("was answered in Conveno or in its own window.");
    await waitFor("the box to close", () => boxes[1]?.signal.aborted);
  });

  it("treats Esc as not here: the need stays open for Conveno's screen", async () => {
    await adapter["needs.set"]({ sessionId: helperId, need: need("p3") });
    person = async () => {
      // A person takes a moment; an instant close would look like a host refusal.
      await new Promise((r) => setTimeout(r, 1_200));
      return { action: "cancel" };
    };
    const r = await lead.call("show_need");
    expect(r.text).toContain("The user closed the box for");
    const { sessions } = await owner["session.list"]({ includeOffline: false });
    expect(sessions.find((s) => s.id === helperId)?.needsYou?.map((n) => n.id)).toEqual(["p3"]);
    // The person can still answer it on Conveno's screen.
    await owner["needs.answer"]({
      sessionId: helperId,
      id: "p3",
      answer: { optionId: "no" },
      via: "tui",
    });
  });
});
