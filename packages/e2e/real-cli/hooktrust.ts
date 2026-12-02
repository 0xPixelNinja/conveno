// Trust Conveno's Codex hooks without a keystroke. Codex runs a non-managed hook only after the
// user reviews it (`/hooks`), and records the trust as `hooks.state."<key>".trusted_hash` in
// `~/.codex/config.toml`. A launch with no keys cannot review, so this does what `/hooks` does for
// the Conveno hooks only, through Codex's own app-server (`hooks/list`, then `config/batchWrite`),
// instead of the `--dangerously-bypass-hook-trust` flag, which trusts every hook. Plain erasable
// TypeScript: wake.mjs loads it through Node's type stripping.

import { spawn } from "node:child_process";

interface HookMeta {
  key: string;
  command?: string;
  currentHash: string;
  trustStatus: string;
  isManaged?: boolean;
}

/** Trusted keys to give back to `untrustHooks`. */
export async function trustConvenoHooks(
  file: string,
  args: string[],
  cwd: string,
  windowsVerbatimArguments?: boolean,
): Promise<string[]> {
  const child = spawn(file, args, {
    cwd,
    windowsHide: true,
    windowsVerbatimArguments,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map<
    number,
    (m: { result?: unknown; error?: { message?: string } }) => void
  >();
  child.stderr.on("data", (d) => {
    stderr += String(d);
  });
  child.stdout.on("data", (d) => {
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
      const id = nextId++;
      const timer = setTimeout(
        () => reject(new Error(`${method} timed out. stderr: ${stderr.slice(-300)}`)),
        30_000,
      );
      pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(`${method}: ${m.error.message ?? "error"}`));
        else resolve(m.result);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await request("initialize", { clientInfo: { name: "conveno-wake-check", version: "0.0.0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
    const list = (await request("hooks/list", { cwds: [cwd] })) as {
      data?: { hooks?: HookMeta[] }[];
    };
    const ours = (list.data?.[0]?.hooks ?? []).filter(
      (h) =>
        !h.isManaged &&
        /\bhook codex\b/.test(h.command ?? "") &&
        (h.trustStatus === "untrusted" || h.trustStatus === "modified"),
    );
    if (ours.length === 0) return [];
    const value = Object.fromEntries(ours.map((h) => [h.key, { trusted_hash: h.currentHash }]));
    await request("config/batchWrite", {
      edits: [{ keyPath: "hooks.state", value, mergeStrategy: "upsert" }],
      reloadUserConfig: true,
    });
    return ours.map((h) => h.key);
  } finally {
    child.stdin.end();
    setTimeout(() => child.kill(), 2_000).unref();
  }
}

/** Remove the `[hooks.state."<key>"]` tables `trustConvenoHooks` wrote from a config.toml text. */
export function untrustHooks(toml: string, keys: string[]): string {
  const heads = new Set(keys.flatMap((k) => [`[hooks.state."${k}"]`, `[hooks.state.'${k}']`]));
  const out: string[] = [];
  let skipping = false;
  for (const line of toml.split("\n")) {
    const t = line.trim();
    if (t.startsWith("[")) skipping = heads.has(t);
    if (skipping) {
      // The blank line that separated the table from the one before it goes too.
      if (out.at(-1)?.trim() === "") out.pop();
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}
