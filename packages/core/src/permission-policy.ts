import { posix, win32 } from "node:path";

/**
 * What the permission relay may hand to the orchestrator. A deny-list of decisions that always
 * stay with the CLI's own prompt (and so with the person): anything outside the worker's repo,
 * network, credentials, elevated rights, and anything this file cannot read with certainty.
 *
 * This is a conservative text check, not a sandbox. It decides what is worth asking the
 * orchestrator; it does not make an allowed command safe. SECURITY.md has the threat model.
 */
export interface PermissionCall {
  /** The tool as the CLI names it: `Bash`, `apply_patch`, `Edit`. */
  tool: string;
  /** The shell command, for shell tools. */
  command?: string | undefined;
  /** Files the call touches, as the CLI reports them. */
  paths?: readonly string[] | undefined;
  /** Working folder of the call. */
  cwd?: string | undefined;
  /** Git root of the asking session. Without one nothing is relayed. */
  repoRoot?: string | undefined;
}

export type PermissionVerdict = { relay: true } | { relay: false; reason: string };

const WIN_PATH = /^[A-Za-z]:[\\/]|^\\\\/;
const api = (p: string) => (WIN_PATH.test(p) ? win32 : posix);

const SHELL_TOOLS = new Set([
  "bash",
  "shell",
  "powershell",
  "local_shell",
  "exec_command",
  "run_shell_command",
]);
const EDIT_TOOLS = new Set(["edit", "write", "multiedit", "notebookedit", "apply_patch"]);

const local = (reason: string): PermissionVerdict => ({ relay: false, reason });

/** Is `path` inside `root`? Compared by path segments, case-insensitively on Windows-style paths. */
export function pathInside(root: string, path: string, cwd: string): boolean {
  const p = api(root);
  const fold = (s: string) => (p === win32 ? s.toLowerCase() : s);
  const abs = api(path).isAbsolute(path) ? path : api(cwd).resolve(cwd, path);
  // A POSIX-style path against a Windows root (or the reverse) is never inside it.
  if (api(abs) !== p) return false;
  const rel = p.relative(fold(p.resolve(root)), fold(p.resolve(abs)));
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
}

const CREDENTIAL_NAMES = new Set([
  ".env",
  ".ssh",
  ".aws",
  ".gnupg",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  ".gitconfig",
  ".kube",
  ".docker",
  ".claude",
  ".codex",
  ".cursor",
  ".copilot",
  ".conveno",
  ".mcp.json",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "auth.json",
  "daemon.token",
]);
const CREDENTIAL_PATTERNS = [
  /^\.env\./,
  /\.(pem|key|p12|pfx|jks|keystore)$/,
  /^(secret|credential|password|token)s?(\.[a-z0-9]+)?$/,
  /\.(token|secret)$/,
];

/** Words of a path or command: split on separators, quotes and shell punctuation. */
function words(text: string): string[] {
  return text
    .replace(/\\/g, "/")
    .split(/[\s/=:;|&<>()'"`,]+/)
    .filter((w) => w !== "");
}

function touchesCredentials(text: string): string | null {
  const flat = text.replace(/\\/g, "/").toLowerCase();
  if (/(^|[\s/"'=:;|&<>()`])\.git\/(hooks|config)(\/|$|[\s"'`;|&<>()])/.test(flat))
    return "changes git hooks or config";
  for (const w of words(flat)) {
    if (CREDENTIAL_NAMES.has(w) || CREDENTIAL_PATTERNS.some((r) => r.test(w))) {
      return `touches ${w}, which can hold credentials or agent settings`;
    }
  }
  return null;
}

const NETWORK_TOOLS = new Set([
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "nmap",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "ftp",
  "telnet",
  "socat",
  "dig",
  "nslookup",
  "ping",
  "gh",
  "aws",
  "gcloud",
  "az",
  "kubectl",
  "docker",
  "podman",
  "terraform",
  "invoke-webrequest",
  "invoke-restmethod",
  "iwr",
  "irm",
]);
const ELEVATED = new Set(["sudo", "su", "doas", "runas"]);
const INLINE_CODE = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "node",
  "python",
  "python3",
  "perl",
  "ruby",
  "deno",
  "bun",
  "pwsh",
  "powershell",
  "cmd",
]);
const INLINE_FLAGS = new Set(["-c", "-e", "-p", "--eval", "--command", "/c", "-command", "-enc"]);
const GIT_NETWORK = new Set(["push", "pull", "fetch", "clone", "remote", "ls-remote", "submodule"]);
const PACKAGE_MANAGERS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "npx",
  "pnpx",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "cargo",
  "go",
  "gem",
  "bundle",
  "composer",
  "brew",
  "apt",
  "apt-get",
  "dnf",
  "yum",
  "choco",
  "winget",
]);
const FETCHING = new Set([
  "install",
  "i",
  "add",
  "ci",
  "update",
  "upgrade",
  "publish",
  "get",
  "fetch",
  "dlx",
  "exec",
  "x",
  "download",
  "sync",
]);

const baseWord = (t: string): string =>
  (t.replace(/\\/g, "/").split("/").pop() ?? t).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");

/** Split a command on `;`, `&&`, `||`, `|`, `&` and newlines into token lists. */
function segments(command: string): string[][] {
  return command
    .split(/&&|\|\||[;|&\n\r]/)
    .map((s) => (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, "")))
    .filter((t) => t.length > 0);
}

