// The "ACP helpers" part of `conveno doctor`: for each installed CLI, whether `conveno spawn`
// can drive it, and for Claude Code and Codex, how the adapter will run. Conveno installs nothing:
// with the user's consent (conveno init) it runs a pinned adapter with npx, on first use.
import {
  acpOverrideVar,
  adapterInstallCommand,
  dataPaths,
  findOnPath,
  readSettings,
  resolveAcpProgram,
  SPAWN_TABLE,
} from "@conveno/core";
import type { Ctx } from "./ctx.js";
import { columns } from "./fmt.js";

interface AcpReadiness {
  cli: string;
  /** What `conveno spawn` will run, when something can: `codex-acp`, `npx -y <pkg>@<ver>`. */
  command?: string;
  /** Where that comes from: `path:<bin>`, `npx:<pkg>@<version>` or `override:<command>`. */
  adapter?: string;
  /** The command is fetched by npx the first time a helper starts. */
  onDemand?: true;
  /** What to install when nothing can run, for a CLI whose ACP server is a separate package. */
  install?: string;
  /** The user allowed npx, but npx is not on PATH. */
  noNpx?: true;
}

/** ACP readiness of the given CLIs, in order. CLIs with no ACP entry are left out. */
export function acpReadiness(
  ctx: Pick<Ctx, "env" | "platform" | "dataDir">,
  clis: readonly string[],
) {
  const npxConsent =
    readSettings(dataPaths(ctx.platform, ctx.dataDir).settings).acpAdapterNpx === true;
  const out: AcpReadiness[] = [];
  for (const cli of clis) {
    const acp = SPAWN_TABLE[cli]?.acp;
    if (!acp) continue;
    const res = resolveAcpProgram(cli, acp, {
      env: ctx.env,
      which: (name) => findOnPath(name, ctx.env, ctx.platform),
      npxConsent,
    });
    if (res.ok) {
      const { source, args } = res.run;
      const command = source.startsWith("path:")
        ? [source.slice(5), ...acp.args].join(" ")
        : source.startsWith("npx:")
          ? ["npx", ...args, ...acp.args].join(" ")
          : source.slice("override:".length);
      out.push({
        cli,
        command,
        adapter: source,
        ...(source.startsWith("npx:") ? { onDemand: true as const } : {}),
      });
      continue;
    }
    out.push({
      cli,
      ...(acp.adapterPackage ? { install: adapterInstallCommand(acp.adapterPackage) } : {}),
      ...(res.reason === "no-npx" ? { noNpx: true as const } : {}),
    });
  }
  return out;
}

/** The lines doctor prints. Informational: a missing ACP server is not a warning. */
export function acpDoctorLines(
  ctx: Ctx,
  clis: readonly string[],
  /** CLIs whose version is too old or known broken: not "ready" until updated. */
  unsupported: ReadonlySet<string> = new Set(),
): string[] {
  const rows = acpReadiness(ctx, clis);
  if (rows.length === 0) return [];
  const t = ctx.theme;
  const q = (w: string) => t.paint("quiet", w);
  const table = rows.map((r) => [
    `  ${r.command ? (unsupported.has(r.cli) ? t.status("warn") : t.status("ok")) : t.glyph("offline")} ${r.cli}`,
    r.command && unsupported.has(r.cli)
      ? q("not used as a helper until you update it")
      : r.command
        ? r.onDemand
          ? `ready: ${r.command} (on demand; the first start downloads the package, which can take minutes)`
          : r.adapter?.startsWith("override:")
            ? `ready: ${r.command} (${acpOverrideVar(r.cli)})`
            : `ready: ${r.command}`
        : r.noNpx
          ? `npx was not found on PATH. Install Node.js, or install the ACP adapter: ${r.install}`
          : r.install
            ? `to enable, type conveno, press /, and turn on Helper downloads under Helper settings. Or install the adapter yourself: ${r.install}`
            : q("its ACP server was not found on PATH"),
  ]);
  return [
    "",
    `Helpers ${q("(conveno spawn <cli>)")}`,
    ...columns(table),
    ...(rows.some((r) => r.install || r.onDemand)
      ? [
          q(
            "Adapters are third-party npm packages, fetched by npx on first use. They use the CLI's own sign-in.",
          ),
        ]
      : []),
  ];
}
