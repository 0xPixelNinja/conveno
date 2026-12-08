import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeAdapter } from "@conveno/adapter-claude";
import { codexAdapter } from "@conveno/adapter-codex";
import type { ConvenoClient } from "@conveno/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliClient,
  type DaemonProc,
  type FakeSession,
  makeEnv,
  makeRepo,
  nameOf,
  removeEnv,
  sleep,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
  waitFor,
} from "./harness.js";

/** The start of the notice on a task from the lead (it names the lead further on). */
const TASK_NOTICE = "This is a task from the lead session, not from the user.";

const CLI_BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "dist", "bin.js");

interface StopJson {
  decision?: string;
  reason?: string;
  hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
}

/** Claude Code continues the turn on Stop `additionalContext` (hooks reference, Stop decision control). */
const claudeContinue = (json: StopJson): string => {
  expect(json.hookSpecificOutput?.hookEventName).toBe("Stop");
  return json.hookSpecificOutput?.additionalContext ?? "";
};

describe("waking: the lead hands work to helpers", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let orch: FakeSession;
  let worker: FakeSession;
  let codex: FakeSession;
  let client: ConvenoClient;

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    orch = await startFakeSession(t, "claude", makeRepo(t, "orch"));
    worker = await startFakeSession(t, "claude", makeRepo(t, "worker"));
    codex = await startFakeSession(t, "codex", makeRepo(t, "codexw"));
    client = await cliClient(t, "adapter");
    await orch.call("orchestrate");
  });

  afterAll(async () => {
    await client?.close();
    await Promise.all([orch?.close(), worker?.close(), codex?.close()]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  it("a busy Claude helper continues with the task at the end of its turn", async () => {
    const name = nameOf((await worker.call("whoami")).text);
    const ctx = { client, hostPid: worker.hostPid };
    // A person typed a prompt: the helper is busy.
    expect((await claudeAdapter.hook("UserPromptSubmit", {}, ctx)).stdout).toBe("");
    const sent = await orch.call("send", { to: name, text: "run the parser tests" });
    expect(sent.text).toContain(name);

    const out = await claudeAdapter.hook("Stop", { stop_hook_active: false }, ctx);
    const text = claudeContinue(JSON.parse(out.stdout) as StopJson);
    expect(text).toContain("run the parser tests");
    expect(text).toContain(TASK_NOTICE);
    expect(text).toContain("Conveno started this turn");

    // Nothing left: the next Stop lets the turn end.
    expect((await claudeAdapter.hook("Stop", { stop_hook_active: true }, ctx)).stdout).toBe("");
    const listed = await orch.call("list_sessions");
    expect(listed.text).toMatch(new RegExp(`${name}\\s.*idle`));
  });

  it("a Codex helper continues at the end of its turn, even with stop_hook_active", async () => {
    const name = nameOf((await codex.call("whoami")).text);
    const ctx = { client, hostPid: codex.hostPid };
    await codexAdapter.hook("UserPromptSubmit", {}, ctx);
    await orch.call("send", { to: name, text: "codex task" });
    const out = await codexAdapter.hook("Stop", { stop_hook_active: true }, ctx);
    const json = JSON.parse(out.stdout) as StopJson;
    expect(json.decision).toBe("block");
    expect(json.reason).toContain("codex task");
  });

  it("a peer's message also continues the turn, framed as information and not from the user", async () => {
    const peer = await startFakeSession(t, "claude", makeRepo(t, "peer"));
    const other = await startFakeSession(t, "claude", makeRepo(t, "other"));
    try {
      const name = nameOf((await other.call("whoami")).text);
      const ctx = { client, hostPid: other.hostPid };
      await claudeAdapter.hook("UserPromptSubmit", {}, ctx);
      await peer.call("send", { to: name, text: "fyi only" });
      const json = JSON.parse((await claudeAdapter.hook("Stop", {}, ctx)).stdout) as StopJson;
      const text = claudeContinue(json);
      expect(text).toContain("fyi only");
      expect(text).not.toContain(TASK_NOTICE);
    } finally {
      await Promise.all([peer.close(), other.close()]);
    }
  });
});

// The listener runs as `conveno hook claude Listen` under `sh -c`, the way Claude Code runs a
// command hook, so its host pid is found from the real process tree.
describe.skipIf(process.platform === "win32")(
  "idle wake: the background listener (skipped on Windows: it has no sh)",
  () => {
    let t: TestEnv;
    let daemon: DaemonProc;
    let orch: FakeSession;
    let worker: FakeSession;
    let client: ConvenoClient;
    let outFile: string;
    let trigger: string;
    let pidFile: string;

    beforeAll(async () => {
      t = await makeEnv();
      daemon = await startDaemonProc(t);
      orch = await startFakeSession(t, "claude", makeRepo(t, "orch"));
      outFile = join(t.root, "listen.out");
      trigger = join(t.root, "listen.trigger");
      pidFile = join(t.root, "listen.pid");
      // `exec` keeps the pid, so the file holds the listener's own pid.
      const command = `echo $$ > "${pidFile}"; exec "${process.execPath}" "${CLI_BIN}" hook claude Listen`;
      worker = await startFakeSession(t, "claude", makeRepo(t, "worker"), {
        FAKE_TRIGGER: trigger,
        FAKE_SH_CMD: command,
        FAKE_SH_OUT: outFile,
      });
      client = await cliClient(t, "adapter");
      await orch.call("orchestrate");
    });

    afterAll(async () => {
      await client?.close();
      await Promise.all([orch?.close(), worker?.close()]);
      await daemon?.stop();
      if (t) await removeEnv(t);
    });

    const arm = async (): Promise<number> => {
      for (const f of [`${outFile}.done`, pidFile]) if (existsSync(f)) writeFileSync(f, "");
      writeFileSync(trigger, "");
      const pid = await waitFor("the listener to start", () => {
        const text = existsSync(pidFile) ? readFileSync(pidFile, "utf8").trim() : "";
        return text ? Number(text) : false;
      });
      return pid;
    };
    const done = () => existsSync(`${outFile}.done`) && readFileSync(`${outFile}.done`, "utf8");
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    it("wakes an idle helper with exit code 2 and the task on stderr", async () => {
      const name = nameOf((await worker.call("whoami")).text);
      await arm();
      // Armed and waiting: nothing happens while no work is there.
      await sleep(1_500);
      expect(done()).toBeFalsy();
      await orch.call("send", { to: name, text: "wake and build" });
      const code = await waitFor("the listener to exit", done, 20_000);
      expect(code).toBe("2");
      const err = readFileSync(`${outFile}.err`, "utf8");
      expect(err).toContain("wake and build");
      expect(err).toContain(TASK_NOTICE);
      expect(readFileSync(outFile, "utf8")).toBe("");
      // The wake made the helper busy; the Stop of that turn makes it idle again.
      const ctx = { client, hostPid: worker.hostPid };
      expect((await claudeAdapter.hook("Stop", {}, ctx)).stdout).toBe("");
    });

    it("a newer listener replaces the old one, which exits 0", async () => {
      const first = await arm();
      await sleep(500);
      // Arm a second one the same way; the first sees it was replaced.
      writeFileSync(pidFile, "");
      writeFileSync(trigger, "");
      const second = await waitFor("the second listener", () => {
        const text = readFileSync(pidFile, "utf8").trim();
        return text && Number(text) !== first ? Number(text) : false;
      });
      await waitFor("the first listener to exit", () => !alive(first), 15_000);
      expect(alive(second)).toBe(true);
      process.kill(second, "SIGTERM");
    });

    it("stops when its CLI exits, leaving no process behind", async () => {
      const pid = await arm();
      await sleep(500);
      expect(alive(pid)).toBe(true);
      worker.killHost();
      await waitFor("the listener to notice its CLI is gone", () => !alive(pid), 15_000);
    });
  },
);
