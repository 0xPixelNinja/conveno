import { describe, expect, it } from "vitest";
import {
  ackEntries,
  advanceEntry,
  createEntry,
  isUnread,
  MAILBOX_STATES,
  type MailboxEntry,
  markDelivered,
  orderEntries,
  pendingForInjection,
  previewOf,
  readDelivered,
  readInbox,
  takeWithinBytes,
  takeWithinChars,
} from "./mailbox.js";
import { formatHookContext, renderBody } from "./message-format.js";
import { rng, textMessage } from "./test-utils.js";

const T1 = "2026-11-27T10:00:00.000Z";
const T2 = "2026-11-27T10:00:01.000Z";
const mk = (text: string, urgent = false) => createEntry(textMessage(text, { urgent }), T1);

describe("state machine", () => {
  it("moves forward and stamps each step", () => {
    const e = advanceEntry(advanceEntry(mk("a"), "delivered", T1), "read", T2);
    expect(e).toMatchObject({ state: "read", deliveredAt: T1, readAt: T2 });
    expect(e.ackedAt).toBeUndefined();
  });
  it("fills skipped stamps when jumping ahead", () => {
    const e = advanceEntry(mk("a"), "acked", T2);
    expect(e).toMatchObject({ state: "acked", deliveredAt: T2, readAt: T2, ackedAt: T2 });
  });
  it("never moves backwards (property)", () => {
    const r = rng(3);
    for (let i = 0; i < 200; i++) {
      let e = mk("x");
      let max = 0;
      for (let k = 0; k < 6; k++) {
        const to = MAILBOX_STATES[Math.floor(r() * 4)] as (typeof MAILBOX_STATES)[number];
        e = advanceEntry(e, to, T2);
        max = Math.max(max, MAILBOX_STATES.indexOf(to));
        expect(MAILBOX_STATES.indexOf(e.state)).toBe(max);
      }
    }
  });
  it("treats only queued as unread; hook-delivered messages were already shown", () => {
    expect(isUnread(mk("a"))).toBe(true);
    expect(isUnread(advanceEntry(mk("a"), "delivered", T1))).toBe(false);
    expect(isUnread(advanceEntry(mk("a"), "read", T1))).toBe(false);
  });
});

describe("ordering", () => {
  it("puts urgent first, then oldest first (property)", () => {
    const r = rng(11);
    const entries = Array.from({ length: 60 }, (_, i) => mk(`m${i}`, r() < 0.3));
    const ordered = orderEntries(entries);
    const firstNormal = ordered.findIndex((e) => !e.message.urgent);
    expect(ordered.slice(firstNormal).every((e) => !e.message.urgent)).toBe(true);
    for (const group of [
      ordered.filter((e) => e.message.urgent),
      ordered.filter((e) => !e.message.urgent),
    ]) {
      const ids = group.map((e) => e.message.id);
      expect(ids).toEqual([...ids].sort());
    }
  });
});

describe("inbox", () => {
  const entries = [mk("a"), mk("b", true), mk("c"), mk("d")];

  it("returns unread by default, urgent first, limited, and marks them read", () => {
    const r = readInbox(entries, { unreadOnly: true, limit: 2 }, T2);
    expect(r.returned.map((e) => (e.message.kind === "text" ? e.message.body.text : ""))).toEqual([
      "b",
      "a",
    ]);
    expect(r.returned.every((e) => e.state === "read")).toBe(true);
    expect(r.unreadCount).toBe(2);
    expect(r.entries.filter((e) => e.state === "queued")).toHaveLength(2);
  });
  it("with newest, returns the newest page oldest first, ignoring urgency", () => {
    const r = readInbox(entries, { unreadOnly: false, limit: 2, newest: true }, T2);
    expect(r.returned.map((e) => (e.message.kind === "text" ? e.message.body.text : ""))).toEqual([
      "c",
      "d",
    ]);
    expect(r.unreadCount).toBe(2);
  });
  it("hides read messages when unreadOnly, shows them otherwise", () => {
    const first = readInbox(entries, { unreadOnly: true, limit: 20 }, T2);
    expect(readInbox(first.entries, { unreadOnly: true, limit: 20 }, T2).returned).toHaveLength(0);
    expect(readInbox(first.entries, { unreadOnly: false, limit: 20 }, T2).returned).toHaveLength(4);
  });
  it("does not downgrade acked messages", () => {
    const acked = ackEntries(entries, [entries[0]?.message.id as never], T2).entries;
    const r = readInbox(acked, { unreadOnly: false, limit: 20 }, T2);
    expect(r.entries.find((e) => e.message.id === entries[0]?.message.id)?.state).toBe("acked");
  });
});

