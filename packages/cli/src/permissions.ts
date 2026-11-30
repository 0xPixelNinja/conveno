import type { Session } from "@conveno/protocol";
import type { PlannedChange } from "./apply.js";
import { COMMANDS, parseFlags } from "./args.js";
import { adapterEnv, type Ctx } from "./ctx.js";
import { cmd, fail, plainError } from "./fmt.js";
import { confirmAndApply } from "./init.js";
import { connectRunning } from "./tickets.js";

export const RELAY_WARNING =
  "EXPERIMENTAL: while the relay is on, the orchestrator can allow or deny this session's tool calls. Calls outside its repo, network and credential access always stay with you. See SECURITY.md.";

/**
 * The relay needs the CLI's PermissionRequest hook. Add it the first time, with the same diff,
 * backup and manifest as `conveno init` (so `conveno uninstall` removes it). Returns an exit code
 * to stop with, or undefined to go on.
 */
async function ensureHooks(
  ctx: Ctx,
  targets: Session[],
  named: string | undefined,
  yes: boolean,
): Promise<number | undefined> {
  const t = ctx.theme;
  const items: PlannedChange[] = [];
  // Refuse a session a person drives before any file is touched; the daemon refuses it too.
  const driven = targets.find((s) => !s.spawned);
  if (driven) {
    return fail(ctx, {
      what: `The relay could not be turned on for ${driven.name}`,
      detail: [
        `${driven.name} was not started by Conveno, so a person is driving it. The relay is only for sessions started with conveno spawn or spawn_session.`,
      ],
      fix: `Start a worker with ${cmd(t, "conveno spawn <cli>")}.`,
      exit: 1,
      ref: "e_relay",
    });
  }
  for (const cli of new Set(targets.map((s) => s.cli))) {
    const adapter = ctx.adapters.find((a) => a.cli === cli);
    if (!adapter?.permissionHookInstalled) {
      return fail(ctx, {
        what: `The permission relay does not support ${cli}`,
        detail: [
          "It needs a hook that runs only when the CLI is about to ask for a permission. Claude Code and Codex have one; see SECURITY.md for the others.",
        ],
        fix: `Use the relay with a Claude Code or Codex worker.`,
        exit: 1,
        ref: "e_relay_cli",
      });
    }
    try {
      if (await adapter.permissionHookInstalled(adapterEnv(ctx))) continue;
      const changes = await adapter.plan(adapterEnv(ctx, { permissionRelay: true }));
      for (const change of changes.filter((c) => c.component === "hooks")) {
        items.push({ cli: adapter.cli, installed: true, change });
      }
    } catch (e) {
      return fail(ctx, {
        what: `Could not plan the ${adapter.displayName} permission hook`,
        detail: [plainError(e)],
        fix: "Fix the problem above, then run the command again.",
        exit: 1,
        ref: "e_plan",
      });
    }
  }
  if (items.length === 0) return undefined;
  ctx.out(
    `${t.status("info")} The relay needs a ${[...new Set(items.map((i) => i.cli))].join(" and ")} PermissionRequest hook. It is not installed yet.\n\n`,
  );
  const result = await confirmAndApply(ctx, items, {
    yes,
    verb: "Apply",
    rerun: `conveno permissions relay on${named ? ` ${named}` : ""}`,
  });
  if ("exit" in result) return result.exit === 0 ? 0 : result.exit;
  ctx.out(
    `${t.status("ok")} Hook added. Restart the open ${[...new Set(items.map((i) => i.cli))].join(" and ")} sessions so they load it${items.some((i) => i.cli === "codex") ? ", and trust it in Codex with /hooks" : ""}.\n`,
  );
  return undefined;
}

export async function runPermissions(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "permissions");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [sub, state, name, ...extra] = parsed.positionals;
  const usage = `Run ${cmd(t, "conveno permissions relay on <session>")} or ${cmd(t, "conveno permissions relay off [session]")}.`;
  if (
    sub !== undefined &&
    (sub !== "relay" || (state !== "on" && state !== "off") || extra.length > 0)
  ) {
    return fail(ctx, {
      what: `"${parsed.positionals.join(" ")}" is not a permissions command`,
      fix: usage,
      exit: 2,
      ref: "e_usage",
    });
  }

  const client = await connectRunning(ctx, "The permission relay lives in the daemon.");
  if ("exit" in client) return client.exit;
  try {
    const sessions = (await client["session.list"]({ includeOffline: true })).sessions;
    const nameOf = (id: string): string => sessions.find((s) => s.id === id)?.name ?? id.slice(-6);

    if (sub === undefined) {
      const { relays } = await client["permission.relay"]({});
      ctx.out(
        `${t.status("warn")} ${t.paint("quiet", "Permission relay is EXPERIMENTAL and off unless listed.")}\n`,
      );
      if (relays.length === 0) {
        ctx.out(`${t.status("info")} The relay is off for every session.\n`);
      } else {
        const rows = relays.map((r) => `${nameOf(r.session)} (approved by ${nameOf(r.approver)})`);
        ctx.out(`${t.bold("Relay on for:")} ${rows.join(", ")}\n`);
      }
      ctx.out(
        `  ${t.paint("quiet", `Turn it on with ${cmd(t, "conveno permissions relay on <session>")}. SECURITY.md has the threat model.`)}\n`,
      );
      return 0;
    }

    const enable = state === "on";
    let targets: Session[];
    if (name !== undefined) {
      const found = sessions.find((s) => s.name === name && s.status !== "offline");
      if (!found) {
        return fail(ctx, {
          what: `No online session named "${name}"`,
          fix: `Run ${cmd(t, "conveno status")} to see the names.`,
          exit: 1,
          ref: "e_no_session",
        });
      }
      targets = [found];
    } else if (enable) {
      targets = sessions.filter((s) => s.spawned && s.status !== "offline");
      if (targets.length !== 1) {
        return fail(ctx, {
          what:
            targets.length === 0
              ? "No session started by Conveno is online"
              : "More than one spawned session is online",
          detail: [
            "The relay is only for sessions started with conveno spawn or spawn_session, never for one you drive yourself.",
          ],
          fix: `Name the session: ${cmd(t, "conveno permissions relay on <session>")}.`,
          exit: 2,
          ref: "e_usage",
        });
      }
    } else {
      const { relays } = await client["permission.relay"]({});
      targets = sessions.filter((s) => relays.some((r) => r.session === s.id));
      if (targets.length === 0) {
        ctx.out(`${t.status("info")} The relay was already off for every session.\n`);
        return 0;
      }
    }

    if (enable) {
      const code = await ensureHooks(ctx, targets, name, parsed.values.yes === true);
      if (code !== undefined) return code;
    }

    for (const target of targets) {
      let approver: string | undefined;
      try {
        const res = await client["permission.relay"]({ target: target.id, enabled: enable });
        approver = res.relays.find((r) => r.session === target.id)?.approver;
      } catch (e) {
        return fail(ctx, {
          what: `The relay could not be turned ${state} for ${target.name}`,
          detail: [e instanceof Error ? e.message : String(e)],
          fix: usage,
          exit: 1,
          ref: "e_relay",
        });
      }
      ctx.out(
        `${t.status(enable ? "warn" : "ok")} Permission relay ${state} for ${t.bold(target.name)}.${approver ? ` ${nameOf(approver)} approves its prompts, and no one who takes the role later.` : ""}\n`,
      );
    }
    if (enable) ctx.out(`  ${RELAY_WARNING}\n`);
    return 0;
  } finally {
    await client.close().catch(() => undefined);
  }
}
