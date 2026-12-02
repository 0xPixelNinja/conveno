import type { CliKind } from "@conveno/protocol";
import data from "./compat.json" with { type: "json" };

/** What Conveno knows about one CLI's versions. */
export interface CliCompat {
  /** The highest version the adapter was checked against (live, or by the nightly compat job). Informational only. */
  verified: string;
  /**
   * The oldest version known to have what Conveno needs. Older ones get a warning, never a block.
   * Left out when no concrete requirement is known.
   */
  minimum?: string;
}

/**
 * Versions per CLI, from `compat.json`. The nightly compat workflow raises `verified` when a newer
 * release passes its checks. `minimum` changes only by hand, when Conveno starts to need a feature older releases lack.
 */
export const COMPAT: Partial<Record<CliKind, CliCompat>> = data.clis;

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

export type CompatStatus =
  | { kind: "ok" }
  /**
   * The installed version is newer than the highest one checked. `minor` is true when it is past
   * the tested major or minor version; a patch release ahead is false.
   */
  | { kind: "newer"; verified: string; minor: boolean }
  /** The installed version is older than the minimum. */
  | { kind: "older"; minimum: string }
  /** Nothing to compare: the version is unknown or unparseable, or the CLI is not listed. */
  | { kind: "unknown" };

/** Where an installed version stands against `compat.json`. */
export function compatStatus(
  cli: CliKind,
  version: string | undefined,
  table: Partial<Record<CliKind, CliCompat>> = COMPAT,
): CompatStatus {
  const entry = table[cli];
  if (!entry || !version) return { kind: "unknown" };
  const vsMin = entry.minimum === undefined ? 0 : compareVersions(version, entry.minimum);
  const vsVerified = compareVersions(version, entry.verified);
  if (vsMin === undefined || vsVerified === undefined) return { kind: "unknown" };
  if (vsMin < 0 && entry.minimum !== undefined) return { kind: "older", minimum: entry.minimum };
  if (vsVerified > 0) {
    const [ma = 0, mi = 0] = versionParts(version) ?? [];
    const [vma = 0, vmi = 0] = versionParts(entry.verified) ?? [];
    return { kind: "newer", verified: entry.verified, minor: ma !== vma || mi !== vmi };
  }
  return { kind: "ok" };
}

/** What one CLI's contract check found on one OS in the nightly compat run. */
export interface CompatResult {
  cli: CliKind;
  os: string;
  /** The version the check installed and ran, from `<cli> --version`. */
  version?: string;
  ok: boolean;
  /** The first check that failed, such as `install`, `mcp-list` or `hooks`. */
  failedCheck?: string;
}

export type CompatAction =
  /** Every OS passed on a version above `verified`: raise it. */
  | { kind: "bump"; cli: CliKind; version: string }
  /** A check failed: open or update an issue titled `compat: <cli> <version> breaks <check>`. */
  | { kind: "issue"; cli: CliKind; version: string; check: string; results: CompatResult[] }
  /** Every OS passed, so an open issue for this CLI no longer applies. */
  | { kind: "resolve"; cli: CliKind };

/** The title of the issue for a failure; the same shape the workflow searches for. */
export const compatIssueTitle = (cli: string, version: string, check: string): string =>
  `compat: ${cli} ${version} breaks ${check}`;

/**
 * What to do with one run's results. A CLI whose results are all green is bumped when it is newer
 * than the verified version (to the lowest version seen, so a version one OS has not got yet never
 * counts), otherwise it only closes an old issue. One failing result on any OS makes an issue and
 * no bump.
 */
export function decideCompat(
  results: CompatResult[],
  table: Partial<Record<CliKind, CliCompat>> = COMPAT,
): CompatAction[] {
  const byCli = new Map<CliKind, CompatResult[]>();
  for (const r of results) byCli.set(r.cli, [...(byCli.get(r.cli) ?? []), r]);
  const actions: CompatAction[] = [];
  for (const [cli, rs] of byCli) {
    const failed = rs.filter((r) => !r.ok);
    if (failed.length > 0) {
      const first = failed[0] as CompatResult;
      actions.push({
        kind: "issue",
        cli,
        version: first.version ?? "latest",
        check: first.failedCheck ?? "a check",
        results: rs,
      });
      continue;
    }
    const versions = rs.map((r) => r.version).filter((v): v is string => Boolean(v));
    const lowest = versions.reduce<string | undefined>(
      (low, v) => (low === undefined || (compareVersions(v, low) ?? 0) < 0 ? v : low),
      undefined,
    );
    const verified = table[cli]?.verified;
    if (lowest && verified && (compareVersions(lowest, verified) ?? 0) > 0) {
      actions.push({ kind: "bump", cli, version: lowest });
    } else {
      actions.push({ kind: "resolve", cli });
    }
  }
  return actions;
}

/**
 * The exact version of each ACP adapter package that `npx` fetches on demand, from `compat.json`.
 * Conveno never installs or bundles these. The nightly compat job opens a pull request when a
 * release at least a week old is newer (scripts/compat/adapters.mjs).
 */
export const ACP_ADAPTER_PINS: Readonly<Record<string, string>> = data.acpAdapters;
