// The last step of `conveno init`: offer to let ACP helpers fetch the Codex and Claude adapters on
// demand with `npx -y <pkg>@<pinned version>`. Codex and Claude Code have no ACP server of their
// own; the adapters are third-party npm packages. Conveno never bundles or installs them, and the
// answer is asked once and kept in settings.json.
import {
  type Adapter,
  adapterInstallCommand,
  adapterNpxCommand,
  dataPaths,
  findOnPath,
  pinnedAdapter,
  readSettings,
  resolveAcpProgram,
  SPAWN_TABLE,
  writeSettings,
} from "@conveno/core";
import type { Ctx } from "./ctx.js";
import { cmd } from "./fmt.js";

export interface AcpOfferOptions {
  /** The adapters of the CLIs init found installed. */
  installed: Adapter[];
  /** `--acp-adapters` (true) or `--no-acp-adapters` (false). Answers without asking. */
  flag: boolean | undefined;
  /** `--yes`: ask nothing. */
  yes: boolean;
}

interface Missing {
  pkg: string;
  /** The CLI that needs it, as people know it. */
  cli: string;
}

/** The adapter packages an installed CLI needs and that are not on PATH (nor overridden). */
function missingAdapters(ctx: Ctx, installed: Adapter[]): Missing[] {
  const out: Missing[] = [];
  for (const { cli, displayName } of installed) {
    const acp = SPAWN_TABLE[cli]?.acp;
    if (!acp?.adapterPackage) continue;
    const found = resolveAcpProgram(cli, acp, {
      env: ctx.env,
      which: (n) => findOnPath(n, ctx.env, ctx.platform),
      npxConsent: false,
    });
    if (!found.ok) out.push({ pkg: acp.adapterPackage, cli: displayName });
  }
  return out;
}

function printManual(ctx: Ctx, missing: Missing[]): void {
  const q = (w: string) => ctx.theme.paint("quiet", w);
  for (const { pkg } of missing) {
    ctx.out(`  ${adapterInstallCommand(pkg)}\n`);
    ctx.out(`  ${q(`or run it on demand: ${adapterNpxCommand(pkg)}`)}\n`);
  }
}

/**
 * Ask once whether ACP helpers may fetch the adapters with npx. `--acp-adapters` and
 * `--no-acp-adapters` answer without asking and replace an earlier answer. Without a terminal, or
 * with `--yes`, nothing is asked and the default (allowed, like the setup wizard) is saved.
 */
export async function offerAcpAdapters(ctx: Ctx, opts: AcpOfferOptions): Promise<void> {
  const t = ctx.theme;
  const path = dataPaths(ctx.platform, ctx.dataDir).settings;
  const missing = missingAdapters(ctx, opts.installed);

  if (opts.flag !== undefined) {
    writeSettings(path, { acpAdapterNpx: opts.flag });
    if (opts.flag) {
      ctx.out(`${t.status("ok")} Helpers may fetch their adapters with npx (pinned versions).\n`);
    } else {
      ctx.out(`${t.status("info")} Helpers will not fetch their adapters with npx.\n`);
      if (missing.length > 0) {
        ctx.out("  To use helpers, install the adapters yourself:\n");
        printManual(ctx, missing);
      }
    }
    return;
  }

  if (missing.length === 0) return;
  if (readSettings(path).acpAdapterNpx !== undefined) return;

  const who = missing.map((m) => m.cli).join(" and ");
  ctx.out(
    `\n${t.bold("Helpers")} let conveno spawn <cli> start another AI tool to work for you.\n` +
      `  ${who} ${missing.length > 1 ? "need" : "needs"} a separate adapter for that. Adapters are third-party npm packages\n` +
      "  (Apache-2.0). Conveno does not bundle them; npx would download these on first use:\n" +
      `${missing.map((m) => `    ${pinnedAdapter(m.pkg) ?? m.pkg}\n`).join("")}`,
  );
  // The default is the wizard's: allowed. Nobody to ask (`--yes`, no terminal) takes it.
  if (!ctx.interactive || opts.yes) {
    writeSettings(path, { acpAdapterNpx: true });
    ctx.out(
      `${t.status("ok")} Allowed. The first helper for each takes a moment to start. Turn it off with ${cmd(t, "conveno setup --no-acp-adapters")}.\n`,
    );
    return;
  }
  if (await ctx.confirm("Let helpers fetch these adapters with npx?", true)) {
    writeSettings(path, { acpAdapterNpx: true });
    ctx.out(`${t.status("ok")} Allowed. The first helper for each takes a moment to start.\n`);
  } else {
    writeSettings(path, { acpAdapterNpx: false });
    ctx.out(`${t.status("info")} Not allowed. To use helpers, install the adapters yourself:\n`);
    printManual(ctx, missing);
  }
}
