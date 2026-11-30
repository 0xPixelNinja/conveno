import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index.js";

describe("@conveno/adapter-gemini", () => {
  it("exports its package name", () => {
    expect(PACKAGE_NAME).toBe("@conveno/adapter-gemini");
  });
});
