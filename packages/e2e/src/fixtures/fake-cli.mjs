// Fake coding CLI for the spawn tests. Answers `--version` like a real one, writes its arguments
// to FAKE_ARGS_OUT, then does what a CLI with an MCP server does: starts the Conveno MCP server as
// a child over stdio and completes the handshake, so the session registers. Stays alive until
// killed.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { endWithTestRun } from "./lifetime.mjs";

endWithTestRun();
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("1.0.0 (Fake Code)\n");
  process.exit(0);
}

if (process.env.FAKE_ARGS_OUT) {
  writeFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify({ args, cwd: process.cwd() }));
}
process.stdout.write(`fake cli started with ${args.length} arguments\n`);

if (process.env.FAKE_EXIT_AT_START) process.exit(Number(process.env.FAKE_EXIT_AT_START));

const here = dirname(fileURLToPath(import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(here, "mcp-entry.mjs")],
  cwd: process.cwd(),
  env: { ...process.env, FAKE_CLI: process.env.FAKE_CLI_KIND ?? "claude" },
  stderr: "ignore",
});
const client = new Client({ name: "fake-cli", version: "0.0.0" });
await client.connect(transport);
await client.callTool({ name: "whoami", arguments: {} });

setInterval(() => {}, 60_000);
