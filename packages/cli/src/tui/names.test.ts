import { describe, expect, it } from "vitest";
import { sessionLabel, sessionTool } from "./names.js";

describe("sessionTool", () => {
  it("calls the Antigravity desktop app by its own name and leaves the CLI alone", () => {
    expect(sessionTool({ cli: "antigravity", variant: "app" })).toBe("Antigravity app");
    expect(sessionTool({ cli: "antigravity" })).toBe("Antigravity");
    expect(sessionTool({ cli: "codex" })).toBe("Codex");
  });

  it("labels an app session with its tool name", () => {
    const app = {
      id: "a",
      cli: "antigravity",
      name: "antigravity@shop-1",
      variant: "app",
    } as const;
    expect(sessionLabel(app as never, [app] as never)).toBe("Antigravity app");
  });
});
