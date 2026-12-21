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

/** Non-English folder names and message text through the real daemon and MCP server. */
describe("non-English text end to end", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let a: FakeSession;
  let b: FakeSession;
  let nameA = "";
  let nameB = "";

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    a = await startFakeSession(t, "claude", makeRepo(t, "项目"));
    b = await startFakeSession(t, "codex", makeRepo(t, "Jürgen プロジェクト"));
    nameA = nameOf((await a.call("whoami")).text);
    nameB = nameOf((await b.call("whoami")).text);
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  it("names sessions from non-ASCII folders with valid names", () => {
    expect(nameA).toMatch(/^claude@workspace-[0-9a-f]{4}-1$/);
    expect(nameB).toBe("codex@jurgen-1");
  });

  it("delivers CJK, emoji and RTL text unchanged", async () => {
    const text = "请审查解析器 🚀👨‍👩‍👧 مرحبا — Привет, ünï";
    const sent = await a.call("send", { to: nameB, text });
    expect(sent.isError).toBe(false);
    const inbox = await b.call("inbox");
    expect(inbox.text).toContain(text);
  });

  it("limits a message by bytes: 20,000 CJK characters fit, 22,000 do not", async () => {
    const fits = await a.call("send", { to: nameB, text: "字".repeat(20_000) });
    expect(fits.isError).toBe(false);
    const tooBig = await a.call("send", { to: nameB, text: "字".repeat(22_000) });
    expect(tooBig.isError).toBe(true);
    expect((await b.call("inbox")).text).toContain("字".repeat(100));
  });

  it("tells a non-ASCII rename what a session name may hold", async () => {
    const r = await a.call("rename", { name: "项目-api" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/lowercase letters, digits/);
  });
});
