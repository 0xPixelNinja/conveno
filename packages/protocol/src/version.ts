/** Wire protocol identifier. Bumped only on breaking changes. */
export const PROTOCOL_VERSION = "conveno/1";

/** Numeric relay-frame version carried in the `v` field of relay frames. */
export const RELAY_FRAME_VERSION = 1;

/** What a device's daemon calls itself in a relay `hello` (`client.name`). */
export const RELAY_CLIENT_NAME = "conveno-cli";

/**
 * Compare two `MAJOR.MINOR.PATCH[-PRERELEASE]` versions the way semver orders them: a release
 * sorts above its prereleases, and numeric prerelease parts compare as numbers (`rc.16` > `rc.9`).
 * Build metadata (`+...`) is ignored. Returns undefined when either is not such a version.
 */
export function compareVersions(a: string, b: string): number | undefined {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return undefined;
  for (let i = 0; i < 3; i++) {
    const d = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (pa.pre.length === 0 || pb.pre.length === 0) {
    return pa.pre.length === pb.pre.length ? 0 : pa.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Math.sign(Number(x) - Number(y));
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function parseVersion(v: string): { core: number[]; pre: string[] } | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return undefined;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

/**
 * Whether a client version meets the relay's minimum. No minimum (unset or empty) lets every
 * client in; with one, a client that sends no version, or one that cannot be read, does not meet
 * it: clients from before version reporting send none.
 */
export function meetsMinVersion(version: string | undefined, min: string | undefined): boolean {
  if (!min?.trim()) return true;
  if (version === undefined) return false;
  const c = compareVersions(version, min.trim());
  return c !== undefined && c >= 0;
}
