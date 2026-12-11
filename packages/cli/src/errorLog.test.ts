import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dataPaths } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { ERROR_LOGS_KEPT, writeErrorLog } from "./errorLog.js";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

describe("an unexpected error", () => {
  it("shows its cause, and keeps the stack in a private log file", async () => {
    const c = await testCtx({
      interactive: true,
      confirm: async () => {
        throw new TypeError("Cannot read properties of undefined (reading 'ansi256')");
      },
    });
    ctxs.push(c);
    expect(await main(["init"], c)).toBe(1);
    const err = c.errText();
    expect(err).toContain("TypeError: Cannot read properties of undefined (reading 'ansi256')");
    expect(err).not.toContain("Conveno hit an internal error.");
    expect(err).toContain("ref e_internal");
    const logged = /The full error is in (\S+error\.log)/.exec(err)?.[1];
    expect(logged).toBeDefined();
    const file = (logged as string).replace("~", c.home);
    const text = await readFile(file, "utf8");
    expect(text).toContain("TypeError: Cannot read properties");
    expect(text).toContain("at ");
    expect(text).toContain("ref   ");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("still reports the cause when the log cannot be written", async () => {
    const c = await testCtx({
      interactive: true,
      dataDir: "\0not-a-path",
      confirm: async () => {
        throw new RangeError("out of range");
      },
    });
    ctxs.push(c);
    expect(await main(["init", "--cli", "claude"], c)).toBe(1);
    expect(c.errText()).toContain("RangeError: out of range");
    expect(c.errText()).not.toContain("The full error is in");
  });

  it("keeps only the newest error logs", async () => {
    const c = await testCtx();
    ctxs.push(c);
    const dir = dataPaths(c.platform, c.dataDir).logs;
    await mkdir(dir, { recursive: true });
    for (let i = 0; i < ERROR_LOGS_KEPT + 5; i++) {
      await writeFile(
        join(dir, `2020-01-01T00-00-${String(i).padStart(2, "0")}-000Z-error.log`),
        "x",
      );
    }
    await writeFile(join(dir, "daemon.log"), "kept");
    await writeErrorLog(c, ["status"], new Error("boom"));
    const left = await readdir(dir);
    expect(left.filter((n) => n.endsWith("-error.log"))).toHaveLength(ERROR_LOGS_KEPT);
    expect(left).toContain("daemon.log");
    expect(left).not.toContain("2020-01-01T00-00-00-000Z-error.log");
  });
});
