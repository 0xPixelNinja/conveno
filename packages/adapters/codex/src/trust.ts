// Trust Conveno's Codex hooks without a keystroke. Codex runs a non-managed hook only after the
// user reviews it (`/hooks`), and records the trust as `hooks.state."<key>".trusted_hash` in
// `~/.codex/config.toml`. This does what `/hooks` does for the Conveno hooks only, through Codex's
// own app-server (`hooks/list`, then `config/batchWrite`); the hash is Codex's, never ours.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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
  /** For the whole conversation with Codex. Default 30 s. */
  timeoutMs?: number;
  /** Which hooks are Conveno's (`ownHookFilter`). */
  isOurs: (h: HookMeta) => boolean;
  spawnFn?: SpawnFn;
}

const EVENT_NAME: Record<string, string> = {
  session_start: "SessionStart",
  user_prompt_submit: "UserPromptSubmit",
  stop: "Stop",
  session_end: "SessionEnd",
  interrupt: "Interrupt",
  permission_request: "PermissionRequest",
};

/** A hook key is `<file>:<event>:<group>:<handler>`; null for any other shape. */
export function parseHookKey(key: string): { file: string; event: string } | null {
  const m = /^(.*):([a-z_]+):\d+:\d+$/.exec(key);
  const event = m?.[2] ? EVENT_NAME[m[2]] : undefined;
  return m?.[1] && event ? { file: m[1], event } : null;
}

/** A path for comparing: one separator, and no case on Windows. */
export const normalizePath = (p: string, platform: NodeJS.Platform): string => {
  const slashed = p.replace(/\\/g, "/");
  return platform === "win32" ? slashed.toLowerCase() : slashed;
};

/**
 * The real path of `p`, links resolved (Codex keys hooks by it): of the folder when the file is
 * not there yet, and `p` itself when nothing can be resolved.
 */
export function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    try {
      return join(realpathSync.native(dirname(p)), basename(p));
    } catch {
      return p;
    }
  }
}

/** `file` as written and as it really is, when they differ (HOME or CODEX_HOME through a link). */
export const fileForms = (file: string): string[] => {
  const real = realPath(file);
  return real === file ? [file] : [file, real];
};

export interface OwnHookRule {
  /** The user-level hooks.json that Conveno writes. */
  file: string;
  platform: NodeJS.Platform;
  /** The exact command Conveno writes for this event (`SessionStart`, `Stop`, ...). */
  commandFor(event: string): string;
}

/**
 * The hooks Conveno wrote: from the user-level hooks.json only, never managed, running exactly the
 * command Conveno writes for that event. A hook from a project's `.codex/hooks.json`, or one that
 * only ends the same way, is somebody else's and is never trusted here.
 */
export function ownHookFilter(rule: OwnHookRule): (h: HookMeta) => boolean {
  const files = new Set(fileForms(rule.file).map((f) => normalizePath(f, rule.platform)));
  return (h) => {
    if (h.isManaged) return false;
    const k = parseHookKey(h.key);
    if (!k || !files.has(normalizePath(k.file, rule.platform))) return false;
    return (h.command ?? "").trim() === rule.commandFor(k.event);
  };
}

type Reply = { result?: unknown; error?: { message?: string } };
type Request = (method: string, params: object) => Promise<unknown>;

/** Ends the program and what it started. `child.kill()` alone leaves the real Codex behind a Windows .cmd shim. */
function killTree(child: ReturnType<SpawnFn>, spawnFn: SpawnFn): void {
  try {
    if (process.platform === "win32" && child.pid !== undefined) {
      const t = spawnFn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
        stdio: "ignore",
        windowsHide: true,
      });
      t.on("error", () => child.kill());
      t.unref?.();
      return;
    }
    child.kill();
  } catch {
    // Already gone.
  }
}

