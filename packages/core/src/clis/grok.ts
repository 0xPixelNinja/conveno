import type { CliDescriptor } from "../cli-descriptor.js";

export const grok = {
  id: "grok",
  name: "Grok Build",
  shortName: "grok",
  beta: true,
  binaries: ["grok"],
  install: {
    route: {
      kind: "script",
      sh: "https://x.ai/cli/unified/install.sh",
      ps: "https://x.ai/cli/unified/install.ps1",
    },
    // The unified installer puts grok, agent and gork in ~/.grok/bin (%USERPROFILE%\.grok\bin on Windows).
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
