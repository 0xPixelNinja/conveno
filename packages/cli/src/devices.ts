import { type ConvenoClient, ConvenoError, dataPaths, signedInAccountApi } from "@conveno/core";
import type { IpcResult, PairStatus } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, fail, localStamp, plainError, plural } from "./fmt.js";

/** How often a pairing in progress is polled, and how long it may take in total. */
export const PAIR_POLL_MS = 400;
export const PAIR_TIMEOUT_MS = 5 * 60_000;

/**
 * Run `run` with a daemon client. Commands that change something start the daemon when needed;
 * the read-only ones (`devices`, `relay status`) do not, like `conveno status`.
 */
async function withClient(
  ctx: Ctx,
  autoStart: boolean,
  run: (c: ConvenoClient) => Promise<number>,
): Promise<number> {
  const t = ctx.theme;
  let client: ConvenoClient;
  try {
    client = await ctx.connect(connectOpts(ctx, autoStart));
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: "Conveno's background service cannot be reached",
      detail: [problem.why],
      fix: problem.fix,
      exit: 1,
      ref: "e_daemon",
    });
  }
  try {
    return await run(client);
  } catch (e) {
    if (e instanceof ConvenoError && e.reason === "device_limit") return limitFail(ctx, e.message);
    if (e instanceof ConvenoError && e.reason === "signed_out") {
      return fail(ctx, {
        what: "Sign in to link your computers",
        detail: ["An account links your computers: 2 free, as many as you like with Pro."],
        fix: `Run ${cmd(t, "conveno login")}, then try again.`,
        exit: 1,
        ref: "e_signed_out",
      });
    }
    return fail(ctx, {
      what: "The background service refused the request",
      detail: [plainError(e)],
      fix: `Run ${cmd(t, "conveno relay status")} to see the relay and login state.`,
      exit: 1,
      ref: "e_relay",
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** The plan links no more computers: say so, and where to change the plan. */
function limitFail(ctx: Ctx, text: string): number {
  const account = signedInAccountApi(dataPaths(ctx.platform, ctx.dataDir).account, ctx.env);
  return fail(ctx, {
    what: text,
    detail: ["Pro starts with a 14-day trial. Your computers stay linked."],
    fix: `Change your plan at ${account}/account, then link the computer again.`,
    exit: 1,
    ref: "e_pair",
  });
}

type ListInfo = IpcResult<"devices.list">["list"];
type Conflict = IpcResult<"devices.list">["conflict"];

/** The device list's head and length. The full head is what `devices accept` takes. */
function listLine(ctx: Ctx, list: ListInfo): string {
  if (!list) return "";
  return `  ${ctx.theme.paint("quiet", "computer list:")} ${list.head} ${ctx.theme.paint("quiet", `(${plural(list.length, "entry", "entries")})`)}\n`;
}

/** A loud warning while the device list has an unresolved conflict. */
function conflictBlock(ctx: Ctx, c: Conflict): string {
  if (!c) return "";
  const t = ctx.theme;
  const account = signedInAccountApi(dataPaths(ctx.platform, ctx.dataDir).account, ctx.env);
  const head = (l?: { head: string; length: number }) =>
    l
      ? `${l.head.slice(0, 16)} ${t.paint("quiet", `(${plural(l.length, "entry", "entries")})`)}`
      : "none";
  const why =
    c.kind === "split_view"
      ? [
          `  ${c.peer?.name ?? "Another computer"} signed a message with a computer list this computer does not hold.`,
          "  The relay may be showing your computers different lists, for example to hide a revocation.",
        ]
      : [
          "  The relay holds a computer list that this computer's list is not part of.",
          "  Someone changed the list in a way this computer cannot follow, or the relay is lying.",
        ];
  const lines = [
    "",
    `${t.status("error")} ${t.bold("Your computer list has a conflict.")} Nothing is sent to or accepted from other computers.`,
    ...why,
    `  ${c.detail}`,
    "",
    `  This computer: ${head(c.local)}`,
    `  The relay:   ${head(c.relay)}`,
    ...(c.peer ? [`  ${c.peer.name}: ${head(c.peer)}`] : []),
    "",
    `  To recover, run ${cmd(t, "conveno devices")} on a computer you trust that is not in conflict.`,
    "  If it lists only computers you recognize, type the head it shows (the full 64 characters) here:",
    `  ${cmd(t, "conveno devices accept <head>")}. Then revoke any computer you do not recognize.`,
    "  If no computer you trust is left, or you did not reset the computers yourself, reset them at",
    `  ${account}/account. After a reset, run ${cmd(t, "conveno devices reset")} here and pair again.`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * A device that has not paired yet makes its keys when it first pairs, so a fingerprint shown
 * before then can change (for example if the daemon restarts). Show it only once the device is in a list.
 */
const FINGERPRINT_LATER = "set when you pair";

function deviceTable(ctx: Ctx, list: IpcResult<"devices.list">): string {
  const t = ctx.theme;
  const q = (w: string) => t.paint("quiet", w);
  const head = [`  ${q("COMPUTER")}`, q("STATE"), q("SESSIONS"), q("FINGERPRINT"), q("ADDED")];
  const rows = list.devices.map((d) => [
    `${d.online ? t.status("idle") : t.status("offline")} ${t.bold(d.name)}${d.self ? q(" (this computer)") : ""}`,
    d.online ? "online" : "offline",
    d.self ? "" : String(d.sessions),
    q(d.self && !list.list ? FINGERPRINT_LATER : d.fingerprint),
    d.addedAt ? q(localStamp(d.addedAt)) : "",
  ]);
  const lines = columns([head, ...rows]).map((l) => `  ${l}`);
  if (list.revoked.length > 0) {
    lines.push("", `  ${q("Revoked:")}`);
    for (const r of list.revoked)
      lines.push(`    ${r.name} ${q(`${r.deviceId}, ${localStamp(r.revokedAt)}`)}`);
  }
  return lines.join("\n");
}

async function list(ctx: Ctx): Promise<number> {
  return withClient(ctx, false, async (c) => {
    const devices = await c["devices.list"]({});
    ctx.out(`${deviceTable(ctx, devices)}\n\n${listLine(ctx, devices.list)}`);
    if (devices.conflict) {
      ctx.err(conflictBlock(ctx, devices.conflict));
      return 1;
    }
    if (devices.devices.length === 1) {
      ctx.out(
        `Only this computer. Run ${cmd(ctx.theme, "conveno devices pair")} here and ${cmd(ctx.theme, "conveno devices join")} on the other computer.\n`,
      );
    }
    return 0;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Pair this device with another one. Each device shows its own code of 8 digits, and the owner types
 * the code from the other screen. There is deliberately no flag to skip that, since the check is
 * what stops a relay from slipping in its own key, and no yes/no question to answer by habit.
 */
async function pair(ctx: Ctx, role: "invite" | "join"): Promise<number> {
  const t = ctx.theme;
  if (!ctx.interactive) {
    return fail(ctx, {
      what: "Pairing needs a terminal",
      detail: [
        "You compare a code on both computers and confirm it here, so it cannot run unattended.",
      ],
      fix: `Run ${cmd(t, role === "invite" ? "conveno devices pair" : "conveno devices join")} in a terminal.`,
      exit: 2,
      ref: "e_no_tty",
    });
  }
  return withClient(ctx, true, async (c) => {
    let s: PairStatus = await c["devices.pair"]({ role });
    ctx.out(
      role === "invite"
        ? `Waiting for the new computer. Run ${cmd(t, "conveno devices join")} on it now.\n`
        : `Looking for one of your computers. Run ${cmd(t, "conveno devices pair")} on it now.\n`,
    );
    const end = Date.now() + PAIR_TIMEOUT_MS;
    let asked = false;
    while (s.state !== "done" && s.state !== "failed" && Date.now() < end) {
      if (s.state === "confirm" && !asked && s.sas && s.peer) {
        asked = true;
        ctx.out(
          [
            "",
            `  ${role === "invite" ? "New computer" : "Your computer"}: ${t.bold(s.peer.name)} ${t.paint("quiet", `(${s.peer.fingerprint})`)}`,
            "",
            "  Type this code on the other computer:",
            "",
            `      ${t.bold(s.sas)}`,
            "",
            "",
          ].join("\n"),
        );
        // Ask until the daemon accepts the code, the owner gives up, or the tries run out.
        for (;;) {
          const code = await ctx.prompt("Code shown on the other computer (leave empty to stop):");
          s = await c["devices.pairConfirm"]({
            pairingId: s.pairingId,
            accept: code !== "",
            ...(code !== "" ? { code } : {}),
          });
          if (s.state !== "confirm") break;
          ctx.err(`${t.status("error")} ${s.error ?? "That code does not match."}\n`);
        }
        if (s.state === "failed") break;
        if (s.state === "waiting_peer") ctx.out("Waiting for the other computer.\n");
        continue;
      }
      await sleep(PAIR_POLL_MS);
      s = await c["devices.pairStatus"]({ pairingId: s.pairingId });
    }
    if (s.state === "done") {
      ctx.out(
        `${t.status("ok")} ${t.bold("Paired.")} ${s.peer ? `${s.peer.name} and this device` : "The devices"} now see each other's sessions.\n`,
      );
      return 0;
    }
    if (s.reason === "device_limit") return limitFail(ctx, s.error ?? "The plan is full.");
    return fail(ctx, {
      what: "Pairing did not finish",
      detail: [s.error ?? (s.state === "failed" ? "The pairing failed." : "It timed out.")],
      fix: "Start it again on both computers.",
      exit: 1,
      ref: "e_pair",
    });
  });
}

async function revoke(ctx: Ctx, device: string | undefined, yes: boolean): Promise<number> {
  const t = ctx.theme;
  if (!device) {
    return fail(ctx, {
      what: "conveno devices revoke needs a computer",
      detail: ["Give its name or id, as conveno devices lists them."],
      fix: `For example ${cmd(t, "conveno devices revoke desktop")}.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  if (!yes) {
    if (!ctx.interactive) {
      return fail(ctx, {
        what: "Needs a terminal to confirm",
        detail: ["Nothing was revoked."],
        fix: `Run ${cmd(t, `conveno devices revoke ${device} --yes`)}.`,
        exit: 2,
        ref: "e_no_tty",
      });
    }
    const ok = await ctx.confirm(
      `Revoke ${device}? It can no longer read or send messages for your sessions.`,
      false,
    );
    if (!ok) {
      ctx.out(`${t.status("info")} Nothing was changed.\n`);
      return 0;
    }
  }
  return withClient(ctx, true, async (c) => {
    const r = await c["devices.revoke"]({ device });
    ctx.out(
      `${t.status("ok")} Revoked ${t.bold(r.revoked.name)} ${t.paint("quiet", r.revoked.deviceId)}. The relay refuses it from now on and ends its login.\n`,
    );
    return 0;
  });
}

async function rename(ctx: Ctx, name: string | undefined): Promise<number> {
  if (!name) {
    return fail(ctx, {
      what: "conveno devices rename needs a name",
      fix: `For example ${cmd(ctx.theme, "conveno devices rename laptop")}.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  return withClient(ctx, true, async (c) => {
    const r = await c["devices.rename"]({ name });
    ctx.out(`${ctx.theme.status("ok")} This computer is now called ${ctx.theme.bold(r.name)}.\n`);
    return 0;
  });
}

/** Clear a conflict by taking the relay's list, if its head is the one the owner typed. */
async function accept(ctx: Ctx, head: string | undefined, yes: boolean): Promise<number> {
  const t = ctx.theme;
  if (!head || !/^[0-9a-f]{64}$/.test(head)) {
    return fail(ctx, {
      what: "conveno devices accept needs the full head of the computer list",
      detail: [
        "Run conveno devices on a computer you trust and copy the 64-character head it shows.",
      ],
      fix: `For example ${cmd(t, "conveno devices accept 3f1c…")} with all 64 characters.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  if (!yes) {
    if (!ctx.interactive) {
      return fail(ctx, {
        what: "Needs a terminal to confirm",
        detail: ["Nothing was changed."],
        fix: `Run it again with ${cmd(t, "--yes")}.`,
        exit: 2,
        ref: "e_no_tty",
      });
    }
    const ok = await ctx.confirm(
      `Take the relay's computer list with head ${head.slice(0, 16)}? Only do this if a computer you trust shows the same head.`,
      false,
    );
    if (!ok) {
      ctx.out(`${t.status("info")} Nothing was changed.\n`);
      return 0;
    }
  }
  return withClient(ctx, true, async (c) => {
    const r = await c["devices.accept"]({ head });
    ctx.out(
      `${t.status("ok")} ${t.bold("Accepted.")} The computer list now has head ${r.list.head.slice(0, 16)}.\n`,
    );
    if (!r.member) {
      ctx.out(
        `  This computer is not in that list, so it stays off the relay. Pair it again with ${cmd(t, "conveno devices join")}.\n`,
      );
    } else {
      ctx.out(`  Run ${cmd(t, "conveno devices")} and revoke any computer you do not recognize.\n`);
    }
    return 0;
  });
}

/** Forget this device's copy of the list after a reset or when the relay's list left it out. */
async function reset(ctx: Ctx, yes: boolean): Promise<number> {
  const t = ctx.theme;
  if (!yes) {
    if (!ctx.interactive) {
      return fail(ctx, {
        what: "Needs a terminal to confirm",
        detail: ["Nothing was changed."],
        fix: `Run it again with ${cmd(t, "--yes")}.`,
        exit: 2,
        ref: "e_no_tty",
      });
    }
    const ok = await ctx.confirm(
      "Forget this computer's list? It is then unpaired and has to be paired again.",
      false,
    );
    if (!ok) {
      ctx.out(`${t.status("info")} Nothing was changed.\n`);
      return 0;
    }
  }
  return withClient(ctx, true, async (c) => {
    const r = await c["devices.reset"]({});
    ctx.out(
      `${t.status("ok")} This computer forgot its list. Pair it with ${cmd(t, "conveno devices pair")} on a computer you trust and ${cmd(t, "conveno devices join")} here.\n`,
    );
    if (r.newIdentity) {
      ctx.out(
        `  It starts over as a new computer with new keys, so sign in again first: ${cmd(t, "conveno login")}.\n`,
      );
    }
    return 0;
  });
}

export async function runDevices(ctx: Ctx, argv: string[]): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "devices");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [sub = "list", arg] = parsed.positionals;
  switch (sub) {
    case "list":
      return list(ctx);
    case "pair":
      return pair(ctx, "invite");
    case "join":
      return pair(ctx, "join");
    case "revoke":
      return revoke(ctx, arg, parsed.values.yes === true);
    case "rename":
      return rename(ctx, arg);
    case "accept":
      return accept(ctx, arg, parsed.values.yes === true);
    case "reset":
      return reset(ctx, parsed.values.yes === true);
    default:
      return fail(ctx, {
        what: `Unknown devices command "${sub}"`,
        detail: ["Known: list, pair, join, revoke, rename, accept, reset."],
        fix: `Run ${cmd(ctx.theme, "conveno devices --help")}.`,
        exit: 2,
        ref: "e_usage",
      });
  }
}

const STATE_TEXT: Record<IpcResult<"relay.status">["state"], string> = {
  logged_out: "off, not logged in",
  unpaired: "off, no paired computers",
  connecting: "connecting",
  connected: "connected",
  disconnected: "disconnected, retrying",
  device_limit: "off, the plan links no more computers",
  revoked: "off, this computer was revoked",
  upgrade_required: "off, Conveno needs an update",
};

export async function runRelay(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const spec = COMMANDS.find((c) => c.name === "relay");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const [sub = "status"] = parsed.positionals;
  if (sub !== "status") {
    return fail(ctx, {
      what: `Unknown relay command "${sub}"`,
      fix: `Run ${cmd(t, "conveno relay status")}.`,
      exit: 2,
      ref: "e_usage",
    });
  }
  return withClient(ctx, false, async (c) => {
    const r = await c["relay.status"]({});
    const q = (w: string) => t.paint("quiet", w);
    const glyph = r.state === "connected" ? t.status("ok") : t.status("info");
    ctx.out(`${glyph} relay: ${t.bold(STATE_TEXT[r.state])} ${q(r.relayUrl)}\n`);
    if (r.detail) ctx.out(`  ${r.detail}\n`);
    ctx.out(
      `  this computer: ${t.bold(r.device.name)} ${q(r.list ? r.device.fingerprint : `fingerprint ${FINGERPRINT_LATER}`)}\n`,
    );
    ctx.out(listLine(ctx, r.list));
    if (r.peers.length > 0) {
      ctx.out(`  ${plural(r.peers.length, "other computer")}:\n`);
      for (const p of r.peers) {
        ctx.out(
          `    ${p.online ? t.status("idle") : t.status("offline")} ${p.name} ${q(p.online ? `online, ${plural(p.sessions, "session")}` : "offline")}\n`,
        );
      }
    }
    if (r.conflict) {
      ctx.err(conflictBlock(ctx, r.conflict));
      return 1;
    }
    return 0;
  });
}
