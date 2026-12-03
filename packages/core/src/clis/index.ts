import type { CliKind } from "@conveno/protocol";
import type { CliDescriptor } from "../cli-descriptor.js";
import { antigravity } from "./antigravity.js";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { grok } from "./grok.js";
import { opencode } from "./opencode.js";

/**
 * Every supported CLI's descriptor, in the order lists show them (onboarding, spawn). Adding a CLI
 * means a file in this folder and an entry here; the compiler flags a `CliKind` that is missing.
 */
export const CLIS = {
  claude,
  codex,
  opencode,
  antigravity,
  grok,
} satisfies Record<CliKind, CliDescriptor>;

/** The descriptors in display order. */
export const CLI_DESCRIPTORS: readonly CliDescriptor[] = Object.values(CLIS);

/** The descriptor of `cli`, or undefined for an id that is not a supported CLI. */
export const cliDescriptor = (cli: string): CliDescriptor | undefined =>
  Object.hasOwn(CLIS, cli) ? (CLIS as Record<string, CliDescriptor>)[cli] : undefined;

/** The CLIs whose agent runs Conveno helpers through the launcher. */
export type LauncherCli = {
  [K in keyof typeof CLIS]: (typeof CLIS)[K] extends { launcher: object } ? K : never;
}[keyof typeof CLIS];
