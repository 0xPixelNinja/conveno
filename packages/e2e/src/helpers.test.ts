import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliClient,
  type DaemonProc,
  type FakeSession,
  makeEnv,
  makeRepo,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
  waitFor,
} from "./harness.js";

/**
 * Helpers a window started, against a real daemon. A helper here is a session an ACP host would
 * register: started by the window, run in the background, driven through the daemon's own calls.
 */
describe("helpers and their starter", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let starter: FakeSession;
  let other: FakeSession;
  let tui: Awaited<ReturnType<typeof cliClient>>;
  let adapter: Awaited<ReturnType<typeof cliClient>>;
  let starterId = "";
  let n = 0;

  const startHelper = async (starterOf = starterId) => {
    const name = `helper-${++n}`;
    const { session } = await adapter["session.register"]({
      name,
      cli: "codex",
      cwd: t.root,
      spawned: true,
      acp: true,
      startedBy: starterOf as never,
    });
    return session;
  };
  const turn = async (id: typeof starterId, finalText: string) => {
    await adapter["turn.start"]({ sessionId: id as never });
    await adapter["turn.end"]({
      sessionId: id as never,
      outcome: "completed",
      finalText,
    });
  };
  const rows = async () => (await tui["session.list"]({ includeOffline: true })).sessions;
  const statusOf = async (id: string) => (await rows()).find((s) => s.id === id)?.status;
  const finishedNotes = async (sessionId: string) =>
    (
      await tui["message.inbox"]({ sessionId: sessionId as never, unreadOnly: false, limit: 50 })
    ).messages.filter((m) => m.finished !== undefined);

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    starter = await startFakeSession(t, "claude", makeRepo(t, "starter"));
    other = await startFakeSession(t, "claude", makeRepo(t, "other"));
    adapter = await cliClient(t, "adapter");
    tui = await cliClient(t, "cli");
    starterId = ((await rows()).find((s) => s.name === "claude@starter-1")?.id ?? "") as string;
  });

  afterAll(async () => {
    await Promise.all([starter?.close(), other?.close(), adapter?.close(), tui?.close()]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  it("the starter gets one note when a helper finishes", async () => {
    const helper = await startHelper();
    await turn(helper.id, "All 12 tests pass.");
    const inbox = await starter.call("inbox");
    expect(inbox.text).toContain(`${helper.name} finished`);
    expect(inbox.text).toContain("All 12 tests pass.");

    // The same idle reported again adds nothing.
    await adapter["turn.end"]({
      sessionId: helper.id,
      outcome: "completed",
      finalText: "All 12 tests pass.",
    });
    expect(await finishedNotes(starterId)).toHaveLength(1);
  });

  it("stop_helper stops a helper the window started", async () => {
    const helper = await startHelper();
    const res = await starter.call("stop_helper", { helper: helper.name });
    expect(res.isError).toBe(false);
    expect(res.text).toContain(`Stopped ${helper.name}`);
    expect(await statusOf(helper.id)).toBe("offline");
  });

  it("stop_helper refuses a helper another window started", async () => {
    const helper = await startHelper();
    const res = await other.call("stop_helper", { helper: helper.name });
    expect(res.isError).toBe(true);
    expect(await statusOf(helper.id)).not.toBe("offline");
  });

  it("an idle helper stops when its starter's window closes", async () => {
    const own = await startFakeSession(t, "codex", makeRepo(t, "closing"));
    const ownId = ((await rows()).find((s) => s.name === "codex@closing-1")?.id ?? "") as string;
    const helper = await startHelper(ownId);
    expect(await statusOf(helper.id)).toBe("idle");
    await own.close();
    await waitFor("the helper to stop", async () => (await statusOf(helper.id)) === "offline");
  });
});
