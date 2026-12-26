import { describe, expect, it } from "vitest";
import { closingLine } from "./run.js";

describe("closingLine", () => {
  it("says whether Conveno still runs, and how to change that", () => {
    expect(closingLine("ready")).toBe(
      "Conveno is still running, so your AI tools stay connected. To stop it: conveno daemon stop",
    );
    expect(closingLine("stopped")).toBe(
      "Conveno is stopped. Your AI tools can't reach each other. To start it: conveno daemon start",
    );
  });

  it("says nothing when the app does not know", () => {
    for (const c of ["connecting", "daemon-down", "error"] as const) {
      expect(closingLine(c)).toBeUndefined();
    }
  });
});
