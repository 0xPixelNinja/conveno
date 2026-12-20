import { appendFile, mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agyLogFollower, lastToolCall, openConfirmation, parseAgyLogLine } from "./agy-log.js";

const CONV = "7bde6aad-edd1-4615-b5bb-479f35342269";
const OTHER = "c6f08a29-b8d6-4538-a059-75c6e5d17c9b";

// Lines as agy 1.5.25 writes them.
const confirm = (step: number, tool = "Bash") =>
  `I1208 02:59:23.912142     740 tool_confirmation_manager.go:237] Surfacing tool confirmation: "${tool}" at step ${step}\n`;
const answered = (step: number, approved: boolean, conv = CONV) =>
  `I1208 02:59:49.500515     113 input_loop.go:821] Responding to tool confirmation: convID=${conv}, stepIdx=${step}, approved=${approved}, sandboxOverride=false, scope=PERMISSION_SCOPE_UNSPECIFIED, persistGrants=[], denyGrants=[]\n`;
const cancel = (conv = CONV) =>
  `I1208 02:59:49.500846    1259 cascade_manager.go:2941] Cancel requested for cascade ${conv} (kill_background_tasks=false)\n`;
const user = (conv = CONV) =>
  `I1208 03:00:13.491544    1314 server.go:1902] Sending user message to conversation ${conv} (items=1, media=0)\n`;
const mention = (conv = CONV) =>
  `I1208 02:59:21.489387      93 server.go:1270] Created conversation ${conv} (backend=BACKEND_TYPE_UNSPECIFIED)\n`;

describe("parseAgyLogLine", () => {
  it("reads the four lines it uses", () => {
    expect(parseAgyLogLine(confirm(4).trim())).toEqual({ kind: "confirm", tool: "Bash", step: 4 });
    expect(parseAgyLogLine(answered(4, false).trim())).toEqual({
      kind: "answered",
      conversationId: CONV,
      step: 4,
      approved: false,
    });
    expect(parseAgyLogLine(answered(7, true).trim())).toMatchObject({ step: 7, approved: true });
    expect(parseAgyLogLine(cancel().trim())).toEqual({ kind: "cancel", conversationId: CONV });
    expect(parseAgyLogLine(user().trim())).toEqual({ kind: "user", conversationId: CONV });
  });
  it("ignores every other line, an ask_question card, and a very long line", () => {
    expect(
      parseAgyLogLine(
        "I1208 03:08:03.078643 790 manager.go:1636] Surfacing ask_question at step 5",
      ),
    ).toBe(undefined);
    expect(parseAgyLogLine("[LS Auth Telemetry] Scoped token RPC called")).toBe(undefined);
    expect(parseAgyLogLine("")).toBe(undefined);
    expect(parseAgyLogLine(`${confirm(4)}${"x".repeat(3_000)}`)).toBe(undefined);
  });
});

describe("openConfirmation", () => {
  it("is the last prompt that nothing answered or cancelled", () => {
    expect(openConfirmation(confirm(4), CONV)).toEqual({ tool: "Bash", step: 4 });
    expect(openConfirmation(confirm(4) + answered(4, true), CONV)).toBe(undefined);
    expect(openConfirmation(confirm(4) + cancel(), CONV)).toBe(undefined);
    expect(openConfirmation(confirm(4) + answered(9, true), CONV)).toEqual({
      tool: "Bash",
      step: 4,
    });
    expect(openConfirmation(confirm(4) + cancel(OTHER), CONV)).toEqual({ tool: "Bash", step: 4 });
    expect(openConfirmation(confirm(4) + answered(4, true) + confirm(7), CONV)?.step).toBe(7);
  });
});

describe("agyLogFollower", () => {
  let dir: string;
  const logDir = () => join(dir, "log");
  const write = (name: string, text: string) => writeFile(join(logDir(), name), text);
  const follow = (now = () => 0) => agyLogFollower({ appDataDir: dir, conversationId: CONV, now });
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "conveno-agylog-"));
    await mkdir(logDir(), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("finds nothing without a log, and tries again later", async () => {
    let t = 0;
    const f = follow(() => t);
    expect(await f.poll()).toEqual([]);
    await write("cli-20261208_025846.log", mention());
    expect(await f.poll()).toEqual([]); // too soon to look again
    t = 11_000;
    expect(await f.poll()).toEqual([]);
    expect(f.path).toMatch(/cli-20261208_025846\.log$/);
  });

  it("follows the newest log that names the conversation, not another agy's", async () => {
    await write("cli-20261208_020000.log", mention() + confirm(2));
    await write("cli-20261208_030000.log", mention(OTHER));
    const f = follow();
    await f.poll();
    expect(f.path).toMatch(/020000\.log$/);
    await write("cli-20261208_040000.log", mention());
    const g = follow();
    await g.poll();
    expect(g.path).toMatch(/040000\.log$/);
  });

  it("starts with the prompt that is open, and with no old cancel", async () => {
    await write("cli-1.log", mention() + cancel() + confirm(4, "Bash"));
    expect(await follow().poll()).toEqual([{ kind: "confirm", tool: "Bash", step: 4 }]);
    await write("cli-1.log", mention() + confirm(4) + answered(4, true));
    expect(await follow().poll()).toEqual([]);
  });

  it("gives the lines written since the last poll, in order", async () => {
    await write("cli-1.log", mention());
    const f = follow();
    expect(await f.poll()).toEqual([]);
    await appendFile(
      join(logDir(), "cli-1.log"),
      confirm(4) + answered(4, false) + cancel() + user(),
    );
    expect((await f.poll()).map((e) => e.kind)).toEqual(["confirm", "answered", "cancel", "user"]);
    expect(await f.poll()).toEqual([]);
  });

  it("waits for the end of a line that is still being written", async () => {
    await write("cli-1.log", mention());
    const f = follow();
    await f.poll();
    const whole = cancel();
    await appendFile(join(logDir(), "cli-1.log"), whole.slice(0, 40));
    expect(await f.poll()).toEqual([]);
    await appendFile(join(logDir(), "cli-1.log"), whole.slice(40));
    expect(await f.poll()).toEqual([{ kind: "cancel", conversationId: CONV }]);
  });

  it("starts again when the log is cut, and looks for it again when it is gone", async () => {
    await write("cli-1.log", `${mention()}${"x".repeat(500)}\n`);
    const f = follow();
    await f.poll();
    await truncate(join(logDir(), "cli-1.log"), 0);
    await appendFile(join(logDir(), "cli-1.log"), cancel());
    expect(await f.poll()).toEqual([{ kind: "cancel", conversationId: CONV }]);
    await rm(join(logDir(), "cli-1.log"));
    expect(await f.poll()).toEqual([]);
    expect(f.path).toBe(undefined);
  });

  it("ignores the cli.log link and files that are not logs", async () => {
    await write("cli.log", mention());
    await write("notes.txt", mention());
    const f = follow();
    await f.poll();
    expect(f.path).toBe(undefined);
  });
});

