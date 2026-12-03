import type { CliDescriptor } from "../cli-descriptor.js";

export const grok = {
  id: "grok",
  name: "Grok Build",
  shortName: "grok",
  binaries: ["grok"],
  install: {
    route: {
      kind: "script",
      sh: "https://x.ai/cli/install.sh",
      ps: "https://x.ai/cli/install.ps1",
    },
    // The script's default BIN_DIR: ~/.grok/bin (install.sh), %USERPROFILE%\.grok\bin (install.ps1).
    dirs: [{ from: "home", path: [".grok", "bin"] }],
  },
  spawn: {
    interactive: (task) => (task === undefined ? [] : [task]),
    modelArgs: (c) => [
      ...(c.model ? ["-m", c.model] : []),
      ...(c.effort ? ["--reasoning-effort", c.effort] : []),
    ],
    interactivePrompt: true,
    docs: ["reference/src/grok-build/crates/codegen/xai-grok-pager/src/app/cli.rs (prompt)"],
    acp: {
      binaries: ["grok"],
      args: ["agent", "stdio"],
      note: "",
      docs: [
        "reference/src/grok-build/crates/codegen/xai-grok-pager/src/app/cli.rs (grok agent stdio)",
        "reference/src/grok-build/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md",
      ],
    },
  },
  oneWindowPerHost: true,
  deliveryTier: "inbox",
  // Grok treats a command whose first word is an interpreter (`node`) as unsafe, so its hooks and
  // allow rules run the launcher.
  launcher: { winCmdShim: false },
} satisfies CliDescriptor;
