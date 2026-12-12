import type { CliDescriptor } from "../cli-descriptor.js";

export const antigravity = {
  id: "antigravity",
  name: "Antigravity",
  shortName: "antigravity",
  binaries: ["agy"],
  install: {
    route: {
      kind: "script",
      sh: "https://antigravity.google/cli/install.sh",
      ps: "https://antigravity.google/cli/install.ps1",
    },
    dirs: [
      { from: "localAppData", path: ["agy", "bin"], only: "win32" },
      { from: "home", path: [".local", "bin"], only: "posix" },
    ],
  },
  spawn: {
    interactive: () => [],
    modelArgs: (c) => [
      ...(c.model ? ["--model", c.model] : []),
      ...(c.effort ? ["--effort", c.effort] : []),
    ],
    interactivePrompt: false,
    // The docs show no way to start the interactive session with a prompt, so a window spawn
    // sends the first task as a Conveno message once the session registers.
    docs: ["https://antigravity.google/docs/cli/acp (agy)"],
    // agy 1.5.28+ takes this as its language server's CSRF token (binary strings; spanreed#140),
    // and removes it from its own environment. `conveno spawn-run` hands it to the daemon, which
    // wakes the window with `agentapi send-message` (adapter README, "Quiet wake").
    windowTokenEnv: "ANTIGRAVITY_SERVER_CSRF_TOKEN",
    acp: {
      binaries: ["agy"],
      args: ["acp"],
      // agy 1.5.22 modes: default, accept-edits, plan.
      modes: { read: "plan", edit: "accept-edits", full: "default" },
      note: "Uses the sign-in cached by an interactive `agy`.",
      docs: ["https://antigravity.google/docs/cli/acp (agy acp, stdio)"],
    },
  },
  oneWindowPerHost: true,
  deliveryTier: "next_turn",
  launcher: { winCmdShim: true },
  conversationMetaKey: "antigravity.google/root_conversation_id",
} satisfies CliDescriptor;
