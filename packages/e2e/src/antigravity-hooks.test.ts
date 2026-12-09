import { existsSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { antigravityAdapter } from "@conveno/adapter-antigravity";
import { peerNotice } from "@conveno/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type DaemonProc,
  type FakeSession,
  makeEnv,
  makeRepo,
  nameOf,
  removeEnv,
  startDaemonProc,
  startFakeSession,
  type TestEnv,
  waitFor,
} from "./harness.js";

const CLI_BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "dist", "bin.js");

interface Hooks {
  conveno: Record<string, { command: string }[]>;
}

/** The command line `conveno init` writes for one event, with this checkout's CLI as the command. */
async function writtenHookCommand(t: TestEnv, event: string): Promise<string> {
  const changes = await antigravityAdapter.plan({
    home: join(t.root, "settings-antigravity"),
    platform: process.platform,
    cwd: t.root,
    exec: async () => ({ code: 0, stdout: "" }),
    conveno: { command: [process.execPath, CLI_BIN] },
    env: {},
  });
  const change = changes.find((c) => c.path.endsWith("hooks.json"));
  const hooks = JSON.parse(change?.after ?? "{}") as Hooks;
  const command = hooks.conveno[event]?.[0]?.command;
  if (command === undefined) throw new Error(`no ${event} hook in the antigravity plan`);
  return command;
}

// Antigravity's docs do not say which shell runs a hook, so the command is run the way the other
// CLIs' hooks are, through `sh -c` with the CLI process above it. The Windows form is covered by
// the adapter's unit tests.
describe.skipIf(process.platform === "win32")("Antigravity CLI hook commands", () => {
  let t: TestEnv;
  let daemon: DaemonProc;
  let sender: FakeSession;
  let target: FakeSession | undefined;

  beforeAll(async () => {
    t = await makeEnv();
    daemon = await startDaemonProc(t);
    sender = await startFakeSession(t, "claude", makeRepo(t, "sender"));
  });

  afterAll(async () => {
    await Promise.all([sender?.close(), target?.close()]);
    await daemon?.stop();
    if (t) await removeEnv(t);
  });

  for (const event of ["PreInvocation", "SessionStart"]) {
    it(`the written ${event} command delivers a message as injectSteps`, async () => {
      expect(existsSync(CLI_BIN)).toBe(true);
      const outFile = join(t.root, `agy-${event}.out`);
      const trigger = join(t.root, `agy-${event}.trigger`);
      await target?.close();
      target = await startFakeSession(t, "antigravity", makeRepo(t, `agy-${event}`), {
        FAKE_TRIGGER: trigger,
        FAKE_SH_CMD: await writtenHookCommand(t, event),
        FAKE_SH_OUT: outFile,
      });
      const name = nameOf((await target.call("whoami")).text);
      await sender.call("send", { to: name, text: `for agy ${event}` });

      writeFileSync(trigger, "");
      await waitFor("the hook to finish", () => existsSync(`${outFile}.done`));

      const json = JSON.parse((await readFile(outFile, "utf8")).trim()) as {
        injectSteps: { systemMessage: { systemMessage: string } }[];
      };
      expect(json.injectSteps).toHaveLength(1);
      const text = json.injectSteps[0]?.systemMessage.systemMessage ?? "";
      expect(text).toContain(`for agy ${event}`);
      expect(text).toContain(peerNotice(nameOf((await sender.call("whoami")).text)));
    });
  }
});
