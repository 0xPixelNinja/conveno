import { describe, expect, it } from "vitest";
import { main, opensApp } from "./main.js";
import { testCtx } from "./test-utils.js";

describe("conveno with no arguments", () => {
  it("prints the help when it is not in a terminal", async () => {
    const ctx = await testCtx();
    try {
      // Under test, stdin and stdout are pipes.
      expect(await main([], ctx)).toBe(0);
      expect(ctx.outText()).toContain("Usage: conveno <command> [options]");
    } finally {
      await ctx.cleanup();
    }
  });

  it("still prints the help for --help", async () => {
    const ctx = await testCtx();
    try {
      expect(await main(["--help"], ctx)).toBe(0);
      expect(ctx.outText()).toContain("Usage: conveno <command> [options]");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("opensApp", () => {
  const tty = { stdin: true, stdout: true };
  it("opens in a real terminal", () => {
    expect(opensApp({ TERM: "xterm-256color" }, tty)).toBe(true);
    expect(opensApp({}, tty)).toBe(true);
  });
  it("does not open when piped", () => {
    expect(opensApp({ TERM: "xterm" }, { stdin: false, stdout: true })).toBe(false);
    expect(opensApp({ TERM: "xterm" }, { stdin: true, stdout: false })).toBe(false);
  });
  it("does not open in CI or on a dumb terminal", () => {
    expect(opensApp({ CI: "true" }, tty)).toBe(false);
    expect(opensApp({ CI: "1" }, tty)).toBe(false);
    expect(opensApp({ CI: "false" }, tty)).toBe(true);
    expect(opensApp({ TERM: "dumb" }, tty)).toBe(false);
  });
});
