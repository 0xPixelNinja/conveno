import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_SESSION_ID, RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Harness, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

const repoDir = join(tmpdir(), "proj");
const text = (t: string) => ({ kind: "text", body: { text: t } });

async function peer(name: string) {
  const c = await h.authed("mcp");
  const { session } = await register(c, { name, repo: { root: repoDir }, cwd: repoDir });
  return { c, id: session.id };
}

describe("message.history", () => {
  it("returns what a session sent and received, oldest first, with the owner's messages", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    const b = await peer("beta");
    await a.c.call("message.send", { sessionId: a.id, to: "beta", ...text("1 a to b") });
    await b.c.call("message.send", { sessionId: b.id, to: "alpha", ...text("2 b to a") });
    await a.c.call("message.send", { sessionId: a.id, to: "you", ...text("3 a to you") });
    await app.call("owner.send", { to: "alpha", text: "4 you to a" });
    await app.call("owner.send", { to: "beta", text: "5 you to b" });

    const res = await app.call("message.history", { session: a.id });
    expect(res.more).toBe(false);
    expect(res.messages.map((m) => (m.body as { text: string }).text)).toEqual([
      "1 a to b",
      "2 b to a",
      "3 a to you",
      "4 you to a",
    ]);
    const owner = await app.call("message.history", { session: OWNER_SESSION_ID });
    expect(owner.messages.map((m) => (m.body as { text: string }).text)).toEqual([
      "3 a to you",
      "4 you to a",
      "5 you to b",
    ]);
  });

  it("pages newest first with limit and before, and sets more", async () => {
    const app = await h.authed("cli");
    const a = await peer("alpha");
    await peer("beta");
    for (let i = 1; i <= 5; i++) {
      await a.c.call("message.send", { sessionId: a.id, to: "beta", ...text(`m${i}`) });
    }
    const t = (r: { messages: { body: unknown }[] }) =>
      r.messages.map((m) => (m.body as { text: string }).text);
    const p1 = await app.call("message.history", { session: a.id, limit: 2 });
    expect(t(p1)).toEqual(["m4", "m5"]);
    expect(p1.more).toBe(true);
    const p2 = await app.call("message.history", {
      session: a.id,
      limit: 2,
      before: p1.messages[0]?.id as string,
    });
    expect(t(p2)).toEqual(["m2", "m3"]);
    expect(p2.more).toBe(true);
    const p3 = await app.call("message.history", {
      session: a.id,
      limit: 2,
      before: p2.messages[0]?.id as string,
    });
    expect(t(p3)).toEqual(["m1"]);
    expect(p3.more).toBe(false);
    const exact = await app.call("message.history", { session: a.id, limit: 5 });
    expect(exact.messages).toHaveLength(5);
    expect(exact.more).toBe(false);
  });

  it("fails for an unknown session and for non-cli connections", async () => {
    const app = await h.authed("cli");
    const r = await app.rpc("message.history", { session: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    const a = await peer("alpha");
    const denied = await a.c.rpc("message.history", { session: a.id });
    expect(denied.error?.code).toBe(RpcErrorCode.Unauthorized);
  });
});
