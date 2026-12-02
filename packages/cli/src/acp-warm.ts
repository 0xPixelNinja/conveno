// Getting the ACP adapters ready during setup. Codex and Claude Code have no ACP server of their
// own, and the first `npx -y <pkg>@<version>` of an adapter downloads it (about 100 s for Codex's).
// When the person allowed on-demand adapters (`acpAdapterNpx`), setup runs the same download once,
// so the first `conveno spawn` starts at once: `npm exec --yes --package <pkg>@<version>` fills
// the same npx cache entry (npm keys it by the package list), and the later `npx -y` finds it.
// Offline or any failure is fine: the adapter is then fetched on first use, as before.
import { execFile } from "node:child_process";
import {
  dataPaths,
  findOnPath,
  pinnedAdapter,
  planSpawn,
  readSettings,
  resolveAcpProgram,
  SPAWN_TABLE,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import type { Ctx } from "./ctx.js";

/** Longest a download may take. */
export const WARM_TIMEOUT_MS = 5 * 60_000;

export interface WarmRunner {
  /** Run a program to its end. Resolves with its exit code; null when it timed out or did not start. */
  run(file: string, args: string[], timeoutMs: number): Promise<number | null>;
}

export function realWarmRunner(ctx: Pick<Ctx, "env">): WarmRunner {
  return {
    run: (file, args, timeoutMs) => {
      const plan = planSpawn(file, args);
      return new Promise((resolve) => {
        execFile(
          plan.file,
          plan.args,
          {
            timeout: timeoutMs,
            windowsHide: true,
            env: { ...ctx.env, npm_config_update_notifier: "false" } as NodeJS.ProcessEnv,
            maxBuffer: 16 * 1024 * 1024,
            ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
          },
          (err) => {
            if (!err) return resolve(0);
            const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
            resolve(typeof code === "number" ? code : null);
          },
        );
      });
    },
  };
}

/**
 * The pinned `<pkg>@<version>` of every adapter these tools need that is not on PATH (nor
 * overridden), when the person allowed on-demand adapters. Empty otherwise.
 */
export function adaptersToWarm(ctx: Ctx, clis: readonly CliKind[]): string[] {
  const consent =
    readSettings(dataPaths(ctx.platform, ctx.dataDir).settings).acpAdapterNpx === true;
  if (!consent) return [];
  const out: string[] = [];
  for (const cli of clis) {
    const acp = SPAWN_TABLE[cli]?.acp;
    if (!acp?.adapterPackage) continue;
    const found = resolveAcpProgram(cli, acp, {
      env: ctx.env,
      which: (n) => findOnPath(n, ctx.env, ctx.platform),
      npxConsent: false,
    });
    const pinned = pinnedAdapter(acp.adapterPackage);
    if (!found.ok && pinned && !out.includes(pinned)) out.push(pinned);
  }
  return out;
}

export type WarmResult =
  /** Nothing to do: no consent, or no tool needs an adapter. */
  | { status: "none" }
  | { status: "ready"; packages: string[] }
  /** Some adapter could not be fetched now. Never an error for setup. */
  | { status: "failed"; packages: string[]; failed: string[]; reason: string };

/**
 * Download the adapters now. `onStart` is called once, before the first download, and only when
 * there is something to download. Never throws.
 */
export async function warmAcpAdapters(
  ctx: Ctx,
  clis: readonly CliKind[],
  opts: {
    runner?: WarmRunner;
    onStart?: () => void;
    onLine?: (line: string) => void;
    timeoutMs?: number;
  } = {},
): Promise<WarmResult> {
  const packages = adaptersToWarm(ctx, clis);
  if (packages.length === 0) return { status: "none" };
  opts.onStart?.();
  const runner = opts.runner ?? ctx.warmRunner ?? realWarmRunner(ctx);
  const failed: string[] = [];
  for (const pkg of packages) {
    const args = ["exec", "--yes", `--package=${pkg}`, "--", "node", "-e", "0"];
    opts.onLine?.(`$ npm ${args.join(" ")}`);
    let code: number | null = null;
    try {
      code = await runner.run("npm", args, opts.timeoutMs ?? WARM_TIMEOUT_MS);
    } catch {
      code = null;
    }
    if (code !== 0) {
      failed.push(pkg);
      opts.onLine?.(
        `Could not fetch ${pkg} now (${code === null ? "no answer" : `exit ${code}`}).`,
      );
    } else {
      opts.onLine?.(`${pkg} is ready.`);
    }
  }
  if (failed.length === 0) return { status: "ready", packages };
  return {
    status: "failed",
    packages,
    failed,
    reason: "It will download the first time a worker starts.",
  };
}
