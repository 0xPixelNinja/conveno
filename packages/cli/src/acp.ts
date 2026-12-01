// The commands around workers Conveno drives over ACP: the host itself (`conveno acp-host`, started
// by `conveno spawn`) and `conveno stop`.
import { writeFileSync } from "node:fs";
import { killProcessTree, runAcpHostFromFile, stopRequestPath } from "@conveno/acp";
import { readSpawnRecord, type SpawnRecord, spawnRecordPath } from "@conveno/core";
import { COMMANDS, parseFlags } from "./args.js";
import type { Ctx } from "./ctx.js";
import { cmd, fail } from "./fmt.js";

/** How long `conveno stop` waits for a worker to end by itself before it ends the process tree. */
export const STOP_WAIT_MS = 10_000;

/** `conveno acp-host <launch file>`: what `conveno spawn` runs in the background. Not for people. */
export async function runAcpHostCmd(ctx: Ctx, argv: string[]): Promise<number> {
  const [file] = argv;
  if (!file) {
    return fail(ctx, {
      what: "conveno acp-host needs a launch file",
      detail: ["It is started by conveno spawn."],
      fix: `Run ${cmd(ctx.theme, "conveno spawn <cli>")} instead.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  try {
    return await runAcpHostFromFile(file, {
      dataDir: ctx.dataDir,
      ...(ctx.socketPath ? { socketPath: ctx.socketPath } : {}),
      ...(ctx.daemonEntry ? { daemonEntry: ctx.daemonEntry } : {}),
    });
  } catch (e) {
    return fail(ctx, {
      what: "The ACP host could not start",
      detail: [e instanceof Error ? e.message : String(e)],
      fix: `Run ${cmd(ctx.theme, "conveno spawn <cli>")} again.`,
      exit: 1,
      ref: "e_spawn",
    });
  }
}

function findWorker(ctx: Ctx, name: string | undefined, command: string): SpawnRecord | number {
  if (!name) {
    return fail(ctx, {
      what: `conveno ${command} needs a worker name`,
      fix: `Run ${cmd(ctx.theme, "conveno status")} to see the names.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  const rec = /^[a-z0-9][a-z0-9._@-]{0,63}$/.test(name)
    ? readSpawnRecord(spawnRecordPath(ctx.dataDir, name))
    : undefined;
  if (!rec) {
    return fail(ctx, {
      what: `No running worker named "${name}"`,
      detail: [
        "Only sessions started by conveno spawn or spawn_session on this machine are workers.",
      ],
      fix: `Run ${cmd(ctx.theme, "conveno status")} to see the names.`,
      exit: 1,
      ref: "e_not_found",
    });
  }
  return rec;
}

/**
 * `conveno stop <worker>`. An ACP worker gets a stop request: its host sends `session/cancel` for
 * a running turn, ends the agent, reports to the spawner and takes the session offline. A worker in a
 * terminal window is the user's to close.
 */
export async function runStop(ctx: Ctx, argv: string[]): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "stop");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [name] = parsed.positionals;
  const rec = findWorker(ctx, name, "stop");
  if (typeof rec === "number") return rec;
  const t = ctx.theme;
  if (!rec.acp) {
    return fail(ctx, {
      what: `${rec.name} runs in a terminal`,
      detail: ["Conveno does not close a terminal you can see."],
      fix: "Exit the CLI in that terminal.",
      exit: 1,
      ref: "e_spawn",
    });
  }
  const alive = () => rec.pid !== undefined && ctx.isAlive(rec.pid);
  writeFileSync(stopRequestPath(spawnRecordPath(ctx.dataDir, rec.name)), "", { mode: 0o600 });
  const end = Date.now() + STOP_WAIT_MS;
  while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  if (alive() && rec.pid !== undefined) killProcessTree(rec.pid, ctx.platform);
  if (rec.agentPid !== undefined && ctx.isAlive(rec.agentPid)) {
    killProcessTree(rec.agentPid, ctx.platform);
  }
  ctx.out(`${t.status("ok")} ${t.bold(`Stopped ${rec.name}`)}\n`);
  return 0;
}
