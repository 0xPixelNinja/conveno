import { describe, expect, it } from "vitest";
import { columns } from "./fmt.js";

describe("columns with wide text", () => {
  it("aligns by cells, not code units", () => {
    const rows = columns([
      ["名前", "x"],
      ["ab", "y"],
      ["😀", "z"],
    ]);
    expect(rows).toEqual(["名前  x", "ab    y", "😀    z"]);
  });
});
