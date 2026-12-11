import type { CliDescriptor } from "../cli-descriptor.js";

export const claude = {
  id: "claude",
  name: "Claude Code",
  shortName: "claude",
  binaries: ["claude"],
  install: {
    route: {
      kind: "script",
      sh: "https://claude.ai/install.sh",
      ps: "https://claude.ai/install.ps1",
    },
    dirs: [{ from: "home", path: [".local", "bin"] }],
  },
  spawn: {
    interactive: (task) => (task === undefined ? [] : [task]),
    modelArgs: (c) => [
      ...(c.model ? ["--model", c.model] : []),
      ...(c.effort ? ["--effort", c.effort] : []),
    ],
    interactivePrompt: true,
    docs: ['https://code.claude.com/docs/en/cli-reference (claude "query")'],
    acp: {
      binaries: ["claude-agent-acp"],
      args: [],
      adapterPackage: "@agentclientprotocol/claude-agent-acp",
      // Mode ids as claude-agent-acp 0.110.0 reports them in session/new.
      modes: { read: "plan", edit: "acceptEdits", full: "bypassPermissions" },
      note: "Claude Code has no ACP server of its own. The ACP project's npm package @agentclientprotocol/claude-agent-acp provides one and uses the Claude Code sign-in. Run conveno setup to let Conveno fetch it with npx, or install it yourself.",
      docs: [
        "https://github.com/agentclientprotocol/claude-agent-acp (Apache-2.0, maintained by the ACP project)",
        "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp (bin claude-agent-acp)",
      ],
    },
  },
  oneWindowPerHost: true,
  deliveryTier: "next_turn",
} satisfies CliDescriptor;