function shellVerdict(command: string, cwd: string, repoRoot: string): PermissionVerdict | null {
  if (/\$|`|<\(|>\(|\\\r?\n/.test(command)) {
    return local("uses variables or command substitution, so what it runs cannot be read");
  }
  if (/(https?|ftp|ssh|git):\/\/|git@[\w.-]+:|\/dev\/(tcp|udp)\//i.test(command)) {
    return local("reaches a network address");
  }
  const cred = touchesCredentials(command);
  if (cred) return local(cred);
  // The command text goes to another session, maybe on another provider: keep secrets out of it.
  if (
    /api[_-]?key|secret|passw|token|bearer|authorization|credential|private[_-]?key/i.test(command)
  ) {
    return local("mentions a secret, which must not be sent to another session");
  }
  for (const tokens of segments(command)) {
    let i = 0;
    // Skip leading environment assignments such as `CI=1`.
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? "")) i++;
    const exe = baseWord(tokens[i] ?? "");
    const rest = tokens.slice(i + 1);
    const sub = rest.find((t) => !t.startsWith("-"))?.toLowerCase();
    if (ELEVATED.has(exe)) return local("asks for elevated rights");
    if (exe === "eval" || exe === "source" || exe === ".") return local("runs code it cannot show");
    if (NETWORK_TOOLS.has(exe)) return local(`uses ${exe}, which reaches the network`);
    if (exe === "git" && sub && GIT_NETWORK.has(sub)) {
      return local(`runs git ${sub}, which reaches a remote`);
    }
    if (PACKAGE_MANAGERS.has(exe) && sub && FETCHING.has(sub)) {
      return local(`runs ${exe} ${sub}, which fetches or publishes packages`);
    }
    if (exe === "npx" || exe === "pnpx") return local(`runs ${exe}, which fetches packages`);
    if (INLINE_CODE.has(exe) && rest.some((t) => INLINE_FLAGS.has(t.toLowerCase()))) {
      return local(`runs inline code through ${exe}`);
    }
    if (/^(sh|bash|zsh|dash|pwsh|powershell)$/.test(exe) && rest.length === 0) {
      return local("starts a shell");
    }
  }
  if (/\|\s*(sh|bash|zsh|dash|pwsh|powershell)\b/i.test(command)) {
    return local("pipes into a shell");
  }
  // Every word that names a place must stay inside the repo.
  for (const tokens of segments(command)) {
    for (const raw of tokens) {
      // `--out=/x`, `2>/x` and `>> /x` name a place after the operator.
      const t = raw.replace(/^[^=]*=/, "").replace(/^\d*[<>]+&?/, "");
      if (t === "" || t === "/dev/null") continue;
      if (t.startsWith("~")) return local("names the home folder");
      const placeLike = /^([A-Za-z]:[\\/]|[\\/]|\.\.([\\/]|$))|[\\/]\.\.([\\/]|$)/.test(t);
      if (placeLike && !pathInside(repoRoot, t, cwd)) return local(`names ${t}, outside the repo`);
    }
  }
  return null;
}

export function classifyPermission(call: PermissionCall): PermissionVerdict {
  const tool = call.tool.trim().toLowerCase();
  if (!call.repoRoot)
    return local("the session is not in a git repo, so there is no repo to stay in");
  const cwd = call.cwd ?? call.repoRoot;
  if (!pathInside(call.repoRoot, cwd, call.repoRoot))
    return local("the working folder is outside the repo");
  if (tool.startsWith("mcp__") || tool.startsWith("mcp:")) {
    return local("MCP tools can reach anything, so they stay with the person");
  }
  const isShell = SHELL_TOOLS.has(tool);
  const isEdit = EDIT_TOOLS.has(tool);
  if (!isShell && !isEdit) return local(`${call.tool} is not a tool the relay handles`);

  const paths = call.paths ?? [];
  for (const p of paths) {
    if (!pathInside(call.repoRoot, p, cwd)) return local(`${p} is outside the repo`);
    const cred = touchesCredentials(p);
    if (cred) return local(cred);
  }
  if (isEdit) {
    if (paths.length === 0) return local("the CLI did not say which files it changes");
    return { relay: true };
  }
  const command = call.command?.trim();
  if (!command) return local("the CLI did not send the command");
  return shellVerdict(command, cwd, call.repoRoot) ?? { relay: true };
}
