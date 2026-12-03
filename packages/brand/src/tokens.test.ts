import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tokens } from "./index.js";

describe("tokens", () => {
  it("matches brand/tokens.json", () => {
    const source = JSON.parse(
      readFileSync(new URL("../../../brand/tokens.json", import.meta.url), "utf8"),
    );
    expect(tokens).toEqual(source);
  });
});
