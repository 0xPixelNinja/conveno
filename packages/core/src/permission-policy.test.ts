import { describe, expect, it } from "vitest";
import { classifyPermission, pathInside } from "./permission-policy.js";

const repo = "/work/app";
const win = "C:\\work\\app";

const bash = (command: string, over: Record<string, unknown> = {}) =>
  classifyPermission({ tool: "Bash", command, cwd: repo, repoRoot: repo, ...over });

const reason = (v: ReturnType<typeof classifyPermission>): string => (v.relay ? "" : v.reason);

describe("pathInside", () => {
  it("compares by segments, not by prefix", () => {
    expect(pathInside(repo, "/work/app/src/a.ts", repo)).toBe(true);
    expect(pathInside(repo, "src/a.ts", repo)).toBe(true);
    expect(pathInside(repo, "/work/app", repo)).toBe(true);
    expect(pathInside(repo, "/work/app-other/x", repo)).toBe(false);
    expect(pathInside(repo, "../x", repo)).toBe(false);
    expect(pathInside(repo, "src/../../x", repo)).toBe(false);
  });

  it("handles Windows paths, case-insensitively, on any host", () => {
    expect(pathInside(win, "C:\\work\\app\\src\\a.ts", win)).toBe(true);
    expect(pathInside(win, "c:\\WORK\\app\\src", win)).toBe(true);
    expect(pathInside(win, "C:\\work\\app2\\x", win)).toBe(false);
    expect(pathInside(win, "D:\\work\\app\\x", win)).toBe(false);
    expect(pathInside(win, "src\\a.ts", win)).toBe(true);
    // A POSIX path is never inside a Windows repo.
    expect(pathInside(win, "/work/app/x", win)).toBe(false);
  });
});

describe("classifyPermission: what stays local", () => {
  it("relays plain in-repo work", () => {
    for (const c of [
      "pnpm test",
      "npm run build",
      "node scripts/check.mjs",
      "git status",
      "git commit -m 'fix'",
      "ls -la src",
      "rm build/out.js",
      "cat src/index.ts | grep foo",
      "FOO=1 pnpm lint",
      "echo hi > build/log.txt",
    ]) {
      expect(bash(c), c).toEqual({ relay: true });
    }
  });

  it("keeps network commands local", () => {
    for (const c of [
      "curl -sS example.com",
      "wget -O out.txt http://x.test/a",
      "ssh host ls",
      "git push origin main",
      "git fetch",
      "git clone x",
      "npm install left-pad",
      "pnpm add zod",
      "pip install requests",
      "cargo add serde",
      "npx something",
      "gh pr create",
      "docker run x",
      "nc -l 9",
      "echo hi && curl x",
      "pnpm test; curl x",
      "ls | nc host 9",
      "echo x > /dev/tcp/1.2.3.4/80",
      "powershell -c 'iwr x'",
    ]) {
      expect(bash(c).relay, c).toBe(false);
    }
  });

  it("keeps credential and agent-settings paths local", () => {
    for (const c of [
      "cat .env",
      "cat .env.local",
      "cat ~/.ssh/id_rsa",
      "cat config/secrets.json",
      "cp key.pem build/",
      "cat .aws/credentials",
      "cat .npmrc",
      "echo x >> .claude/settings.json",
      "cat .codex/config.toml",
      "cat .git/config",
      "echo x > .git/hooks/pre-commit",
      "cat .mcp.json",
      "cat tokens.txt",
      "API_KEY=abc123 pnpm test",
      "pnpm test --password hunter2",
      "echo bearer xyz > build/out",
    ]) {
      expect(bash(c).relay, c).toBe(false);
    }
  });

  it("keeps paths outside the repo local", () => {
    for (const c of [
      "cat /etc/passwd",
      "rm -rf /",
      "ls ..",
      "cat ../other/file",
      "cp a /tmp/b",
      "cat ~/notes",
      "cd /work/app-other && ls",
      "tee --output=/tmp/x < a",
      "echo x 2>/tmp/err",
      "sed -i s/a/b/ src/../../x",
    ]) {
      expect(bash(c).relay, c).toBe(false);
    }
    expect(bash("cat /work/app/src/a.ts")).toEqual({ relay: true });
    expect(bash("echo hi > /dev/null")).toEqual({ relay: true });
  });

  it("keeps elevated rights, inline code and opaque shell constructs local", () => {
    for (const c of [
      "sudo make install",
      "su -c ls",
      "bash -c 'ls'",
      "node -e 'process.exit()'",
      "python3 -c 'print(1)'",
      "eval ls",
      "echo $(whoami)",
      "echo `id`",
      "ls $HOME",
      "cat a | sh",
      "source env.sh",
      "bash",
    ]) {
      expect(bash(c).relay, c).toBe(false);
    }
  });

  it("explains why", () => {
    expect(reason(bash("curl x"))).toContain("curl");
    expect(reason(bash("cat ~/.ssh/id_rsa"))).toMatch(/credential|home/);
    expect(reason(bash("cat /etc/hosts"))).toContain("outside the repo");
    expect(reason(bash("git push"))).toContain("remote");
  });

  it("needs a repo, a command, and a working folder inside the repo", () => {
    expect(bash("ls", { repoRoot: undefined }).relay).toBe(false);
    expect(classifyPermission({ tool: "Bash", repoRoot: repo, cwd: repo }).relay).toBe(false);
    expect(bash("ls", { cwd: "/work/other" }).relay).toBe(false);
    // The working folder may be a subfolder, and relative names resolve against it.
    expect(bash("cat ../a.ts", { cwd: "/work/app/src" })).toEqual({ relay: true });
    expect(bash("cat ../../a.ts", { cwd: "/work/app/src" }).relay).toBe(false);
  });

  it("keeps MCP and unknown tools local", () => {
    expect(classifyPermission({ tool: "mcp__fs__read", repoRoot: repo, cwd: repo }).relay).toBe(
      false,
    );
    expect(classifyPermission({ tool: "WebFetch", repoRoot: repo, cwd: repo }).relay).toBe(false);
    expect(classifyPermission({ tool: "Task", repoRoot: repo, cwd: repo }).relay).toBe(false);
  });
});

describe("classifyPermission: file edits", () => {
  const edit = (paths: string[] | undefined, tool = "Edit") =>
    classifyPermission({ tool, paths, cwd: repo, repoRoot: repo });

  it("relays edits inside the repo", () => {
    expect(edit(["/work/app/src/a.ts"])).toEqual({ relay: true });
    expect(edit(["src/a.ts"], "Write")).toEqual({ relay: true });
    expect(edit(["a.ts", "b.ts"], "apply_patch")).toEqual({ relay: true });
  });

  it("keeps edits outside the repo, of credentials, or with no named file local", () => {
    expect(edit(["/etc/hosts"]).relay).toBe(false);
    expect(edit(["../x.ts"]).relay).toBe(false);
    expect(edit(["a.ts", "/tmp/b.ts"]).relay).toBe(false);
    expect(edit([".env"]).relay).toBe(false);
    expect(edit([".claude/settings.json"]).relay).toBe(false);
    expect(edit([]).relay).toBe(false);
    expect(edit(undefined).relay).toBe(false);
  });

  it("works for a Windows repo", () => {
    const v = classifyPermission({
      tool: "Edit",
      paths: ["C:\\work\\app\\src\\a.ts"],
      cwd: win,
      repoRoot: win,
    });
    expect(v).toEqual({ relay: true });
    expect(
      classifyPermission({ tool: "Edit", paths: ["C:\\Users\\me\\x"], cwd: win, repoRoot: win })
        .relay,
    ).toBe(false);
  });
});
