// Temporary: pins the per-CLI tables while they move into the descriptors in core/src/clis.
import { ACP_CLIS, buildCliArgs, oneWindowPerHost, SPAWN_CLIS, SPAWN_TABLE } from "@conveno/core";
import { CLI_KINDS } from "@conveno/protocol";
import { expect, it } from "vitest";
import { findAfterInstall, type InstallDeps, installPlan } from "./installers.js";
import { TOOL_NAMES } from "./tui/names.js";
import { SHORT_NAMES, TOOL_ORDER } from "./tui/onboarding/copy.js";

const choices = [{}, { model: "m" }, { effort: "e" }, { model: "m", effort: "e" }];

async function searched(
  cli: (typeof CLI_KINDS)[number],
  platform: string,
  env: Record<string, string>,
) {
  const seen: string[] = [];
  const deps: InstallDeps = {
    platform,
    env: { PATH: "", ...env },
    home: platform === "win32" ? "C:\\h" : "/h",
    isFile: (p) => {
      seen.push(p);
      return false;
    },
    spawn: () => {
      let data: (c: string) => void = () => {};
      return {
        onData: (cb) => {
          data = cb;
        },
        onError: () => {},
        onClose: (cb) => {
          setTimeout(() => {
            data(platform === "win32" ? "C:\\npm\r\n" : "/npm\n");
            cb(0);
          }, 0);
        },
        kill: () => {},
      };
    },
  };
  await findAfterInstall(cli, deps);
  return seen;
}

it("keeps every per-CLI table as it was", async () => {
  const out: Record<string, unknown> = {
    SPAWN_CLIS,
    ACP_CLIS,
    TOOL_NAMES,
    TOOL_ORDER,
    SHORT_NAMES,
  };
  for (const cli of CLI_KINDS) {
    const s = SPAWN_TABLE[cli];
    out[cli] = {
      spawn: s && {
        binaries: s.binaries,
        interactivePrompt: s.interactivePrompt,
        docs: s.docs,
        acp: s.acp,
        interactive: [s.interactive(undefined), s.interactive("t")],
        modelArgs: choices.map((c) => s.modelArgs?.(c)),
        args: choices.map((c) => buildCliArgs(cli, "-x", c)),
      },
      oneWindowPerHost: oneWindowPerHost(cli),
      install: ["linux", "darwin", "win32"].map((p) => installPlan(cli, p)),
      dirs: [
        await searched(cli, "linux", {}),
        await searched(cli, "darwin", {}),
        await searched(cli, "win32", {}),
        await searched(cli, "win32", { LOCALAPPDATA: "D:\\L" }),
      ],
    };
  }
  await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot("./__golden__/tables.json");
});
