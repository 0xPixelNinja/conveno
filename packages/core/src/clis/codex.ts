import type { CliDescriptor } from "../cli-descriptor.js";

export const codex = {
  id: "codex",
  name: "Codex",
  shortName: "codex",
  binaries: ["codex"],
  install: {
    route: { kind: "npm", package: "@openai/codex" },
    dirs: [{ from: "npmPrefix" }],
  },
  spawn: {
    interactive: (task) => (task === undefined ? [] : [task]),
    // Effort is `-c model_reasoning_effort=<e>`, Codex's config key for reasoning effort.
    modelArgs: (c) => [
      ...(c.model ? ["-m", c.model] : []),
      ...(c.effort ? ["-c", `model_reasoning_effort=${c.effort}`] : []),
    ],
    interactivePrompt: true,
    docs: [
      "https://developers.openai.com/codex/cli/reference (codex [PROMPT])",
      "reference/src/codex/codex-rs/tui/src/cli.rs (the optional PROMPT argument)",
    ],
    acp: {
      binaries: ["codex-acp"],
      args: [],
      adapterPackage: "@agentclientprotocol/codex-acp",
      // codex-acp runs `$CODEX_PATH app-server` when set, else the @openai/codex it bundles
      // (README "CODEX_PATH", dist `startCodexConnection`; cross-spawn on Windows takes a .cmd).
      cliPath: { env: "CODEX_PATH", binaries: ["codex"] },
      // Mode ids as codex-acp 2.10.0 reports them in session/new.
      modes: { read: "read-only", edit: "workspace-write", full: "agent-full-access" },
      note: "Codex has no ACP server of its own. The ACP project's npm package @agentclientprotocol/codex-acp provides one and uses the Codex sign-in. Run conveno setup to let Conveno fetch it with npx, or install it yourself.",
      docs: [
        "https://github.com/agentclientprotocol/codex-acp (Apache-2.0, built on the Codex app server)",
        "https://www.npmjs.com/package/@agentclientprotocol/codex-acp (bin codex-acp)",
        "reference/src/codex/codex-rs/app-server (the app server it drives)",
      ],
    },
  },
  // Codex runs every thread's MCP under one app-server process that several windows may share.
  oneWindowPerHost: false,
  deliveryTier: "next_turn",
  conversationMetaKey: "threadId",
} satisfies CliDescriptor;