describe("agyLogFollower after a language server restart", () => {
  let dir: string;
  const logDir = () => join(dir, "log");
  const write = (name: string, text: string) => writeFile(join(logDir(), name), text);
  const head = (pid: number) =>
    `I1220 17:25:16.000000     114 server.go:3345] Starting language server process with pid ${pid}\n`;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "conveno-agylog-"));
    await mkdir(logDir(), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("switches to a newer log of the same agy process, which does not name the conversation yet", async () => {
    let t = 0;
    const f = agyLogFollower({ appDataDir: dir, conversationId: CONV, pid: 2401020, now: () => t });
    await write("cli-20261214_100000.log", head(2401020) + mention());
    expect(await f.poll()).toEqual([]);
    expect(f.path).toMatch(/cli-20261214_100000\.log$/);
    // agy restarted its language server inside the same process and writes a new log.
    await write("cli-20261220_172516.log", head(2401020) + confirm(3));
    // Another agy process's newer log is never taken.
    await write("cli-20261220_180000.log", head(999));
    t = 11_000;
    expect(await f.poll()).toEqual([{ kind: "confirm", tool: "Bash", step: 3 }]);
    expect(f.path).toMatch(/cli-20261220_172516\.log$/);
    await appendFile(join(logDir(), "cli-20261220_172516.log"), cancel());
    expect(await f.poll()).toEqual([{ kind: "cancel", conversationId: CONV }]);
  });

  it("follows the log the route names as soon as it changes", async () => {
    let pinned: string | undefined;
    const f = agyLogFollower({ appDataDir: dir, conversationId: CONV, logFile: () => pinned });
    await write("cli-20261214_100000.log", mention());
    expect(await f.poll()).toEqual([]);
    expect(f.path).toMatch(/cli-20261214_100000\.log$/);
    pinned = join(logDir(), "cli-20261220_172516.log");
    await write("cli-20261220_172516.log", "started\n");
    expect(await f.poll()).toEqual([]);
    expect(f.path).toBe(pinned);
    await appendFile(pinned, user());
    expect(await f.poll()).toEqual([{ kind: "user", conversationId: CONV }]);
  });

  it("gives what the old log still had unread before it switches to the newer one", async () => {
    let pinned: string | undefined;
    const f = agyLogFollower({ appDataDir: dir, conversationId: CONV, logFile: () => pinned });
    await write("cli-20261214_100000.log", mention());
    expect(await f.poll()).toEqual([]);
    await appendFile(join(logDir(), "cli-20261214_100000.log"), cancel());
    pinned = join(logDir(), "cli-20261220_172516.log");
    await write("cli-20261220_172516.log", "started\n");
    expect(await f.poll()).toEqual([{ kind: "cancel", conversationId: CONV }]);
    expect(f.path).toBe(pinned);
  });
});

describe("lastToolCall", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "conveno-agytr-"));
    await mkdir(join(dir, "brain", CONV, ".system_generated", "logs"), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const put = (rows: unknown[]) =>
    writeFile(
      join(dir, "brain", CONV, ".system_generated", "logs", "transcript_full.jsonl"),
      `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`,
    );

  it("is the first call of the last planner step", async () => {
    await put([
      { step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "view", args: {} }] },
      {
        step_index: 14,
        type: "PLANNER_RESPONSE",
        tool_calls: [{ name: "run_command", args: { CommandLine: "ls -la" } }],
      },
    ]);
    expect(await lastToolCall(dir, CONV)).toEqual({
      name: "run_command",
      args: { CommandLine: "ls -la" },
    });
  });
  it("skips steps without a call, and is undefined without a transcript", async () => {
    await put([
      {
        type: "PLANNER_RESPONSE",
        tool_calls: [{ name: "run_command", args: { CommandLine: "a" } }],
      },
      { type: "PLANNER_RESPONSE", content: "done." },
      { type: "USER_INPUT", content: "hi" },
    ]);
    expect((await lastToolCall(dir, CONV))?.args).toEqual({ CommandLine: "a" });
    expect(await lastToolCall(dir, OTHER)).toBe(undefined);
  });
});
