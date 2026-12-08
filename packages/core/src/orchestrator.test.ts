import { type CliKind, RpcErrorCode } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { ConvenoError, NO_ORCHESTRATOR_MESSAGE } from "./errors.js";
import { claimOrchestrator, effectiveHolder, leadPresence } from "./orchestrator.js";
import { presenceOf, resolveRecipient } from "./recipient.js";
import { sess } from "./test-utils.js";

describe("orchestrator", () => {
  const a = sess("claude@api-1");
  const b = sess("codex@api-1");

  it("claims with no holder", () => {
    const r = claimOrchestrator(null, a.id, [a, b]);
    expect(r).toMatchObject({ orchestrator: a.id, previous: null });
    expect(r.notices.map((n) => [n.to, n.event])).toEqual([[a.id, "orchestrator.granted"]]);
  });
  it("takes the role from the holder and notifies both", () => {
    const r = claimOrchestrator(a.id, b.id, [a, b]);
    expect(r.previous).toBe(a.id);
    expect(r.notices.map((n) => n.to).sort()).toEqual([a.id, b.id].sort());
    expect(r.notices.find((n) => n.to === a.id)?.detail).toContain("codex@api-1");
  });
  it("is a no-op when you already hold it", () => {
    const r = claimOrchestrator(a.id, a.id, [a, b]);
    expect(r).toEqual({ orchestrator: a.id, previous: null, notices: [] });
  });
  it("keeps an away or offline holder: the lead is an assignment, not a presence", () => {
    const away = { ...a, awaySince: "2026-12-08T10:00:00.000Z" };
    const off = { ...a, status: "offline" as const };
    expect(effectiveHolder(away.id, [away, b])).toBe(away);
    expect(effectiveHolder(off.id, [off, b])).toBe(off);
    expect(leadPresence(away.id, [away, b])).toBe("away");
    expect(leadPresence(off.id, [off, b])).toBe("offline");
    expect(leadPresence(a.id, [a, b])).toBe("here");
    expect(leadPresence(null, [a, b])).toBe("none");
    const r = claimOrchestrator(off.id, b.id, [off, b]);
    expect(r.previous).toBe(off.id);
    expect(r.notices.map((n) => n.event).sort()).toEqual([
      "orchestrator.granted",
      "orchestrator.revoked",
    ]);
  });
  it("treats a retired or unknown holder as no holder", () => {
    const ended = { ...a, status: "offline" as const, retired: true };
    expect(effectiveHolder(ended.id, [ended, b])).toBeNull();
    expect(effectiveHolder(sess("ghost").id, [a, b])).toBeNull();
    expect(leadPresence(ended.id, [ended, b])).toBe("none");
  });
  it("lets the person make an away session the lead, but not a retired or unknown one", () => {
    const away = { ...b, awaySince: "2026-12-08T10:00:00.000Z" };
    expect(claimOrchestrator(null, away.id, [a, away]).orchestrator).toBe(away.id);
    const ended = { ...b, status: "offline" as const, retired: true };
    expect(() => claimOrchestrator(null, ended.id, [a, ended])).toThrow(ConvenoError);
    expect(() => claimOrchestrator(null, sess("x").id, [a])).toThrow(ConvenoError);
  });
});

