import type { CliKind } from "@conveno/protocol";
import { CLI_DESCRIPTORS } from "./clis/index.js";
import data from "./compat.json" with { type: "json" };

/** A range of releases known to break something Conveno needs. */
export interface BrokenRange {
  /** The first bad version. */
  from: string;
  /** The last bad version, inclusive. Left out, only `from` is bad. */
  through?: string;
  /** One plain line for the person, shown after "has a known problem with Conveno:". */
  why: string;
  /** The systems it applies to. Left out, all of them. */
  platforms?: string[];
}

/** What Conveno knows about one tool's versions. */
export interface CliCompat {
  /** The oldest version that has what Conveno needs. Older ones are "too old". */
  minimum?: string;
  /** Like `minimum`, for Windows only, when Windows needs a newer release. */
  minimumWindows?: string;
  /** Releases with a known problem. Versions between and after these ranges are fine. */
  broken?: BrokenRange[];
}

export interface CompatFile {
  schema: 2;
  tools: Partial<Record<CliKind, CliCompat>>;
  /** The exact version of each ACP adapter package. Only the bundled copy is used. */
  acpAdapters: Record<string, string>;
}

const PLATFORMS = ["win32", "darwin", "linux"];
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is string =>
  typeof v === "string" && versionParts(v) !== undefined;

function parseBroken(v: unknown): BrokenRange | undefined {
  if (!isObj(v) || !isVersion(v.from) || typeof v.why !== "string" || !v.why.trim())
    return undefined;
  if (v.through !== undefined && !isVersion(v.through)) return undefined;
  let platforms: string[] | undefined;
  if (v.platforms !== undefined) {
    if (!Array.isArray(v.platforms) || !v.platforms.every((p) => PLATFORMS.includes(p))) {
      return undefined;
    }
    platforms = v.platforms as string[];
  }
  return {
    from: v.from,
    ...(typeof v.through === "string" ? { through: v.through } : {}),
    why: v.why.trim(),
    ...(platforms ? { platforms } : {}),
  };
}

/**
 * Check a parsed `compat.json` (schema 2). Returns undefined for anything malformed, so the
 * caller falls back to a copy it trusts. Tools Conveno does not know are ignored.
 */
export function parseCompat(raw: unknown): CompatFile | undefined {
  if (!isObj(raw) || raw.schema !== 2 || !isObj(raw.tools) || !isObj(raw.acpAdapters)) {
    return undefined;
  }
  const tools: Partial<Record<CliKind, CliCompat>> = {};
  for (const [name, t] of Object.entries(raw.tools)) {
    if (!isObj(t)) return undefined;
    const entry: CliCompat = {};
    for (const k of ["minimum", "minimumWindows"] as const) {
      const v = t[k];
      if (v === undefined) continue;
      if (!isVersion(v)) return undefined;
      entry[k] = v;
    }
    if (t.broken !== undefined) {
      if (!Array.isArray(t.broken)) return undefined;
      const broken: BrokenRange[] = [];
      for (const b of t.broken) {
        const r = parseBroken(b);
        if (!r) return undefined;
        broken.push(r);
      }
      entry.broken = broken;
    }
    tools[name as CliKind] = entry;
  }
  const acpAdapters: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.acpAdapters)) {
    if (typeof v !== "string") return undefined;
    acpAdapters[k] = v;
  }
  return { schema: 2, tools, acpAdapters };
}

/** The copy that ships with this Conveno. Always valid. */
export const BUNDLED_COMPAT: CompatFile = parseCompat(data) as CompatFile;

/** Versions per tool as shipped. The runtime copy, which may be newer, is in compat-source.ts. */
export const COMPAT: Partial<Record<CliKind, CliCompat>> = BUNDLED_COMPAT.tools;

/** The numeric part of a version: `2.1.332`, `0.172.0-alpha.3` or `2026.11.22-e9042b2`. */
export function versionParts(version: string): number[] | undefined {
  const m = /^v?(\d+(?:\.\d+)*)/.exec(version.trim());
  return m?.[1]?.split(".").map(Number);
}

/**
 * Negative when `a` is older than `b`, 0 when equal, positive when newer; undefined when either
 * has no numeric version. Only the dotted numbers count: a suffix such as `-e9042b2` (a
 * commit hash) or `-alpha.3` is ignored, and a missing part is 0 (`1.2` equals `1.2.0`).
 */
export function compareVersions(a: string, b: string): number | undefined {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa || !pb) return undefined;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** A version as shown to a person: a Grok Build 2 version carries "(beta)", others are as they are. */
export function versionLabel(cli: CliKind, version: string): string {
  const from = CLI_DESCRIPTORS.find((d) => d.id === cli)?.betaFrom;
  return from !== undefined && (compareVersions(version, from) ?? -1) >= 0
    ? `${version} (beta)`
    : version;
}

export type CompatStatus =
  | { kind: "ok" }
  /** The installed version is older than the minimum. */
  | { kind: "older"; minimum: string }
  /** The installed version is in a known-broken range. */
  | { kind: "broken"; why: string }
  /** Nothing to compare: the version is unknown or unparseable, or the tool is not listed. */
  | { kind: "unknown" };

/**
 * Where an installed version stands: too old, known broken, or fine. A version between the
 * limits, or newer than anything known, is fine. On Windows `minimumWindows` replaces `minimum`
 * when it is set.
 */
export function compatStatus(
  cli: CliKind,
  version: string | undefined,
  table: Partial<Record<CliKind, CliCompat>> = COMPAT,
  platform: string = process.platform,
): CompatStatus {
  const entry = table[cli];
  if (!entry || !version || !versionParts(version)) return { kind: "unknown" };
  const minimum = (platform === "win32" ? entry.minimumWindows : undefined) ?? entry.minimum;
  if (minimum !== undefined && (compareVersions(version, minimum) ?? 0) < 0) {
    return { kind: "older", minimum };
  }
  for (const b of entry.broken ?? []) {
    if (b.platforms && !b.platforms.includes(platform)) continue;
    const afterFrom = (compareVersions(version, b.from) ?? -1) >= 0;
    const beforeEnd = (compareVersions(version, b.through ?? b.from) ?? 1) <= 0;
    if (afterFrom && beforeEnd) return { kind: "broken", why: b.why };
  }
  return { kind: "ok" };
}

/**
 * The exact version of each ACP adapter package that `npx` fetches on demand, from `compat.json`.
 * Conveno never installs or bundles these. They change by hand.
 */
export const ACP_ADAPTER_PINS: Readonly<Record<string, string>> = BUNDLED_COMPAT.acpAdapters;
