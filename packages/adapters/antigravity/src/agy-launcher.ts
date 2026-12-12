import { readFile, realpath, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { type AdapterEnv, CLIS, type ConfigChange, dataDir } from "@conveno/core";

const TOKEN_ENV = CLIS.antigravity.spawn.windowTokenEnv;
const MARKER = "Written by Conveno.";
const BLOCK_START = "# >>> conveno >>>";
const BLOCK_END = "# <<< conveno <<<";
const MISSING = "Conveno could not find agy. Run conveno setup again.";

const read = (path: string): Promise<string | null> =>
  readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });

const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isFile() && (process.platform === "win32" || (s.mode & 0o111) !== 0),
    () => false,
  );

const same = async (a: string, b: string): Promise<boolean> =>
  a === b || (await realpath(a).catch(() => a)) === (await realpath(b).catch(() => b));

const pathDirs = (env: AdapterEnv): string[] => {
  const raw = Object.entries(env.env).find(([k]) => k.toLowerCase() === "path")?.[1] ?? "";
  return raw
    .split(env.platform === "win32" ? ";" : ":")
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
};

async function firstOnPath(
  env: AdapterEnv,
  name: string,
  skip?: string,
): Promise<string | undefined> {
  const p = env.platform === "win32" ? win32 : posix;
  for (const dir of pathDirs(env)) {
    if (skip && (await same(dir, skip))) continue;
    if (await isFile(p.join(dir, name))) return p.join(dir, name);
  }
  return undefined;
}

/**
 * The folder the launcher goes in. POSIX: Conveno's own `shims` folder, which a marked block in
 * the shell rc puts first on PATH. Windows: next to the `conveno.cmd` npm put on PATH, because the
 * user PATH lives in the registry, which setup does not change.
 */
async function launcherDir(env: AdapterEnv): Promise<string | undefined> {
  if (env.platform !== "win32")
    return posix.join(dataDir(env.platform, env.env, env.home), "shims");
  if (!env.conveno.launcher?.cmdShim) return undefined;
  const shim = await firstOnPath(env, "conveno.cmd");
  return shim ? win32.dirname(shim) : undefined;
}

export function agyLauncherText(platform: string, agy: string, localAppData?: string): string {
  if (platform === "win32") {
    let target = agy.replace(/%/g, "%%");
    if (localAppData && agy.toLowerCase().startsWith(`${localAppData.toLowerCase()}\\`)) {
      target = `%LOCALAPPDATA%${agy.slice(localAppData.length).replace(/%/g, "%%")}`;
    }
    return [
      `@rem ${MARKER} \`conveno uninstall\` removes this file.`,
      "@setlocal",
      `@if not exist "${target}" (echo ${MISSING} 1>&2& exit /b 1)`,
      `@for /f %%t in ('node -p "require(\`crypto\`).randomBytes(32).toString(\`hex\`)"') do @set "${TOKEN_ENV}=%%t"`,
      `@"${target}" %*`,
      "",
    ].join("\r\n");
  }
  const q = `"${agy.replace(/(["\\$`])/g, "\\$1")}"`;
  return [
    "#!/bin/sh",
    `# ${MARKER} \`conveno uninstall\` removes this file.`,
    `[ -x ${q} ] || { echo "${MISSING}" >&2; exit 127; }`,
    `${TOKEN_ENV}=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \\n')`,
    `export ${TOKEN_ENV}`,
    `exec ${q} "$@"`,
    "",
  ].join("\n");
}

const blockText = (dir: string): string =>
  `${BLOCK_START}\nexport PATH="${dir.replace(/(["\\$`])/g, "\\$1")}:$PATH"\n${BLOCK_END}\n`;

const BLOCK = new RegExp(`${BLOCK_START}\\n[\\s\\S]*?${BLOCK_END}\\n?`);

const rcFiles = (env: AdapterEnv): string[] =>
  [".bashrc", ".zshrc"].map((f) => posix.join(env.home, f));

async function rcChanges(env: AdapterEnv, dir: string): Promise<ConfigChange[]> {
  const files = await Promise.all(
    rcFiles(env).map(async (path) => ({ path, raw: await read(path) })),
  );
  const shell = posix.basename(env.env.SHELL ?? "") === "zsh" ? ".zshrc" : ".bashrc";
  const targets = files.some((f) => f.raw !== null)
    ? files.filter((f) => f.raw !== null)
    : files.filter((f) => f.path.endsWith(shell));
  const block = blockText(dir);
  const changes: ConfigChange[] = [];
  for (const { path, raw } of targets) {
    const text = raw ?? "";
    if (text.includes(block)) continue;
    const had = BLOCK.test(text);
    const after = had
      ? text.replace(BLOCK, block)
      : `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${block}`;
    changes.push({
      component: "hooks",
      kind: had ? "update" : "add",
      parts: [{ name: "agy launcher", kind: had ? "update" : "add" }],
      path,
      before: raw,
      after,
      description: `Put Conveno's agy launcher first on PATH in new terminals (${posix.basename(path)}).`,
    });
  }
  return changes;
}

/**
 * Setup's agy launcher: it starts the real agy with a fresh token in `windowTokenEnv`, so the
 * daemon can wake every agy window the way it wakes the windows Conveno opens. The token is made
 * on every start, for every command: agy only uses it for a language server that process starts.
 */
export async function planAgyLauncher(env: AdapterEnv): Promise<ConfigChange[]> {
  const dir = await launcherDir(env);
  if (!dir) return [];
  const win = env.platform === "win32";
  const agy = await firstOnPath(env, win ? "agy.exe" : "agy", dir);
  if (!agy) return [];
  const path = (win ? win32 : posix).join(dir, win ? "agy.cmd" : "agy");
  const text = agyLauncherText(env.platform, agy, env.env.LOCALAPPDATA);
  if (win && !/^[\x20-\x7e\r\n]*$/.test(text)) return [];
  const before = await read(path);
  if (before !== null && !before.includes(MARKER)) return [];
  const changes: ConfigChange[] = [];
  if (before !== text) {
    changes.push({
      component: "hooks",
      kind: before === null ? "add" : "update",
      parts: [{ name: "agy launcher", kind: before === null ? "add" : "update" }],
      path,
      before,
      after: text,
      ...(win ? {} : { mode: 0o755, pruneEmptyDir: 1 }),
      description:
        "Add an agy launcher, so Conveno can wake any Antigravity window without a step in the chat.",
    });
  }
  if (!win) changes.push(...(await rcChanges(env, dir)));
  return changes;
}

export async function uninstallAgyLauncher(env: AdapterEnv): Promise<ConfigChange[]> {
  const changes: ConfigChange[] = [];
  const dir = await launcherDir(env);
  if (dir) {
    const win = env.platform === "win32";
    const path = (win ? win32 : posix).join(dir, win ? "agy.cmd" : "agy");
    const before = await read(path);
    if (before?.includes(MARKER)) {
      changes.push({
        component: "hooks",
        kind: "remove",
        path,
        before,
        after: "",
        deleteFile: true,
        ...(win ? {} : { pruneEmptyDir: 1 }),
        description: "Remove Conveno's agy launcher.",
      });
    }
  }
  if (env.platform === "win32") return changes;
  for (const path of rcFiles(env)) {
    const before = await read(path);
    if (before === null || !BLOCK.test(before)) continue;
    const after = before.replace(BLOCK, "");
    changes.push({
      component: "hooks",
      kind: "remove",
      path,
      before,
      after,
      ...(after === "" ? { deleteFile: true } : {}),
      description: `Remove Conveno's agy launcher from PATH (${posix.basename(path)}).`,
    });
  }
  return changes;
}
