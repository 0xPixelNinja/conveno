import type { CliDescriptor } from "../cli-descriptor.js";

export const grok = {
  id: "grok",
  name: "Grok Build",
  shortName: "grok",
  beta: "beta on 2.0",
  binaries: ["grok"],
  install: {
    route: {
      kind: "script",
      sh: "https://x.ai/cli/install.sh",
      ps: "https://x.ai/cli/install.ps1",
    },
    // The stable installer gives Grok Build 1.x and the unified one (x.ai/cli/unified/install.sh) gives 2.x; both are
    // supported. Both put grok in ~/.grok/bin (%USERPROFILE%\.grok\bin on Windows).
    dirs: [{ from: "home", path: [".grok", "bin"] }],
  },
  spawn: {
    interactive: (task) => (task === undefined ? [] : [task]),
    modelArgs: (c) => [
      ...(c.model ? ["-m", c.model] : []),
      ...(c.effort ? ["--reasoning-effort", c.effort] : []),
    ],
    interactivePrompt: true,
    docs: ["https://docs.grok.com/build (cli/headless-scripting)"],
    acp: {
      binaries: ["grok"],
      args: ["agent", "--no-leader", "stdio"],
      // With `[ui] permission_mode = "always-approve"` in Grok's config, a worker would run every
      // tool without asking, whatever its access. `yoloMode: false` turns that off for the worker's
      // session only (checked live on 2.0.13), so Conveno decides; full access still allows all.
      sessionMeta: { yoloMode: false },
      note: "",
      docs: [
        "https://docs.grok.com/build (cli/headless-scripting)",
        "~/.grok/docs/user-guide/15-agent-mode.md (grok agent stdio)",
      ],
    },
  },
  oneWindowPerHost: true,
  deliveryTier: "inbox",
  // Grok treats a command whose first word is an interpreter (`node`) as unsafe, so its hooks and
  // allow rules run the launcher.
  launcher: { winCmdShim: false },
} satisfies CliDescriptor;
