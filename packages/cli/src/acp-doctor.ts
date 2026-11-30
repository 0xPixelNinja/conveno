// The "ACP workers" part of `conveno doctor`: for each installed CLI, whether `conveno spawn --acp`
// can drive it, and for Claude Code and Codex, which adapter to install. Conveno installs nothing.
import { findOnPath, SPAWN_TABLE } from "@conveno/core";
import type { Ctx } from "./ctx.js";
import { columns } from "./fmt.js";

export interface AcpReadiness {
  cli: string;
  /** The ACP command found on PATH, or undefined. */
  command?: string;
  /** What to install when it is missing, for a CLI whose ACP server is a separate package. */
  install?: string;
}

/** ACP readiness of the given CLIs, in order. CLIs with no ACP entry are left out. */
export function acpReadiness(ctx: Pick<Ctx, "env" | "platform">, clis: readonly string[]) {
  const out: AcpReadiness[] = [];
  for (const cli of clis) {
    const acp = SPAWN_TABLE[cli]?.acp;
    if (!acp) continue;
    const bin = acp.binaries.find((b) => findOnPath(b, ctx.env, ctx.platform) !== undefined);
    out.push({
      cli,
      ...(bin !== undefined ? { command: [bin, ...acp.args].join(" ") } : {}),
      ...(bin === undefined && acp.adapterPackage
        ? { install: `npm i -g ${acp.adapterPackage}` }
        : {}),
    });
  }
  return out;
}

/** The lines doctor prints. Informational: a missing ACP server is not a warning. */
export function acpDoctorLines(ctx: Ctx, clis: readonly string[]): string[] {
  const rows = acpReadiness(ctx, clis);
  if (rows.length === 0) return [];
  const t = ctx.theme;
  const q = (w: string) => t.paint("quiet", w);
  const table = rows.map((r) => [
    `  ${r.command ? t.status("ok") : t.glyph("offline")} ${r.cli}`,
    r.command
      ? `ready: ${r.command}`
      : r.install
        ? `to enable, install the ACP adapter: ${r.install}`
        : q("its ACP server was not found on PATH"),
  ]);
  return [
    "",
    `ACP workers ${q("(conveno spawn <cli> --acp)")}`,
    ...columns(table),
    ...(rows.some((r) => r.install)
      ? [q("Conveno does not install adapters. They use the CLI's own sign-in.")]
      : []),
  ];
}
