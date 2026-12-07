// Where the version rules come from at run time: the public repo, then a cached copy, then the
// copy that ships with Conveno. Only `fetchCompat` ever touches the network, and only commands
// that can wait a moment (doctor) call it. Hooks, the MCP server and the daemon call
// `readCompatCache`, which reads one small file and nothing else.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { BUNDLED_COMPAT, type CompatFile, parseCompat } from "./compat.js";

export const COMPAT_URL =
  "https://raw.githubusercontent.com/0xPixelNinja/conveno/main/packages/core/src/compat.json";
export const COMPAT_CACHE_MS = 24 * 60 * 60 * 1000;
export const COMPAT_TIMEOUT_MS = 3000;

interface Cached {
  checkedAt: number;
  compat: CompatFile;
}

/** The cached copy, or undefined when there is none, it is unreadable, or it is not valid. */
function readCached(file: string): Cached | undefined {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { checkedAt?: unknown; compat?: unknown };
    const compat = parseCompat(raw.compat);
    if (compat && typeof raw.checkedAt === "number") return { checkedAt: raw.checkedAt, compat };
  } catch {
    // No cache yet, or one we cannot read.
  }
  return undefined;
}

const fresh = (c: Cached | undefined, now: number): c is Cached =>
  c !== undefined && now - c.checkedAt >= 0 && now - c.checkedAt < COMPAT_CACHE_MS;

/** The rules for code that must not wait: a fresh cached copy, else the bundled one. Never fetches. */
export function readCompatCache(file: string | undefined, now: number): CompatFile {
  const cached = file ? readCached(file) : undefined;
  return fresh(cached, now) ? cached.compat : BUNDLED_COMPAT;
}

export interface FetchCompatOptions {
  /** Where to keep the good copy (`dataPaths(...).compatCache`). Without it nothing is cached. */
  cacheFile: string | undefined;
  now: number;
  /** True when the person turned the update check off. Then there is no request. */
  disabled: boolean;
  /** Default: the global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * The rules, freshest first: a cached copy under 24 hours old, then the public repo (answer
 * kept in the cache), then the bundled copy. Takes at most `timeoutMs` and never throws; a
 * failed, slow or malformed answer falls back to the bundled copy.
 */
export async function fetchCompat(o: FetchCompatOptions): Promise<CompatFile> {
  const cached = o.cacheFile ? readCached(o.cacheFile) : undefined;
  if (fresh(cached, o.now)) return cached.compat;
  if (o.disabled) return BUNDLED_COMPAT;
  try {
    const res = await (o.fetch ?? fetch)(COMPAT_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(o.timeoutMs ?? COMPAT_TIMEOUT_MS),
    });
    if (!res.ok) return BUNDLED_COMPAT;
    const compat = parseCompat(await res.json());
    if (!compat) return BUNDLED_COMPAT;
    if (o.cacheFile) {
      try {
        mkdirSync(dirname(o.cacheFile), { recursive: true, mode: 0o700 });
        writeFileSync(o.cacheFile, `${JSON.stringify({ checkedAt: o.now, compat })}\n`, {
          mode: 0o600,
        });
      } catch {
        // A cache that cannot be written only means another request next time.
      }
    }
    return compat;
  } catch {
    return BUNDLED_COMPAT;
  }
}
