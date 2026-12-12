// The commands around helpers Conveno drives over ACP: the host itself (`conveno acp-host`, started
// by `conveno spawn`) and `conveno stop`.
import { writeFileSync } from "node:fs";
import { killProcessTree, runAcpHostFromFile, stopRequestPath } from "@conveno/acp";
import { hasConvenoServer } from "@conveno/adapter-grok";
import {
  readSpawnRecord,
  type SpawnRecord,
  spawnRecordOfSession,
  spawnRecordPath,
} from "@conveno/core";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { cmd, fail } from "./fmt.js";
import { findSession } from "./pick.js";

/** How long `conveno stop` waits for a helper to end by itself before it ends the process tree. */
const STOP_WAIT_MS = 10_000;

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
      mcpInConfig: async (cli) => cli === "grok" && hasConvenoServer(ctx),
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

/**
 * The helper `name` means: a session's name now, which a rename may have changed, or, when no
 * online session has that name, the name it was spawned with (its record's file name).
 */
async function findWorker(
  ctx: Ctx,
  name: string | undefined,
  command: string,
): Promise<SpawnRecord | number> {
  if (!name) {
    return fail(ctx, {
      what: `conveno ${command} needs a helper name`,
      fix: `Run ${cmd(ctx.theme, "conveno status")} to see the names.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  const live = await byCurrentName(ctx, name);
  if (live === null) {
    // Another helper may have been spawned under this name and renamed: never stop that one.
    return fail(ctx, {
      what: `${name} is not a helper started here`,
      detail: [
        "Only sessions started by conveno spawn or spawn_session on this computer are helpers.",
      ],
      fix: `Run ${cmd(ctx.theme, "conveno status")} to see the names.`,
      exit: 1,
      ref: "e_not_found",
    });
  }
  const rec =
    live ??
    (/^[a-z0-9][a-z0-9._@-]{0,63}$/.test(name)
      ? readSpawnRecord(spawnRecordPath(ctx.dataDir, name))
      : undefined);
  if (!rec) {
    return fail(ctx, {
      what: `No running helper named "${name}"`,
      detail: [
        "Only sessions started by conveno spawn or spawn_session on this computer are helpers.",
      ],
      fix: `Run ${cmd(ctx.theme, "conveno status")} to see the names.`,
      exit: 1,
      ref: "e_not_found",
    });
  }
  return rec;
}

/**
 * The record of the online session named `name`, through the daemon; null when that session has
 * no record (it is not a helper started here). Undefined when no online session has that name, or
 * the daemon is not running.
 */
async function byCurrentName(ctx: Ctx, name: string): Promise<SpawnRecord | null | undefined> {
  const client = await ctx.connect(connectOpts(ctx, false)).catch(() => undefined);
  if (!client) return undefined;
  try {
    const session = await findSession(client, name);
    if (!session) return undefined;
    return spawnRecordOfSession(ctx.dataDir, session.id) ?? null;
  } catch {
    return undefined;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/**
 * Ask the daemon to stop a background helper, and when the daemon cannot be reached, write the
 * stop request the helper's host polls for. Then wait: the host cancels a running turn and ends
 * the agent. After `STOP_WAIT_MS` the process trees are ended.
 */
async function stopWorker(ctx: Ctx, rec: SpawnRecord): Promise<void> {
  const alive = () => rec.pid !== undefined && ctx.isAlive(rec.pid);
  const client = await ctx.connect(connectOpts(ctx, false)).catch(() => undefined);
  let asked = false;
  if (client) {
    try {
      await client["helper.stop"]({ target: rec.sessionId ?? rec.name });
      asked = true;
    } catch {
      asked = false;
    } finally {
      await client.close().catch(() => undefined);
    }
  }
  if (!asked) {
    writeFileSync(stopRequestPath(spawnRecordPath(ctx.dataDir, rec.name)), "", { mode: 0o600 });
  }
  const end = Date.now() + STOP_WAIT_MS;
  while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  if (alive() && rec.pid !== undefined) killProcessTree(rec.pid, ctx.platform);
  if (rec.agentPid !== undefined && ctx.isAlive(rec.agentPid)) {
    killProcessTree(rec.agentPid, ctx.platform);
  }
}

/**
 * `conveno stop <helper>`. An ACP helper gets a stop request: its host sends `session/cancel` for
 * a running turn, ends the agent and takes the session offline. A helper in a
 * terminal window is the user's to close.
 */
export async function runStop(ctx: Ctx, argv: string[]): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "stop");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [name] = parsed.positionals;
  const rec = await findWorker(ctx, name, "stop");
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
  await stopWorker(ctx, rec);
  ctx.out(`${t.status("ok")} ${t.bold(`Stopped ${name ?? rec.name}`)}\n`);
  return 0;
}
