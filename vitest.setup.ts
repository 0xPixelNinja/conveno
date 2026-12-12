// Shared setup file: tests must not depend on the developer's own CLI session. Running inside
// Claude Code, Codex, Grok or opencode exports session ids and overrides that change what the
// adapters and the daemon do, so drop them before any test file loads. Tests that need one set it.
const PREFIXES = ["CLAUDE_CODE_", "CODEX_", "OPENCODE_", "GROK_", "ANTIGRAVITY_", "CONVENO_"];

for (const name of Object.keys(process.env)) {
  if (PREFIXES.some((p) => name.startsWith(p))) delete process.env[name];
}

// Tests never send usage data, whatever a test sets up around it.
process.env.CONVENO_TELEMETRY = "0";

// Nor do they set up a login start: that would reach the real systemd, launchd or registry.
process.env.CONVENO_NO_LOGIN_START = "1";

// Ink redraws after a key or click take a few hundred ms, and busy CI runners (Windows most of
// all) can push that past vitest's 1 s waitFor default. Give every waitFor 5 s unless a test asks
// for something else. A passing wait still returns as soon as it passes.
import { vi } from "vitest";

const waitFor = vi.waitFor.bind(vi);
vi.waitFor = ((callback, options) =>
  waitFor(
    callback,
    typeof options === "number" ? options : { timeout: 5000, ...options },
  )) as typeof vi.waitFor;
