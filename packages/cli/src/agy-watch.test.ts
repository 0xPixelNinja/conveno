import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConvenoClient } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permissionText, watchConversation } from "./agy-watch.js";

const CONV = "7bde6aad-edd1-4615-b5bb-479f35342269";
const OTHER = "c6f08a29-b8d6-4538-a059-75c6e5d17c9b";
const confirm = (step: number, tool = "Bash") =>
  `I1208 02:59:23.912142 740 tool_confirmation_manager.go:237] Surfacing tool confirmation: "${tool}" at step ${step}\n`;
const answered = (step: number, approved: boolean, conv = CONV) =>
  `I1208 02:59:49.500515 113 input_loop.go:821] Responding to tool confirmation: convID=${conv}, stepIdx=${step}, approved=${approved}, sandboxOverride=false\n`;
const cancel = (conv = CONV) =>
  `I1208 02:59:49.500846 1259 cascade_manager.go:2941] Cancel requested for cascade ${conv} (kill_background_tasks=false)\n`;
const user = (conv = CONV) =>
  `I1208 03:00:13.491544 1314 server.go:1902] Sending user message to conversation ${conv} (items=1, media=0)\n`;
const mention = `I1208 02:59:21.489387 93 server.go:1270] Created conversation ${CONV} (backend=X)\n`;

describe("permissionText", () => {
  it("names the command, else the tool, in plain words", () => {
    expect(
      permissionText("Bash", { name: "run_command", args: { CommandLine: "  ls   -la " } }),
    ).toBe("Antigravity wants to run: ls -la");
    expect(permissionText("Edit", undefined)).toBe("Antigravity wants to use Edit.");
    expect(permissionText("", undefined)).toBe("Antigravity is asking for permission.");
  });
});

describe("watchConversation", () => {
  let dir: string;
  let ctl: AbortController;
  let running: Promise<void> | undefined;
  const logPath = () => join(dir, "log", "cli-1.log");
  const sessionId = "01M99ECG34580FH3RR68181EFG";
  const make = () => {
    const calls: [string, Record<string, unknown>][] = [];
    const rec = (name: string) => async (p: Record<string, unknown>) => {
      calls.push([name, p]);
      return {};
    };
    const client = {
      "needs.set": rec("set"),
      "needs.clear": rec("clear"),
      "turn.end": rec("end"),
    } as unknown as ConvenoClient;
    return { client, calls, names: () => calls.map((c) => c[0]) };
  };
  const start = (client: ConvenoClient) => {
    running = watchConversation({
      client,
      sessionId,
      conversationId: CONV,
      appDataDir: dir,
      signal: ctl.signal,
      pollMs: 5,
      settleMs: 40,
    });
  };
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(ok()).toBe(true);
  };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "conveno-agywatch-"));
    await mkdir(join(dir, "log"), { recursive: true });
    await mkdir(join(dir, "brain", CONV, ".system_generated", "logs"), { recursive: true });
    await writeFile(
      join(dir, "brain", CONV, ".system_generated", "logs", "transcript_full.jsonl"),
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        tool_calls: [{ name: "run_command", args: { CommandLine: "node -e 1" } }],
      })}\n`,
    );
    await writeFile(logPath(), mention);
    ctl = new AbortController();
  });
  afterEach(async () => {
    ctl.abort();
    await running;
    await rm(dir, { recursive: true, force: true });
  });

  it("sets an in-window need when a command prompt opens, and clears it when answered", async () => {
    const { client, calls, names } = make();
    start(client);
    await pause(30);
    await appendFile(logPath(), confirm(4));
    await until(() => names().includes("set"));
    expect(calls[0]?.[1]).toEqual({
      sessionId,
      need: {
        id: "agy-permission",
        kind: "permission",
        text: "Antigravity wants to run: node -e 1",
        allowText: false,
        answerable: "in-window",
        tool: "Bash",
      },
    });
    await appendFile(logPath(), answered(4, true));
    await until(() => names().includes("clear"));
    expect(calls.find((c) => c[0] === "clear")?.[1]).toEqual({
      sessionId,
      id: "agy-permission",
      reason: "answered_elsewhere",
    });
    await pause(80);
    expect(names()).not.toContain("end");
  });

  it("shows a prompt that was already open when the relay started", async () => {
    await appendFile(logPath(), confirm(4));
    const { client, names } = make();
    start(client);
    await until(() => names().includes("set"));
  });

  it("ends the turn when the person declines, and clears the need", async () => {
    const { client, calls, names } = make();
    start(client);
    await pause(30);
    await appendFile(logPath(), confirm(4));
    await until(() => names().includes("set"));
    await appendFile(logPath(), answered(4, false) + cancel());
    await until(() => names().includes("end"));
    expect(names().filter((n) => n === "clear")).toHaveLength(1);
    expect(calls.find((c) => c[0] === "end")?.[1]).toEqual({ sessionId, allowContinue: false });
  });

  it("ends the turn when the person presses Esc, with no prompt open", async () => {
    const { client, names } = make();
    start(client);
    await pause(30);
    await appendFile(logPath(), cancel());
    await until(() => names().includes("end"));
    expect(names()).not.toContain("clear");
    expect(names()).not.toContain("set");
  });

  it("leaves a new prompt's turn busy when it follows the cancel at once", async () => {
    const { client, names } = make();
    start(client);
    await pause(30);
    await appendFile(logPath(), cancel() + user());
    await pause(150);
    expect(names()).not.toContain("end");
  });

  it("ignores a cancel of another conversation", async () => {
    const { client, names } = make();
    start(client);
    await pause(30);
    await appendFile(logPath(), cancel(OTHER) + answered(9, false, OTHER));
    await pause(150);
    expect(names()).toEqual([]);
  });

  it("clears an open need when it is stopped, and survives a daemon without needs or turns", async () => {
    const { client, names } = make();
    start(client);
    await pause(30);
    await appendFile(logPath(), confirm(4));
    await until(() => names().includes("set"));
    ctl.abort();
    await running;
    expect(names().at(-1)).toBe("clear");

    ctl = new AbortController();
    const gone = Object.assign(new Error("method not found"), { code: -32601 });
    const old = {
      "needs.set": vi.fn(async () => {
        throw gone;
      }),
      "needs.clear": vi.fn(async () => {
        throw gone;
      }),
      "turn.end": vi.fn(async () => {
        throw gone;
      }),
    } as unknown as ConvenoClient;
    start(old);
    await pause(30);
    await appendFile(logPath(), cancel());
    await until(() => vi.mocked(old["turn.end"]).mock.calls.length > 0);
    ctl.abort();
    await running;
  });
});