async function withAppServer<T>(
  o: AppServerOpts,
  run: (request: Request) => Promise<T>,
): Promise<T> {
  const spawnFn = o.spawnFn ?? spawn;
  const child = spawnFn(o.file, o.args, {
    cwd: o.cwd,
    ...(o.env ? { env: { ...o.env } } : {}),
    windowsHide: true,
    windowsVerbatimArguments: o.windowsVerbatimArguments,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  let stderr = "";
  let nextId = 1;
  let ended: Error | undefined;
  let exited = false;
  const pending = new Map<number, (m: Reply) => void>();
  /** The program is gone or unusable: every request waiting, and every later one, fails now. */
  const end = (e: Error): void => {
    ended ??= e;
    for (const done of [...pending.values()]) done({ error: { message: e.message } });
    pending.clear();
  };
  const tail = (): string => (stderr.trim() ? ` stderr: ${stderr.trim().slice(-300)}` : "");
  child.on("error", (e: Error) => end(e));
  const gone = (code: unknown): void => {
    exited = true;
    end(new Error(`codex app-server exited (${String(code)}).${tail()}`));
  };
  child.on("exit", gone);
  child.on("close", gone);
  child.stdin?.on("error", (e: Error) => end(e));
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
  const send = (msg: object): void => {
    try {
      child.stdin?.write(`${JSON.stringify(msg)}\n`);
    } catch (e) {
      end(e instanceof Error ? e : new Error(String(e)));
    }
  };
  const request: Request = (method, params) =>
    new Promise((resolve, reject) => {
      if (ended) return reject(ended);
      const id = nextId++;
      pending.set(id, (m) => {
        if (m.error) reject(new Error(`${method}: ${m.error.message ?? "error"}`));
        else resolve(m.result);
      });
      send({ jsonrpc: "2.0", id, method, params });
    });
  // One limit for the whole conversation, so a stuck Codex costs this long once.
  const timer = setTimeout(
    () => end(new Error(`codex app-server did not answer in time.${tail()}`)),
    o.timeoutMs ?? 30_000,
  );
  try {
    await request("initialize", { clientInfo: { name: "conveno", version: "0.0.0" } });
    send({ jsonrpc: "2.0", method: "initialized" });
    return await run(request);
  } finally {
    clearTimeout(timer);
    child.stdin?.end();
    if (!exited) {
      const kill = setTimeout(() => killTree(child, spawnFn), 2_000);
      kill.unref();
      child.once("exit", () => clearTimeout(kill));
    }
  }
}

const listHooks = async (
  request: Request,
  cwd: string,
  isOurs: (h: HookMeta) => boolean,
): Promise<HookMeta[]> => {
  const list = (await request("hooks/list", { cwds: [cwd] })) as {
    data?: { hooks?: HookMeta[] }[];
  };
  return (list.data?.[0]?.hooks ?? []).filter(isOurs);
};

/** Conveno's hooks as Codex sees them now, whatever their trust status. */
export const convenoHooks = (o: AppServerOpts): Promise<HookMeta[]> =>
  withAppServer(o, (request) => listHooks(request, o.cwd, o.isOurs));

export interface TrustResult {
  /** Conveno's hooks Codex lists. */
  listed: number;
  /** Keys trusted by this call, to give back to `untrustHooks`. */
  trusted: string[];
  /** Conveno's hooks that are still not trusted afterwards. */
  left: number;
}

/** Trusts Conveno's hooks that need it, and nothing else. */
export async function trustConvenoHooks(
  file: string,
  args: string[],
  cwd: string,
  windowsVerbatimArguments: boolean | undefined,
  extra: Pick<AppServerOpts, "timeoutMs" | "spawnFn" | "env" | "isOurs">,
): Promise<TrustResult> {
  const o: AppServerOpts = {
    file,
    args,
    cwd,
    ...(windowsVerbatimArguments === undefined ? {} : { windowsVerbatimArguments }),
    ...extra,
  };
  return withAppServer(o, async (request) => {
    const all = await listHooks(request, cwd, o.isOurs);
    const ours = all.filter((h) => h.trustStatus === "untrusted" || h.trustStatus === "modified");
    if (ours.length === 0) {
      return {
        listed: all.length,
        trusted: [],
        left: all.filter((h) => h.trustStatus !== "trusted").length,
      };
    }
    const value = Object.fromEntries(ours.map((h) => [h.key, { trusted_hash: h.currentHash }]));
    await request("config/batchWrite", {
      edits: [{ keyPath: "hooks.state", value, mergeStrategy: "upsert" }],
      reloadUserConfig: true,
    });
    const after = await listHooks(request, cwd, o.isOurs);
    return {
      listed: all.length,
      trusted: ours.map((h) => h.key),
      left: after.filter((h) => h.trustStatus !== "trusted").length,
    };
  });
}

/** A TOML quoted key: basic ("...") or literal ('...'). */
const QUOTED = String.raw`(?:"((?:[^"\\]|\\.)*)"|'([^']*)')`;
const unquote = (m: RegExpExecArray): string => m[2] ?? (m[1] ?? "").replace(/\\(.)/g, "$1");

/** The key of a `[hooks.state."<key>"]` (or single-quoted) table head, or undefined for any other line. */
export function hookStateKey(line: string): string | undefined {
  const m = new RegExp(String.raw`^\[\s*hooks\s*\.\s*state\s*\.\s*${QUOTED}\s*\]\s*(?:#.*)?$`).exec(
    line.trim(),
  );
  return m ? unquote(m) : undefined;
}

/**
 * Where `hooks.state` entries are in a config.toml: a `[hooks.state."k"]` table, or a dotted key
 * (`state."k".trusted_hash = ...` under `[hooks]`, `"k".trusted_hash = ...` under
 * `[hooks.state]`, `hooks.state."k"...` before any table).
 */
export function hookStateEntries(toml: string): { line: number; key: string; table: boolean }[] {
  const out: { line: number; key: string; table: boolean }[] = [];
  // What a dotted key must start with in the current table; null: none can be ours.
  let prefix: string | null = String.raw`hooks\s*\.\s*state\s*\.\s*`;
  toml.split("\n").forEach((raw, line) => {
    const t = raw.trim();
    if (t.startsWith("[")) {
      const key = hookStateKey(t);
      if (key !== undefined) out.push({ line, key, table: true });
      if (/^\[\s*hooks\s*\]\s*(?:#.*)?$/.test(t)) prefix = String.raw`state\s*\.\s*`;
      else if (/^\[\s*hooks\s*\.\s*state\s*\]\s*(?:#.*)?$/.test(t)) prefix = "";
      else prefix = null;
      return;
    }
    if (prefix === null) return;
    const m = new RegExp(`^${prefix}${QUOTED}\\s*(?:\\.\\s*[A-Za-z_-]+\\s*)?=`).exec(t);
    if (m) out.push({ line, key: unquote(m), table: false });
  });
  return out;
}

/** Remove the `hooks.state` entries for these keys from a config.toml text. */
export function untrustHooks(toml: string, keys: string[]): string {
  const drop = new Set(keys);
  const dead = hookStateEntries(toml).filter((e) => drop.has(e.key));
  const tables = new Set(dead.filter((e) => e.table).map((e) => e.line));
  const single = new Set(dead.filter((e) => !e.table).map((e) => e.line));
  const out: string[] = [];
  let skipping = false;
  toml.split("\n").forEach((line, i) => {
    if (line.trim().startsWith("[")) skipping = tables.has(i);
    if (skipping) {
      // The blank line that separated the table from the one before it goes too.
      if (out.at(-1)?.trim() === "") out.pop();
      return;
    }
    if (single.has(i)) return;
    out.push(line);
  });
  return out.join("\n");
}

/**
 * Drop a `[hooks.state]` header with nothing under it, the husk that is left once the last trust
 * entry goes. A file that had the table before setup keeps it.
 */
export function dropEmptyHooksState(toml: string, baseline?: string | null): string {
  if (baseline !== undefined && baseline !== null && /^\s*\[hooks\.state\]/m.test(baseline))
    return toml;
  const lines = toml.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (/^\s*\[hooks\.state\]\s*(#.*)?$/.test(line)) {
      let j = i + 1;
      while (j < lines.length && (lines[j] as string).trim() === "") j++;
      const next = lines[j];
      if (next === undefined || next.trim().startsWith("[")) {
        // At the end of the file its separating blank line goes too; before a table it stays.
        if (next === undefined) {
          if (out.at(-1)?.trim() === "") out.pop();
          out.push("");
        }
        i = j - 1;
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

/** The text of a key as a TOML string, in the quote style the old one had. */
const requote = (old: string, key: string): string =>
  old.startsWith("'") ? `'${key}'` : `"${key.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * Give `hooks.state` entries another key. Codex keys trust by position, so when a hook group is
 * removed, the entries of the groups after it follow them down; the hook itself is unchanged, so
 * its hash still matches. `rename` returns the new key, or undefined to leave the entry alone.
 */
export function renameHooks(toml: string, rename: (key: string) => string | undefined): string {
  const lines = toml.split("\n");
  for (const e of hookStateEntries(toml)) {
    const to = rename(e.key);
    if (to === undefined || to === e.key) continue;
    lines[e.line] = (lines[e.line] ?? "").replace(new RegExp(QUOTED), (tok) => requote(tok, to));
  }
  return lines.join("\n");
}
