import type { CreateElicitationRequest } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { answerElicitation, mapForm } from "./elicitation.js";

const form = (
  properties: Record<string, unknown>,
  message = "Pick one",
): CreateElicitationRequest =>
  ({
    mode: "form",
    sessionId: "s",
    message,
    requestedSchema: { type: "object", properties },
  }) as CreateElicitationRequest;

describe("mapForm", () => {
  it("turns a titled single choice into options with effect other", () => {
    const f = mapForm(
      form({
        c: {
          type: "string",
          oneOf: [
            { const: "a", title: "Alpha" },
            { const: "b", title: "Beta" },
          ],
        },
      }),
    );
    expect(f?.options).toEqual([
      { id: "a", label: "Alpha", effect: "other" },
      { id: "b", label: "Beta", effect: "other" },
    ]);
    expect(f?.allowText).toBe(false);
    expect(answerElicitation(f as NonNullable<typeof f>, { optionId: "b" })).toEqual({
      action: "accept",
      content: { c: "b" },
    });
  });

  it("maps a yes or no field to a boolean", () => {
    const f = mapForm(form({ ok: { type: "boolean", title: "Go ahead" } }));
    expect(answerElicitation(f as NonNullable<typeof f>, { optionId: "false" })).toEqual({
      action: "accept",
      content: { ok: false },
    });
  });

  it("lets the person type for a string and a number", () => {
    const s = mapForm(form({ n: { type: "string" } }));
    expect(s?.allowText).toBe(true);
    expect(answerElicitation(s as NonNullable<typeof s>, { text: "hi" })).toEqual({
      action: "accept",
      content: { n: "hi" },
    });
    const n = mapForm(form({ n: { type: "integer" } }));
    expect(answerElicitation(n as NonNullable<typeof n>, { text: "4.7" })).toEqual({
      action: "accept",
      content: { n: 4 },
    });
    expect(answerElicitation(n as NonNullable<typeof n>, { text: "many" })).toEqual({
      action: "decline",
    });
  });

  it("returns null for what it cannot show", () => {
    expect(mapForm(form({}))).toBeNull();
    expect(mapForm(form({ a: { type: "string" }, b: { type: "string" } }))).toBeNull();
    expect(mapForm(form({ a: { type: "array", items: { type: "string" } } }))).toBeNull();
    expect(
      mapForm({ mode: "url", sessionId: "s", message: "m", elicitationId: "e", url: "u" } as never),
    ).toBeNull();
  });
});
