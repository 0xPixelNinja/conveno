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

const opencode = {
  q0: {
    type: "string",
    title: "Color preference",
    description: "Which color do you prefer, Red or Blue?",
    oneOf: [
      { const: "Red", title: "Red", description: "Prefer the color red" },
      { const: "Blue", title: "Blue", description: "Prefer the color blue" },
    ],
  },
  q0_custom: {
    type: "string",
    title: "Color preference (other)",
    description: "Type your own answer",
  },
};
const agy = {
  q1: {
    type: "string",
    title: "Which color do you prefer?",
    oneOf: [
      { const: "1", title: "(Recommended) Red" },
      { const: "2", title: "Blue" },
    ],
  },
  q1_other: {
    type: "string",
    title: "Other",
    description: "Optional free-form answer to: Which color do you prefer?",
  },
};

describe("mapForm choice plus other", () => {
  for (const [name, props, key, other, pick] of [
    ["OpenCode", opencode, "q0", "q0_custom", "Blue"],
    ["Antigravity", agy, "q1", "q1_other", "2"],
  ] as const) {
    it(`shows one question for the ${name} form`, () => {
      const f = mapForm(form(props));
      expect(f?.options?.length).toBe(2);
      expect(f?.allowText).toBe(true);
      const ok = f as NonNullable<typeof f>;
      expect(answerElicitation(ok, { optionId: pick })).toEqual({
        action: "accept",
        content: { [key]: pick },
      });
      expect(answerElicitation(ok, { text: "Green" })).toEqual({
        action: "accept",
        content: { [other]: "Green" },
      });
    });
  }

  it("works when the text field comes first, and by title alone", () => {
    const f = mapForm(
      form({
        free: { type: "string", title: "Other" },
        pick: { type: "string", enum: ["a", "b"] },
      }),
    );
    expect(f?.allowText).toBe(true);
  });

  it("declines two plain fields, or a choice with an unrelated text field", () => {
    expect(mapForm(form({ a: { type: "string" }, b: { type: "string" } }))).toBeNull();
    expect(
      mapForm(
        form({
          c: { type: "string", enum: ["a"] },
          name: { type: "string", title: "Name" },
        }),
      ),
    ).toBeNull();
  });

  it("declines typed text when the choice is required", () => {
    const f = mapForm({
      ...form(opencode),
      requestedSchema: {
        type: "object",
        properties: opencode,
        required: ["q0"],
      },
    } as CreateElicitationRequest);
    expect(answerElicitation(f as NonNullable<typeof f>, { text: "x" })).toEqual({
      action: "decline",
    });
  });
});
