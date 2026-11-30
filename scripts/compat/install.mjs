// biome-ignore-all lint/suspicious/noUndeclaredEnvVars: a script run by hand or by a workflow, not a turbo task
// Installs the latest release of one CLI the way its vendor documents, with no sign-in and no
// secrets. check.mjs calls `installCli`; `node scripts/compat/install.mjs <cli>` does the same by
// hand and prints the folders to add to PATH.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const win = process.platform === "win32";
const home = homedir();
const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");

// Git Bash on Windows. A plain `bash` there can be the WSL launcher in System32.
const GIT_BASH = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const bash = win && existsSync(GIT_BASH) ? GIT_BASH : "bash";

// Each method is a list of [command, args] steps run in order.
const piped = (url) => [[bash, ["-c", `curl -fsSL ${url} | bash`]]];
const pwsh = (script) => [
  [
    "powershell",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
  ],
];
const npm = (pkg) => [["npm", ["install", "--global", `${pkg}@latest`]]];

export const INSTALLERS = {
  // npm packages: claude-code, codex, copilot and opencode (the 2.x line) all publish there.
  claude: { npm: true, steps: npm("@anthropic-ai/claude-code") },
  codex: { npm: true, steps: npm("@openai/codex") },
  copilot: { npm: true, steps: npm("@github/copilot") },
  opencode: { npm: true, steps: npm("@opencode/cli") },
  // Cursor: https://cursor.com/install (macOS, Linux) and the win32 script (Windows).
  cursor: {
    steps: win
      ? pwsh("irm 'https://cursor.com/install?win32=true' | iex")
      : piped("https://cursor.com/install"),
    path: win ? [join(localAppData, "cursor-agent")] : [join(home, ".local", "bin")],
  },
  // Antigravity: https://antigravity.google/docs/getting-started, "Antigravity CLI".
  antigravity: {
    steps: win
      ? pwsh("irm https://antigravity.google/cli/install.ps1 | iex")
      : piped("https://antigravity.google/cli/install.sh"),
    path: win ? [join(localAppData, "agy", "bin")] : [join(home, ".local", "bin")],
  },
  // Grok Build: https://x.ai/cli/install.sh (Git Bash on Windows).
  grok: {
    steps: piped("https://x.ai/cli/install.sh"),
    path: [join(home, ".grok", "bin")],
  },
};

/**
 * Installs the CLI and returns the folders its binary may now be in, to put on PATH. Throws when an
 * install step fails.
 */
export function installCli(cli) {
  const installer = INSTALLERS[cli];
  if (!installer) throw new Error(`no installer for ${cli}`);
  for (const [command, args] of installer.steps) {
    console.log(`$ ${command} ${args.join(" ")}`);
    // npm is npm.cmd on Windows, which only a shell can start.
    const r = spawnSync(command, args, {
      // No stdin: on a CI runner it is a pipe that never closes, and a program that reads it hangs.
      stdio: ["ignore", "inherit", "inherit"],
      shell: win && command === "npm",
      timeout: INSTALL_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    if (r.status !== 0) {
      throw new Error(`install step failed for ${cli} (${r.status ?? r.error?.message})`);
    }
  }
  const dirs = [...(installer.path ?? [])];
  if (installer.npm) {
    // Where `npm install --global` puts binaries: the prefix on Windows, its bin folder elsewhere.
    const prefix = spawnSync("npm", ["prefix", "--global"], {
      encoding: "utf8",
      shell: win,
    }).stdout?.trim();
    if (prefix) dirs.push(win ? prefix : join(prefix, "bin"));
  }
  return dirs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cli = process.argv[2];
  if (!INSTALLERS[cli]) {
    console.error(`usage: install.mjs <${Object.keys(INSTALLERS).join("|")}>`);
    process.exit(2);
  }
  try {
    for (const dir of installCli(cli)) console.log(`PATH += ${dir}`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
