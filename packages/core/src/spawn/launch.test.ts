import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeLaunchSpec, encodeLaunchSpec, type LaunchSpec, runLaunchFile } from "./launch.js";
import { readSpawnRecord, writeSpawnRecord } from "./registry.js";

let dir: string;
beforeEach(() => {
  // Resolve symlinks (macOS /var) and 8.3 short names (Windows RUNNER~1) so paths compare equal.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "conveno-launch-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("launch file", () => {
  const spec: LaunchSpec = {
    file: "C:\\Program Files\\n\\node.exe",
    args: ["cli.js", "-p", 'line one\nline "two"'],
    cwd: "C:\\Users\\Ada Lovelace\\p",
    title: "claude@p-1",
    record: "C:\\d\\spawn\\claude@p-1.json",
  };

  it("round-trips arguments with quotes, line breaks and spaces", () => {
    expect(decodeLaunchSpec(encodeLaunchSpec(spec))).toEqual(spec);
  });

  it("keeps the verbatim flag", () => {
    const v = { ...spec, windowsVerbatimArguments: true as const };
    expect(decodeLaunchSpec(encodeLaunchSpec(v)).windowsVerbatimArguments).toBe(true);
  });

  it("rejects a file that is missing fields", () => {
    expect(() => decodeLaunchSpec("{}")).toThrow(/launch file has no/);
    expect(() =>
      decodeLaunchSpec('{"file":"a","args":[1],"cwd":"c","title":"t","record":"r"}'),
    ).toThrow(/"args"/);
    expect(() => decodeLaunchSpec("null")).toThrow(/not an object/);
  });
});

describe("runLaunchFile", () => {
  it("deletes the file, stamps the record with its pid, runs the CLI in the folder and returns its exit code", async () => {
    const out = join(dir, "out.json");
    const record = join(dir, "rec.json");
    writeSpawnRecord(record, {
      name: "w",
      cli: "claude",
      startedAt: new Date().toISOString(),
    });
    const script = `require("fs").writeFileSync(process.argv[1], JSON.stringify({args: process.argv.slice(2), cwd: process.cwd()})); process.exit(5)`;
    const launch = join(dir, "launch.json");
    const task = 'multi\nline "task"';
    writeFileSync(
      launch,
      encodeLaunchSpec({
        file: process.execPath,
        args: ["-e", script, out, task],
        cwd: dir,
        title: "w",
        record,
      }),
    );
    const code = await runLaunchFile(launch);
    expect(code).toBe(5);
    expect(existsSync(launch)).toBe(false);
    const got = JSON.parse(readFileSync(out, "utf8")) as { args: string[]; cwd: string };
    expect(got.args).toEqual([task]);
    expect(got.cwd).toBe(dir);
    expect(readSpawnRecord(record)?.pid).toBe(process.pid);
  });

  it("gives the CLI a fresh random token in tokenEnv, and keeps it out of the launch file", async () => {
    const out = join(dir, "tok.json");
    const launch = join(dir, "l3.json");
    const script = `require("fs").writeFileSync(process.argv[1], process.env.AGY_TEST_TOKEN ?? "")`;
    const spec = {
      file: process.execPath,
      args: ["-e", script, out],
      cwd: dir,
      title: "w",
      record: join(dir, "r3.json"),
      tokenEnv: "AGY_TEST_TOKEN",
    };
    writeFileSync(launch, encodeLaunchSpec(spec));
    expect(decodeLaunchSpec(encodeLaunchSpec(spec)).tokenEnv).toBe("AGY_TEST_TOKEN");
    await runLaunchFile(launch);
    const first = readFileSync(out, "utf8");
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(launch, encodeLaunchSpec(spec));
    await runLaunchFile(launch);
    expect(readFileSync(out, "utf8")).not.toBe(first);
  });

  it("returns 127 when the program cannot be started", async () => {
    const launch = join(dir, "l2.json");
    writeFileSync(
      launch,
      encodeLaunchSpec({
        file: join(dir, "no-such-program"),
        args: [],
        cwd: dir,
        title: "w",
        record: join(dir, "none.json"),
      }),
    );
    expect(await runLaunchFile(launch)).toBe(127);
  });
});
