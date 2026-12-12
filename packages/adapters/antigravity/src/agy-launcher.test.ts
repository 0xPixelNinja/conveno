import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEnv, ConfigChange } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apply, put } from "../../claude/src/contract-kit.js";
import { agyLauncherText, planAgyLauncher, uninstallAgyLauncher } from "./agy-launcher.js";

let root: string;
let home: string;
let realBin: string;
let shims: string;

const FAKE_AGY = `#!/bin/sh
for a in "$@"; do echo "arg:$a"; done
echo "token:$ANTIGRAVITY_SERVER_CSRF_TOKEN"
read line && echo "stdin:$line"
exit 7
`;

const env = (path: string): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: "" }),
  conveno: { command: ["conveno"] },
  env: { HOME: home, XDG_DATA_HOME: join(root, "data"), PATH: path, SHELL: "/bin/bash" },
});

const pathWith = (...dirs: string[]) => [...dirs, "/usr/bin", "/bin"].join(":");

async function applyMode(changes: ConfigChange[]): Promise<void> {
  await apply(changes);
  for (const c of changes) if (c.mode && !c.deleteFile) await chmod(c.path, c.mode);
}

const run = (path: string, args: string[], input = "hi\n") =>
  spawnSync("agy", args, { env: { PATH: path }, input, encoding: "utf8" });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conveno-agy-launcher-"));
  home = join(root, "home");
  realBin = join(root, "real");
  shims = join(root, "data", "conveno", "shims");
  await put(join(realBin, "agy"), FAKE_AGY);
  await chmod(join(realBin, "agy"), 0o755);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("agy launcher", () => {
  it.skipIf(process.platform === "win32")(
    "runs the real agy with the args, stdin, a fresh token and its exit code (POSIX shell)",
    async () => {
      await applyMode(await planAgyLauncher(env(pathWith(shims, realBin))));
      const path = pathWith(shims, realBin);
      const first = run(path, ["-p", "a b"]);
      expect(first.status).toBe(7);
      expect(first.stdout).toContain("arg:-p\narg:a b\n");
      expect(first.stdout).toContain("stdin:hi");
      const token = (r: typeof first) => /token:(\S*)/.exec(r.stdout)?.[1];
      expect(token(first)).toMatch(/^[0-9a-f]{64}$/);
      expect(token(run(path, []))).not.toBe(token(first));
    },
  );

  it.skipIf(process.platform === "win32")(
    "never records itself as the real agy (POSIX launcher needs exec bits)",
    async () => {
      await applyMode(await planAgyLauncher(env(pathWith(shims, realBin))));
      const launcher = await readFile(join(shims, "agy"), "utf8");
      expect(launcher).toContain(join(realBin, "agy"));
      expect(await planAgyLauncher(env(pathWith(shims)))).toEqual([]);
      expect(await planAgyLauncher(env(pathWith(shims, realBin)))).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "tells the person to run setup again when the real agy is gone (POSIX shell)",
    async () => {
      await applyMode(await planAgyLauncher(env(pathWith(shims, realBin))));
      await rm(realBin, { recursive: true });
      const r = run(pathWith(shims), []);
      expect(r.status).toBe(127);
      expect(r.stderr).toMatch(/conveno setup/);
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
    },
  );

  it.skipIf(process.platform === "win32")(
    "puts its folder first on PATH in a marked block and removes exactly that (POSIX launcher needs exec bits)",
    async () => {
      const rc = join(home, ".bashrc");
      const mine = 'export PATH="$HOME/.local/bin:$PATH"\nalias ll="ls -l"';
      await put(rc, mine);
      await applyMode(await planAgyLauncher(env(pathWith(realBin))));
      const added = await readFile(rc, "utf8");
      expect(added.startsWith(`${mine}\n`)).toBe(true);
      expect(added).toContain(`export PATH="${shims}:$PATH"`);
      expect(await planAgyLauncher(env(pathWith(realBin)))).toEqual([]);

      const gone = await uninstallAgyLauncher(env(pathWith(realBin)));
      await apply(gone);
      expect(await readFile(rc, "utf8")).toBe(`${mine}\n`);
      expect(spawnSync("test", ["-e", join(shims, "agy")]).status).not.toBe(0);
      expect(await uninstallAgyLauncher(env(pathWith(realBin)))).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "writes the shell's rc file when there is none, and deletes it again (POSIX launcher needs exec bits)",
    async () => {
      const zsh = {
        ...env(pathWith(realBin)),
        env: { ...env(pathWith(realBin)).env, SHELL: "/bin/zsh" },
      };
      const changes = await planAgyLauncher(zsh);
      expect(changes.map((c) => c.path)).toEqual([join(shims, "agy"), join(home, ".zshrc")]);
      await applyMode(changes);
      const gone = await uninstallAgyLauncher(zsh);
      expect(gone.every((c) => c.deleteFile)).toBe(true);
    },
  );

  it("leaves an agy file that is not Conveno's alone", async () => {
    await put(join(shims, "agy"), "#!/bin/sh\necho mine\n");
    const changes = await planAgyLauncher(env(pathWith(realBin)));
    expect(changes.map((c) => c.path)).not.toContain(join(shims, "agy"));
    expect((await uninstallAgyLauncher(env(pathWith(realBin)))).map((c) => c.path)).not.toContain(
      join(shims, "agy"),
    );
  });

  it("writes a Windows launcher that makes the token with node and passes the args on", () => {
    const text = agyLauncherText(
      "win32",
      "C:\\Users\\Zoë\\AppData\\Local\\agy\\bin\\agy.exe",
      "C:\\Users\\Zoë\\AppData\\Local",
    );
    expect(text).toMatch(/^[\x20-\x7e\r\n]*$/);
    expect(text).toContain('"%LOCALAPPDATA%\\agy\\bin\\agy.exe" %*');
    expect(text).toContain("ANTIGRAVITY_SERVER_CSRF_TOKEN=%%t");
    expect(text).toContain("randomBytes(32)");
    expect(text.split("\r\n").length).toBeGreaterThan(3);
  });
});
