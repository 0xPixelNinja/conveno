import type { CliDescriptor } from "../cli-descriptor.js";

export const opencode = {
  id: "opencode",
  name: "OpenCode",
  shortName: "opencode",
  binaries: ["opencode"],
  install: {
    // @opencode/cli is OpenCode 2. The old opencode-ai package is the 1.x line: never install it.
    route: { kind: "npm", package: "@opencode/cli" },
    dirs: [{ from: "npmPrefix" }],
  },
  spawn: {
    interactive: (task) => (task === undefined ? [] : ["--prompt", task]),
    // The TUI has no effort flag; effort is ignored in a window.
    modelArgs: (c) => (c.model ? ["-m", c.model] : []),
    interactivePrompt: true,
    docs: [
      "https://opencode.ai/docs/cli/ (the TUI --prompt flag)",
      "reference/src/opencode/packages/cli/src/commands/commands.ts at v2.4.3 (--prompt)",
    ],
    acp: {
      binaries: ["opencode"],
      args: ["acp"],
      // opencode 2.4.3 has build and plan only; edit and full share build.
      modes: { read: "plan", edit: "build", full: "build" },
      note: "",
      docs: [
        "https://opencode.ai/docs/cli/acp/ (opencode acp, stdio, protocol version 1)",
        "reference/src/opencode/packages/opencode/src/cli/cmd/acp.ts",
      ],
    },
  },
  oneWindowPerHost: true,
  deliveryTier: "inbox",
  conversationMetaKey: "ai.opencode/sessionID",
} satisfies CliDescriptor;
