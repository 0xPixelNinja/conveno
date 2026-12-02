// Trust Conveno's Codex hooks without a keystroke. Codex runs a non-managed hook only after the
// user reviews it (`/hooks`), and records the trust as `hooks.state."<key>".trusted_hash` in
// `~/.codex/config.toml`. This does what `/hooks` does for the Conveno hooks only, through Codex's
// own app-server (`hooks/list`, then `config/batchWrite`); the hash is Codex's, never ours. Plain
// erasable TypeScript with no imports from this package: packages/e2e/real-cli/wake.mjs loads it
// through Node's type stripping.

import { spawn } from "node:child_process";

export interface HookMeta {
  key: string;
  command?: string;
  currentHash: string;
  trustStatus: string;
  isManaged?: boolean;
}

/** Test seam: the one function of node:child_process used here. */
export type SpawnFn = typeof spawn;

export interface AppServerOpts {
  /** The program and arguments to run, planned for the platform (`planSpawn`). */
  file: string;
  args: string[];
  cwd: string;
  windowsVerbatimArguments?: boolean;
  /** The environment the program runs with. Default: this process's. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Per request. Default 30 s. */
  timeoutMs?: number;
  spawnFn?: SpawnFn;
}

/** A hook handler of Conveno: it runs `... hook codex <event>`. Never a managed hook. */
export const isConvenoHook = (h: HookMeta): boolean =>
  !h.isManaged &&
  /\bhook codex (SessionStart|UserPromptSubmit|Stop|PermissionRequest)\s*$/.test(
    (h.command ?? "").trim(),
  );

type Reply = { result?: unknown; error?: { message?: string } };

async function withAppServer<T>(
  o: AppServerOpts,
  run: (request: (method: string, params: object) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  const child = (o.spawnFn ?? spawn)(o.file, o.args, {
    cwd: o.cwd,
    ...(o.env ? { env: { ...o.env } } : {}),
    windowsHide: true,
    windowsVerbatimArguments: o.windowsVerbatimArguments,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  let stderr = "";
  let nextId = 1;
  let spawnError: Error | undefined;
  const pending = new Map<number, (m: Reply) => void>();
  child.on("error", (e: Error) => {
    spawnError = e;
    for (const done of pending.values()) done({ error: { message: e.message } });
  });
  child.stderr?.on("data", (d: unknown) => {
    stderr += String(d);
  });
  child.stdout?.on("data", (d: unknown) => {
    buf += String(d);
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      try {
        const m = JSON.parse(line);
        if (typeof m.id === "number") pending.get(m.id)?.(m);
      } catch {
        // Not a JSON-RPC line.
      }
    }
  });
  const request = (method: string, params: object): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (spawnError) return reject(spawnError);
      const id = nextId++;
      const timer = setTimeout(
        () => reject(new Error(`${method} timed out. stderr: ${stderr.slice(-300)}`)),
        o.timeoutMs ?? 30_000,
      );
      pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(`${method}: ${m.error.message ?? "error"}`));
        else resolve(m.result);
      });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await request("initialize", { clientInfo: { name: "conveno", version: "0.0.0" } });
    child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
    return await run(request);
  } finally {
    child.stdin?.end();
    setTimeout(() => child.kill(), 2_000).unref();
  }
}

const listHooks = async (
  request: (method: string, params: object) => Promise<unknown>,
  cwd: string,
): Promise<HookMeta[]> => {
  const list = (await request("hooks/list", { cwds: [cwd] })) as {
    data?: { hooks?: HookMeta[] }[];
  };
  return (list.data?.[0]?.hooks ?? []).filter(isConvenoHook);
};

/** Conveno's hooks as Codex sees them now, whatever their trust status. */
export const convenoHooks = (o: AppServerOpts): Promise<HookMeta[]> =>
  withAppServer(o, (request) => listHooks(request, o.cwd));

/** Trusted keys, to give back to `untrustHooks`. Only Conveno's hooks that need it are touched. */
export async function trustConvenoHooks(
  file: string,
  args: string[],
  cwd: string,
  windowsVerbatimArguments?: boolean,
  extra: Pick<AppServerOpts, "timeoutMs" | "spawnFn" | "env"> = {},
): Promise<string[]> {
  const o: AppServerOpts = {
    file,
    args,
    cwd,
    ...(windowsVerbatimArguments === undefined ? {} : { windowsVerbatimArguments }),
    ...extra,
  };
  return withAppServer(o, async (request) => {
    const ours = (await listHooks(request, cwd)).filter(
      (h) => h.trustStatus === "untrusted" || h.trustStatus === "modified",
    );
    if (ours.length === 0) return [];
    const value = Object.fromEntries(ours.map((h) => [h.key, { trusted_hash: h.currentHash }]));
    await request("config/batchWrite", {
      edits: [{ keyPath: "hooks.state", value, mergeStrategy: "upsert" }],
      reloadUserConfig: true,
    });
    return ours.map((h) => h.key);
  });
}

/** The key of a `[hooks.state."<key>"]` (or single-quoted) table head, or undefined for any other line. */
export function hookStateKey(line: string): string | undefined {
  const m = /^\[hooks\.state\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\]$/.exec(line.trim());
  if (!m) return undefined;
  return m[2] ?? (m[1] ?? "").replace(/\\(.)/g, "$1");
}

/** Remove the `[hooks.state."<key>"]` tables for these keys from a config.toml text. */
export function untrustHooks(toml: string, keys: string[]): string {
  const drop = new Set(keys);
  const out: string[] = [];
  let skipping = false;
  for (const line of toml.split("\n")) {
    const t = line.trim();
    if (t.startsWith("[")) {
      const key = hookStateKey(t);
      skipping = key !== undefined && drop.has(key);
    }
    if (skipping) {
      // The blank line that separated the table from the one before it goes too.
      if (out.at(-1)?.trim() === "") out.pop();
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}