describe("size cap", () => {
  const big = (n: number) => Array.from({ length: n }, (_, i) => mk(`${i}`.padEnd(60_000, "x")));

  it("takes a prefix that fits and always at least one entry", () => {
    const all = orderEntries(big(20));
    expect(takeWithinBytes(all, 900_000).length).toBeLessThan(20);
    expect(takeWithinBytes(all, 900_000).length).toBeGreaterThan(10);
    expect(takeWithinBytes(all, 10)).toHaveLength(1);
    expect(takeWithinBytes([], 10)).toHaveLength(0);
  });
  it("inbox marks only the messages it returns", () => {
    const r = readInbox(big(20), { unreadOnly: true, limit: 200, maxBytes: 900_000 }, T2);
    expect(r.returned.length).toBeLessThan(20);
    expect(r.entries.filter((e) => e.state === "read")).toHaveLength(r.returned.length);
    expect(r.unreadCount).toBe(20 - r.returned.length);
  });
});

describe("injection and ack", () => {
  it("injects only queued entries and marks them delivered", () => {
    const entries = [mk("a"), mk("b")];
    const pending = pendingForInjection(entries);
    expect(pending).toHaveLength(2);
    const after = markDelivered(
      entries,
      pending.map((e) => e.message.id),
      T2,
    );
    expect(after.every((e) => e.state === "delivered")).toBe(true);
    expect(pendingForInjection(after)).toHaveLength(0);
    const unread = readInbox(after, { unreadOnly: true, limit: 20 }, T2);
    expect(unread.returned).toHaveLength(0);
    expect(unread.unreadCount).toBe(0);
    expect(readInbox(after, { unreadOnly: false, limit: 20 }, T2).returned).toHaveLength(2);
  });
  it("counts acks once and ignores unknown ids", () => {
    const entries = [mk("a"), mk("b")];
    const ids = [entries[0]?.message.id, textMessage("zz").id] as never[];
    const first = ackEntries(entries, ids, T2);
    expect(first.acked).toBe(1);
    expect(ackEntries(first.entries, ids, T2).acked).toBe(0);
  });
});

describe("takeWithinChars", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const entry = (text: string) => createEntry(textMessage(text), at);
  const render = (ms: Parameters<typeof formatHookContext>[0]) => formatHookContext(ms);

  it("takes the longest prefix whose framed text fits", () => {
    const all = ["a", "b", "c"].map((ch) => entry(ch.repeat(3_000)));
    const r = takeWithinChars(all, 9_000, render);
    expect(r.taken).toHaveLength(2);
    expect(r.preview).toBeUndefined();
    expect(render(r.taken.map((e) => e.message)).length).toBeLessThanOrEqual(9_000);
    expect(takeWithinChars(all, 1_000_000, render).taken).toHaveLength(3);
    expect(takeWithinChars([], 9_000, render)).toEqual({ taken: [] });
  });

  it("previews a first message that alone does not fit, taking nothing", () => {
    const first = entry("q".repeat(30_000));
    const r = takeWithinChars([first, entry("small")], 9_000, render);
    expect(r.taken).toEqual([]);
    const preview = r.preview;
    if (!preview) throw new Error("no preview");
    expect(preview.id).toBe(first.message.id);
    const text = render([preview]);
    expect(text.length).toBeLessThanOrEqual(9_000);
    expect(text.length).toBeGreaterThan(8_000);
    expect(renderBody(preview)).toContain("30000 characters");
  });

  it("fits a preview whose body is full of backticks, which widen the fence", () => {
    const m = textMessage(`${"`".repeat(50)}${"z".repeat(20_000)}`);
    for (const max of [1_000, 2_000, 9_000]) {
      expect(render([previewOf(m, max, render)]).length).toBeLessThanOrEqual(max);
    }
  });
});

describe("readDelivered", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const mk = (id: string, state: MailboxEntry["state"], outcome?: MailboxEntry["outcome"]) => ({
    ...createEntry({ id } as never, at),
    state,
    ...(outcome ? { outcome } : {}),
  });
  it("reads delivered entries, stamps readAt, and skips the rest", () => {
    const entries = [
      mk("a", "delivered"),
      mk("b", "delivered", "delivered"),
      mk("c", "delivered", "held"),
      mk("d", "delivered", "unknown"),
      mk("e", "delivered", "refused"),
      mk("f", "queued"),
      mk("g", "acked"),
    ];
    const changed = readDelivered(entries, at);
    expect(changed.map((e) => e.message.id)).toEqual(["a", "b"]);
    expect(changed.every((e) => e.state === "read" && e.readAt === at)).toBe(true);
    expect(readDelivered(entries, at, ["b" as never]).map((e) => e.message.id)).toEqual(["b"]);
  });
});
