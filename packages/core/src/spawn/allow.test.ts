import { describe, expect, it } from "vitest";
import { type AllowRule, isAllowed } from "./allow.js";

const rules = (...r: AllowRule[]) => r;

describe("allow rules", () => {
  it("match by kind and title glob", () => {
    const r = rules({ kind: "read" }, { kind: "execute", title: "npm test*" });
    expect(isAllowed(r, { kind: "read", title: "Read src/a.ts" })).toBe(true);
    expect(isAllowed(r, { kind: "execute", title: "npm test --silent" })).toBe(true);
    expect(isAllowed(r, { kind: "execute", title: "rm -rf build" })).toBe(false);
    expect(isAllowed(r, { kind: "edit", title: "x" })).toBe(false);
    // A call with no kind is `other`.
    expect(isAllowed(r, { title: "x" })).toBe(false);
    expect(isAllowed(rules({ kind: "*" }), {})).toBe(true);
  });

  it("treats everything but * in a glob literally", () => {
    expect(
      isAllowed(rules({ kind: "execute", title: "a.b" }), { kind: "execute", title: "axb" }),
    ).toBe(false);
  });
});
