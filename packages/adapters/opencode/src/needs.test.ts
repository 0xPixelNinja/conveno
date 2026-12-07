import { describe, expect, it } from "vitest";
import { formNeed, permissionNeed } from "./needs.js";

const permission = (over: Record<string, unknown> = {}) => ({
  id: "per_1",
  sessionID: "ses_1",
  action: "bash",
  resources: ["rm -rf build"],
  save: ["bash:rm *"],
  ...over,
});

describe("permissionNeed", () => {
  it("offers once, always and reject with their effects", () => {
    const m = permissionNeed(permission(), true);
    expect(m?.need).toEqual({
      id: "per_1",
      kind: "permission",
      text: "rm -rf build",
      options: [
        { id: "once", label: "Allow once", effect: "allow_once" },
        { id: "always", label: "Always allow", effect: "allow_always" },
        { id: "reject", label: "Deny", effect: "deny" },
      ],
      allowText: false,
      tool: "bash",
      answerable: "here",
    });
  });

  it("drops always when there is nothing to save", () => {
    for (const save of [undefined, []]) {
      const m = permissionNeed(permission({ save }), true);
      expect(m?.need.options?.map((o) => o.id)).toEqual(["once", "reject"]);
    }
  });

  it("text is the message, else the resources joined, else the action", () => {
    expect(permissionNeed(permission({ message: "Run the build?" }), true)?.need.text).toBe(
      "Run the build?",
    );
    expect(permissionNeed(permission({ resources: ["a", "b"] }), true)?.need.text).toBe("a\nb");
    expect(permissionNeed(permission({ resources: [] }), true)?.need.text).toBe("bash");
    expect(permissionNeed(permission({ resources: undefined }), true)?.need.text).toBe("bash");
  });

  it("tool is the action", () => {
    expect(permissionNeed(permission({ action: "edit" }), true)?.need.tool).toBe("edit");
  });

  it("is answerable here or in the window by canAnswer", () => {
    expect(permissionNeed(permission(), true)?.need.answerable).toBe("here");
    expect(permissionNeed(permission(), false)?.need.answerable).toBe("in-window");
  });

  it("maps the option id to a decision", () => {
    const m = permissionNeed(permission(), true);
    expect(m?.reply({ optionId: "once" })).toEqual({ permission: { decision: "once" } });
    expect(m?.reply({ optionId: "always" })).toEqual({ permission: { decision: "always" } });
    expect(m?.reply({ optionId: "reject" })).toEqual({ permission: { decision: "reject" } });
  });

  it("does not map always without save, unknown ids, or text", () => {
    const m = permissionNeed(permission({ save: [] }), true);
    expect(m?.reply({ optionId: "always" })).toBeUndefined();
    expect(m?.reply({ optionId: "maybe" })).toBeUndefined();
    expect(m?.reply({ text: "once" })).toBeUndefined();
    expect(m?.reply({})).toBeUndefined();
  });

  it("is undefined for a bad id or a request that is not one", () => {
    expect(permissionNeed(permission({ id: "has space" }), true)).toBeUndefined();
    expect(permissionNeed(permission({ id: "x".repeat(65) }), true)).toBeUndefined();
    expect(permissionNeed(permission({ id: "" }), true)).toBeUndefined();
    expect(permissionNeed(permission({ action: undefined }), true)).toBeUndefined();
    expect(permissionNeed(null, true)).toBeUndefined();
    expect(permissionNeed("x", true)).toBeUndefined();
  });

  it("clips a long text", () => {
    const m = permissionNeed(permission({ message: "x".repeat(5000) }), true);
    expect(m?.need.text.length).toBe(2000);
    expect(m?.need.text.endsWith("...")).toBe(true);
  });
});

const field = (over: Record<string, unknown> = {}) => ({
  key: "q0",
  title: "Pick a color",
  description: "Which color do you want to pick?",
  type: "string",
  options: [
    { value: "Red", label: "Red" },
    { value: "Blue", label: "Blue" },
  ],
  custom: true,
  ...over,
});

const form = (fields: unknown[], over: Record<string, unknown> = {}) => ({
  id: "frm_x",
  title: "Questions",
  metadata: { kind: "question" },
  fields,
  ...over,
});

