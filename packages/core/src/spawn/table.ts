import type { SpawnCliSpec } from "../cli-descriptor.js";
import { CLI_DESCRIPTORS } from "../clis/index.js";
import type { WorkerModelChoice } from "../worker-models.js";

export type { AcpCliSpec, SpawnCliSpec } from "../cli-descriptor.js";

/**
 * What `conveno spawn` runs for each CLI, from the descriptors in `clis/`. Every flag there comes
 * from the CLI's own documentation or source; `docs` names where.
 */
export const SPAWN_TABLE: Readonly<Record<string, SpawnCliSpec>> = Object.fromEntries(
  CLI_DESCRIPTORS.map((d) => [d.id, { binaries: d.binaries, ...d.spawn }]),
);

export const SPAWN_CLIS: readonly string[] = Object.keys(SPAWN_TABLE);

export const isSpawnCli = (cli: string): boolean => Object.hasOwn(SPAWN_TABLE, cli);

/** The CLIs that have an ACP server Conveno can drive. */
export const ACP_CLIS: readonly string[] = SPAWN_CLIS.filter((c) => SPAWN_TABLE[c]?.acp);

/**
 * A prompt that starts with `-` would be read as a flag by the CLI's argument parser, so it gets
 * a plain lead-in. Every other task text goes through unchanged.
 */
export function safePrompt(task: string): string {
  return task.startsWith("-") ? `Task: ${task}` : task;
}

/** Arguments (after the program) for a window spawn: the interactive CLI, with the first task. */
export function buildCliArgs(
  cli: string,
  task: string | undefined,
  choice: WorkerModelChoice = {},
): string[] {
  const spec = SPAWN_TABLE[cli];
  if (!spec) throw new Error(`No spawn entry for "${cli}".`);
  return [
    ...(spec.modelArgs?.(choice) ?? []),
    ...spec.interactive(
      spec.interactivePrompt && task !== undefined ? safePrompt(task) : undefined,
    ),
  ];
}
