import { describe, expect, it } from "vitest";
import { createEntry, deliveryStateOf, reportEntries, requeueEntries } from "./mailbox.js";
import { textMessage } from "./test-utils.js";

const T1 = "2026-11-27T10:00:00.000Z";
const T2 = "2026-11-27T10:00:05.000Z";

describe("delivery outcomes", () => {
  it("derives stored, delivered and read", () => {
    const e = createEntry(textMessage("hi"), T1);
    expect(deliveryStateOf(e)).toEqual({ state: "stored", at: T1 });
    expect(deliveryStateOf({ ...e, state: "delivered", deliveredAt: T2 })).toEqual({
      state: "delivered",
      at: T2,
    });
    expect(deliveryStateOf({ ...e, state: "acked", ackedAt: T2, outcome: "held" }).state).toBe(
      "read",
    );
  });

  it("takes a reported message out of the queue with its outcome", () => {
    const e = createEntry(textMessage("hi"), T1);
    const [held] = reportEntries([e], [e.message.id], "held", T2, "queued");
    expect(held).toMatchObject({ state: "delivered", outcome: "held", outcomeDetail: "queued" });
    expect(deliveryStateOf(held as never)).toEqual({ state: "held", at: T2, detail: "queued" });
    const [back] = reportEntries([held as never], [e.message.id], "delivered", T2);
    expect(back?.outcome).toBeUndefined();
    expect(back?.state).toBe("delivered");
  });

  it("changes nothing that needs no change", () => {
    const e = { ...createEntry(textMessage("hi"), T1), state: "delivered" as const };
    expect(reportEntries([e], [e.message.id], "delivered", T2)).toEqual([]);
    const refused = { ...e, outcome: "refused" as const };
    expect(reportEntries([refused], [e.message.id], "unknown", T2)).toEqual([]);
    expect(reportEntries([e], [], "unknown", T2)).toEqual([]);
  });

  it("does not requeue unknown or refused, but does requeue held", () => {
    const m = (o?: "held" | "refused" | "unknown") => ({
      ...createEntry(textMessage(o ?? "plain"), T1),
      state: "delivered" as const,
      ...(o ? { outcome: o } : {}),
    });
    const list = [m(), m("held"), m("refused"), m("unknown")];
    const r = requeueEntries(
      list,
      list.map((e) => e.message.id),
    );
    expect(r.changed.map((e) => e.message.body)).toEqual([{ text: "plain" }, { text: "held" }]);
    expect(r.changed.every((e) => e.state === "queued" && e.outcome === undefined)).toBe(true);
  });
});