describe("formNeed: the question form", () => {
  it("maps the real OpenCode 2.4.5 question form", () => {
    const m = formNeed(form([field()]), true);
    expect(m?.need).toEqual({
      id: "frm_x",
      kind: "question",
      text: "Pick a color\nWhich color do you want to pick?",
      options: [
        { id: "Red", label: "Red", effect: "other" },
        { id: "Blue", label: "Blue", effect: "other" },
      ],
      allowText: true,
      answerable: "here",
    });
  });

  it("answers with the picked option or typed text", () => {
    const m = formNeed(form([field()]), true);
    expect(m?.reply({ optionId: "Blue" })).toEqual({ form: { answer: { q0: "Blue" } } });
    expect(m?.reply({ text: "Green" })).toEqual({ form: { answer: { q0: "Green" } } });
    expect(m?.reply({ optionId: "Purple" })).toBeUndefined();
    expect(m?.reply({})).toBeUndefined();
  });

  it("custom false: no typed answer", () => {
    const m = formNeed(form([field({ custom: false })]), true);
    expect(m?.need.allowText).toBe(false);
    expect(m?.reply({ text: "Green" })).toBeUndefined();
    expect(m?.reply({ optionId: "Red" })).toEqual({ form: { answer: { q0: "Red" } } });
  });

  it("keeps a form title other than Questions", () => {
    const m = formNeed(form([field()], { title: "Setup" }), true);
    expect(m?.need.text).toBe("Setup\nPick a color\nWhich color do you want to pick?");
  });

  it("a plain string field with no options takes text", () => {
    const m = formNeed(form([{ key: "name", type: "string", title: "Your name" }]), true);
    expect(m?.need.allowText).toBe(true);
    expect(m?.need.options).toBeUndefined();
    expect(m?.need.answerable).toBe("here");
    expect(m?.reply({ text: "Ann" })).toEqual({ form: { answer: { name: "Ann" } } });
  });

  it("a boolean field is Yes or No with boolean answers", () => {
    const m = formNeed(form([{ key: "ok", type: "boolean", title: "Proceed?" }]), true);
    expect(m?.need.options).toEqual([
      { id: "true", label: "Yes", effect: "other" },
      { id: "false", label: "No", effect: "other" },
    ]);
    expect(m?.need.allowText).toBe(false);
    expect(m?.reply({ optionId: "true" })).toEqual({ form: { answer: { ok: true } } });
    expect(m?.reply({ optionId: "false" })).toEqual({ form: { answer: { ok: false } } });
    expect(m?.reply({ optionId: "maybe" })).toBeUndefined();
    expect(m?.reply({ text: "yes" })).toBeUndefined();
  });

  it("includes a hidden field's default in the answer", () => {
    const m = formNeed(
      form([field(), { key: "mode", type: "string", hidden: true, default: "fast" }]),
      true,
    );
    expect(m?.need.answerable).toBe("here");
    expect(m?.reply({ optionId: "Red" })).toEqual({
      form: { answer: { mode: "fast", q0: "Red" } },
    });
  });
});

describe("formNeed: shown in the window instead", () => {
  const inWindow = (m: ReturnType<typeof formNeed>) => {
    expect(m?.need.answerable).toBe("in-window");
    expect(m?.need.kind).toBe("question");
    expect(m?.need.options).toBeUndefined();
    expect(m?.need.allowText).toBe(false);
    expect(m?.reply({ optionId: "Red", text: "x" })).toBeUndefined();
  };

  it("a hidden field without a default", () => {
    inWindow(formNeed(form([field(), { key: "h", type: "string", hidden: true }]), true));
  });

  it("two visible fields", () => {
    inWindow(formNeed(form([field(), field({ key: "q1", title: "Second" })]), true));
  });

  it("unsupported types: multiselect, number, external", () => {
    for (const type of ["multiselect", "number", "external"]) {
      inWindow(formNeed(form([{ key: "q0", type, title: "T" }]), true));
    }
  });

  it("a field with `when` conditions", () => {
    inWindow(formNeed(form([field({ when: [{ key: "x", equals: "y" }] })]), true));
  });

  it("a secret-looking key, title or description", () => {
    inWindow(formNeed(form([{ key: "k", type: "string", title: "API key" }]), true));
    inWindow(formNeed(form([{ key: "password", type: "string", title: "Enter it" }]), true));
    inWindow(
      formNeed(form([{ key: "k", type: "string", title: "T", description: "Your token" }]), true),
    );
  });

  it("canAnswer false", () => {
    inWindow(formNeed(form([field()]), false));
  });

  it("more than 12 options", () => {
    const options = Array.from({ length: 13 }, (_, i) => ({ value: `v${i}`, label: `V${i}` }));
    inWindow(formNeed(form([field({ options })]), true));
    const twelve = Array.from({ length: 12 }, (_, i) => ({ value: `v${i}`, label: `V${i}` }));
    expect(formNeed(form([field({ options: twelve })]), true)?.need.answerable).toBe("here");
  });

  it("the window text names the question", () => {
    const m = formNeed(form([field()]), false);
    expect(m?.need.text).toBe("Pick a color\nWhich color do you want to pick?");
  });

  it("is undefined for a bad id, no fields or a broken field", () => {
    expect(formNeed(form([field()], { id: "bad id" }), true)).toBeUndefined();
    expect(formNeed(form([]), true)).toBeUndefined();
    expect(formNeed(form([{ type: "string" }]), true)).toBeUndefined();
    expect(formNeed(null, true)).toBeUndefined();
    expect(formNeed({ id: "frm_x" }, true)).toBeUndefined();
  });
});