describe("resolveRecipient", () => {
  const a = sess("claude@api-1");
  const b = sess("codex@api-1");
  const off = sess("gone@api-1", "offline");
  const all = [a, b, off];
  const fail = (to: string, holder = null as typeof a.id | null) => {
    try {
      resolveRecipient(to, all, holder);
    } catch (e) {
      return e as ConvenoError;
    }
    throw new Error("expected failure");
  };

  it("resolves by id and by name", () => {
    expect(resolveRecipient(a.id, all, null)).toBe(a);
    expect(resolveRecipient("codex@api-1", all, null)).toBe(b);
  });
  it("resolves orchestrator to the holder", () => {
    expect(resolveRecipient("orchestrator", all, b.id)).toBe(b);
  });
  it("uses the exact spec error when nobody holds the role", () => {
    const ended = { ...sess("old@api-1", "offline"), retired: true };
    for (const holder of [null, sess("ghost").id, ended.id]) {
      let e: ConvenoError | undefined;
      try {
        resolveRecipient("orchestrator", [...all, ended], holder);
      } catch (err) {
        e = err as ConvenoError;
      }
      expect(e?.code).toBe(RpcErrorCode.NotFound);
      expect(e?.message).toBe(NO_ORCHESTRATOR_MESSAGE);
    }
  });
  it("resolves away and offline sessions, so their mail is kept", () => {
    const away = { ...sess("away@api-1"), awaySince: "2026-12-08T10:00:00.000Z" };
    expect(resolveRecipient("gone@api-1", all, null)).toBe(off);
    expect(resolveRecipient(off.id, all, null)).toBe(off);
    expect(resolveRecipient("away@api-1", [...all, away], null)).toBe(away);
    expect(presenceOf(away)).toBe("away");
    expect(presenceOf(off)).toBe("offline");
    expect(presenceOf(a)).toBe("here");
  });
  it("resolves the lead while it is away or offline", () => {
    expect(resolveRecipient("lead", all, off.id)).toBe(off);
  });
  it("prefers the present session when a name is used twice, else the newest", () => {
    const old1 = sess("dup@api-1", "offline");
    const live = sess("dup@api-1");
    const old2 = sess("dup@api-1", "offline");
    expect(resolveRecipient("dup@api-1", [old1, live, old2], null)).toBe(live);
    expect(resolveRecipient("dup@api-1", [old1, old2], null)).toBe(old2);
  });
  it("reports ended and unknown recipients as NotFound", () => {
    const ended = { ...sess("done@api-1", "offline"), retired: true };
    expect(fail("nobody").message).toContain('No session named "nobody"');
    let e: ConvenoError | undefined;
    try {
      resolveRecipient("done@api-1", [...all, ended], null);
    } catch (err) {
      e = err as ConvenoError;
    }
    expect(e?.code).toBe(RpcErrorCode.NotFound);
    expect(e?.message).toContain("has ended");
  });
});

describe("resolveRecipient by tool name", () => {
  const withCli = (name: string, cli: CliKind, status: "idle" | "offline" = "idle") => ({
    ...sess(name, status),
    cli,
  });
  const me = withCli("claude@lead-1", "claude");
  const cx = withCli("codex@a-1", "codex");
  const ag = withCli("antigravity@a-1", "antigravity");

  it("sends to the one live session of that tool, in any plain spelling", () => {
    const other = withCli("claude@b-1", "claude");
    const all = [me, other, cx, ag];
    for (const to of ["claude", "Claude Code", "claude-code", " CLAUDE  code "]) {
      expect(resolveRecipient(to, all, null, me.id)).toBe(other);
    }
    expect(resolveRecipient("codex", all, null, me.id)).toBe(cx);
    for (const to of ["antigravity", "agy", "Antigravity CLI"]) {
      expect(resolveRecipient(to, all, null, me.id)).toBe(ag);
    }
  });
  it("calls background helpers helpers, not windows", () => {
    const a = { ...withCli("grok-r1", "grok"), helper: true };
    const b = { ...withCli("grok-r2", "grok"), helper: true };
    const w = withCli("grok@x-1", "grok");
    expect(() => resolveRecipient("grok", [a, b], null)).toThrow(
      "There are 2 Grok Build helpers: grok-r1, grok-r2. Pick one.",
    );
    expect(() => resolveRecipient("grok", [a, w], null)).toThrow(
      "There are 2 Grok Build windows and helpers: grok-r1, grok@x-1. Pick one.",
    );
  });
  it("lists the windows plainly when several match", () => {
    const a = withCli("claude@a-1", "claude");
    const b = withCli("claude@b-2", "claude");
    expect(() => resolveRecipient("claude", [a, b, cx], null)).toThrow(
      "There are 2 Claude Code windows: claude@a-1, claude@b-2. Pick one.",
    );
    // The sender is not counted: two others plus the sender is still two.
    expect(() => resolveRecipient("claude code", [me, a, b], null, me.id)).toThrow(/There are 2 /);
  });
  it("lets an exact session name win, even one that is a tool word", () => {
    const named = withCli("claude", "codex");
    const real = withCli("claude@a-1", "claude");
    expect(resolveRecipient("claude", [named, real], null)).toBe(named);
  });
  it("does not use the sender, an ended or an offline session", () => {
    const gone = { ...withCli("codex@z-1", "codex"), retired: true };
    const off = withCli("codex@y-1", "codex", "offline");
    expect(() => resolveRecipient("codex", [cx, gone, off], null, cx.id)).toThrow(
      /No session named "codex"/,
    );
    expect(() => resolveRecipient("grok", [me, cx], null)).toThrow(/No session named "grok"/);
  });
});
