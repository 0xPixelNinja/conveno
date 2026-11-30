import { describe, expect, it } from "vitest";
import { beyondAgentReach, formatAllowRule, isAllowed, parseAllowPatterns } from "./allow.js";

const rules = (...p: string[]) => {
  const r = parseAllowPatterns(p);
  if (!r.ok) throw new Error(r.message);
  return r.rules;
};

describe("--allow patterns", () => {
  it("parses kinds and title globs, comma separated or repeated", () => {
    expect(rules("read,search", "execute:npm test*")).toEqual([
      { kind: "read" },
      { kind: "search" },
      { kind: "execute", title: "npm test*" },
    ]);
    expect(rules("").length).toBe(0);
    expect(rules("*").map(formatAllowRule)).toEqual(["*"]);
  });

  it("rejects unknown kinds and empty title patterns", () => {
    expect(parseAllowPatterns(["bash"])).toMatchObject({ ok: false });
    expect(parseAllowPatterns(["execute:"])).toMatchObject({ ok: false });
  });

  it("matches the kind, and the whole title against the glob", () => {
    const r = rules("read", "execute:npm test*");
    expect(isAllowed(r, { kind: "read", title: "Read src/a.ts" })).toBe(true);
    expect(isAllowed(r, { kind: "execute", title: "npm test --silent" })).toBe(true);
    expect(isAllowed(r, { kind: "execute", title: "npm test; rm -rf ~" })).toBe(true);
    expect(isAllowed(r, { kind: "execute", title: "rm -rf build" })).toBe(false);
    expect(isAllowed(r, { kind: "edit", title: "x" })).toBe(false);
    // A call with no kind is `other`, which only `*` or `other` allows.
    expect(isAllowed(r, { title: "x" })).toBe(false);
    expect(isAllowed(rules("*"), {})).toBe(true);
    // Regex characters in a title pattern are literal.
    expect(isAllowed(rules("execute:a.b"), { kind: "execute", title: "axb" })).toBe(false);
  });

  it("names the rules an agent may not grant", () => {
    expect(beyondAgentReach(rules("read,search,think"))).toEqual([]);
    expect(beyondAgentReach(rules("read,edit,*")).map(formatAllowRule)).toEqual(["edit", "*"]);
  });
});
