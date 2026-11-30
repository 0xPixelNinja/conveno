// Which program starts a CLI's ACP server. Codex and Claude Code have none of their own: the
// official adapters are third-party npm packages. Conveno never bundles or installs them. With the
// user's consent (`conveno init`) it runs a pinned version through `npx -y` instead.
import { ACP_ADAPTER_PINS } from "../compat.js";
import type { AcpCliSpec } from "./table.js";

/** The environment variable that replaces the ACP command of one CLI: `CONVENO_ACP_CODEX_CMD`. */
export const acpOverrideVar = (cli: string): string =>
  `CONVENO_ACP_${cli.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_CMD`;

export interface AcpProgram {
  /** Absolute path of the program to run. */
  program: string;
  /** Arguments that go before the ACP server's own (`-y`, `<pkg>@<version>` for npx). */
  args: string[];
  /**
   * What runs, for the spawn record and doctor: `path:<bin>`, `npx:<pkg>@<version>` or
   * `override:<command>`.
   */
  source: string;
}

export interface AcpResolveDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** Absolute path of a program on PATH, or undefined. On Windows this finds `npx.cmd`. */
  which(name: string): string | undefined;
  /** The user allowed ACP workers to fetch adapters with npx. */
  npxConsent: boolean;
}

export type AcpResolution =
  | { ok: true; run: AcpProgram }
  | {
      ok: false;
      /** Why nothing could start: no adapter at all, or consent given but no npx. */
      reason: "missing" | "no-npx";
    };

/** `<pkg>@<version>` for an adapter package, or undefined when it is not pinned. */
export const pinnedAdapter = (pkg: string): string | undefined => {
  const v = ACP_ADAPTER_PINS[pkg];
  return v === undefined ? undefined : `${pkg}@${v}`;
};

/**
 * Resolution order: the override variable, then the adapter on PATH, then `npx -y <pkg>@<pinned>`
 * when the user consented, otherwise nothing.
 */
export function resolveAcpProgram(
  cli: string,
  acp: AcpCliSpec,
  deps: AcpResolveDeps,
): AcpResolution {
  const override = deps.env[acpOverrideVar(cli)]?.trim();
  if (override) {
    const [first, ...rest] = override.split(/\s+/);
    const program = first === undefined ? undefined : deps.which(first);
    if (program) return { ok: true, run: { program, args: rest, source: `override:${override}` } };
  }
  for (const bin of acp.binaries) {
    const program = deps.which(bin);
    if (program) return { ok: true, run: { program, args: [], source: `path:${bin}` } };
  }
  const pinned = acp.adapterPackage ? pinnedAdapter(acp.adapterPackage) : undefined;
  if (deps.npxConsent && pinned) {
    const npx = deps.which("npx");
    if (!npx) return { ok: false, reason: "no-npx" };
    return { ok: true, run: { program: npx, args: ["-y", pinned], source: `npx:${pinned}` } };
  }
  return { ok: false, reason: "missing" };
}

/** The command a user can run by hand to install an adapter. */
export const adapterInstallCommand = (pkg: string): string =>
  `npm i -g ${pinnedAdapter(pkg) ?? pkg}`;

/** The same adapter, run on demand. */
export const adapterNpxCommand = (pkg: string): string => `npx -y ${pinnedAdapter(pkg) ?? pkg}`;
