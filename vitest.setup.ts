// Shared setup file: tests must not depend on the developer's own CLI session. Running inside
// Claude Code, Codex, Grok or opencode exports session ids and overrides that change what the
// adapters and the daemon do, so drop them before any test file loads. Tests that need one set it.
const PREFIXES = ["CLAUDE_CODE_", "CODEX_", "OPENCODE_", "GROK_", "ANTIGRAVITY_", "CONVENO_"];

for (const name of Object.keys(process.env)) {
  if (PREFIXES.some((p) => name.startsWith(p))) delete process.env[name];
}
