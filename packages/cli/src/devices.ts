import { type ConvenoClient, ConvenoError, dataPaths, signedInAccountApi } from "@conveno/core";
import type { IpcResult, LinkRequest } from "@conveno/protocol";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { cmd, columns, fail, localStamp, plainError, plural } from "./fmt.js";
import {
  answerRequest,
  LINK_POLL_MS,
  type LinkView,
  linkEnd,
  nameWithSystem,
  requestEnd,
  startLink,
} from "./tui/pair.js";

/** How long `devices approve` waits for a new computer to ask. */
const APPROVE_WAIT_MS = 10 * 60_000;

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
        detail: ["An account links your computers: 2 free, up to 64 with Pro."],
        fix: `Run ${cmd(t, "conveno login")}, then try again.`,
        exit: 1,
        ref: "e_signed_out",
      });
    }
    if (e instanceof ConvenoError && e.reason === "ambiguous_name") {
      return fail(ctx, {
        what: "Several computers have that name",
        detail: [e.message],
        fix: `Run ${cmd(t, "conveno devices revoke <id>")} with one of these ids.`,
        exit: 1,
        ref: "e_ambiguous_name",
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
    ref: "e_link",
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
    `  ${account}/account. After a reset, run ${cmd(t, "conveno devices reset")} here and link again.`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * A device that is not linked yet makes its keys when it first links, so a fingerprint shown
 * before then can change (for example if the daemon restarts). Show it only once the device is in a list.
 */
const FINGERPRINT_LATER = "set when you link";

function deviceTable(ctx: Ctx, list: IpcResult<"devices.list">): string {
  const t = ctx.theme;
  const q = (w: string) => t.paint("quiet", w);
  const head = [`  ${q("COMPUTER")}`, q("STATE"), q("SESSIONS"), q("FINGERPRINT"), q("ADDED")];
  const rows = list.devices.map((d) => [
    `${d.online ? t.status("idle") : t.status("offline")} ${t.bold(d.name)}${d.self ? q(" (this computer)") : ""}${d.via === "web" ? q(" (linked from the web)") : ""}`,
    d.online ? "online" : d.signedOut ? "signed out" : "offline",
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
    if (!devices.list) {
      ctx.out(
        `This computer is not linked yet. Run ${cmd(ctx.theme, "conveno devices link")} to link it.\n`,
      );
    } else if (devices.devices.length === 1) {
      ctx.out(
        `Only this computer so far. Run ${cmd(ctx.theme, "conveno devices link")} on the new computer, then ${cmd(ctx.theme, "conveno devices approve")} here.\n`,
      );
    }
    return 0;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function needsTerminal(ctx: Ctx, command: string): number | undefined {
  if (ctx.interactive) return undefined;
  return fail(ctx, {
    what: "Linking needs a terminal",
    detail: [
      "You compare a number on both computers and say yes on each, so it cannot run unattended.",
    ],
    fix: `Run ${cmd(ctx.theme, command)} in a terminal.`,
    exit: 2,
    ref: "e_no_tty",
  });
}

/**
 * Link this computer, the new one. It asks the computers that are already linked, shows the
 * number they show, and waits for a yes on each side. There is deliberately no flag to skip the
 * comparison: it is what stops a relay from slipping in its own key.
 */
async function link(ctx: Ctx): Promise<number> {
  const t = ctx.theme;
  const refused = needsTerminal(ctx, "conveno devices link");
  if (refused !== undefined) return refused;
  return withClient(ctx, true, async (c) => {
    const views: LinkView[] = [];
    let wake: (() => void) | undefined;
    const run = await startLink(c, {
      pollMs: LINK_POLL_MS,
      onView: (v) => {
        views.push(v);
        wake?.();
      },
    });
    ctx.out("Your other computers will ask if this one can join. Open Conveno on one of them.\n");
    let asked = false;
    let told = false;
    let last: LinkView | undefined;
    for (;;) {
      while (views.length === 0) await new Promise<void>((r) => (wake = r));
      const v = views.shift() as LinkView;
      last = v;
      const s = v.status;
      if (s.state === "done" || s.state === "failed") break;
      if (s.state === "waiting" && s.online === 0 && !told) {
        told = true;
        ctx.out(
          "None of your other computers is on right now. Turn one on and open Conveno there. This keeps waiting.\n",
        );
      }
      if (s.state === "confirm" && s.sas && !asked) {
        asked = true;
        ctx.out(
          [
            "",
            `  ${s.peer?.name ?? "Your other computer"} shows a number. Is it this one?`,
            "",
            `      ${t.bold(s.sas)}`,
            "",
            "",
          ].join("\n"),
        );
        const same = await ctx.confirm("Is it the same number?", false);
        await run.answer(same);
        if (same) ctx.out("Waiting for the other computer to say yes.\n");
      }
    }
    run.stop();
    const s = (last as LinkView).status;
    if (s.state === "done") {
      ctx.out(
        `${t.status("ok")} ${t.bold("Linked.")} ${s.peer ? `This computer is linked to ${s.peer.name}.` : "This computer is linked."} Your sessions there show up here now.\n`,
      );
      return 0;
    }
    const end = linkEnd(last as LinkView);
    if (s.reason === "device_limit") return limitFail(ctx, end.text);
    return fail(ctx, {
      what: "Linking did not finish",
      detail: [end.text],
      ...(end.retry ? { fix: `Run ${cmd(t, "conveno devices link")} to try again.` } : {}),
      exit: 1,
      ref: "e_link",
    });
  });
}

const OPEN: LinkRequest["state"][] = ["new", "checking", "confirm", "waiting_peer"];

/**
 * Say yes to a new computer. Waits for one to ask, shows its name, then the number to compare
 * with the one on the new computer. Nothing is answered without a typed y.
 */
async function approve(ctx: Ctx): Promise<number> {
  const t = ctx.theme;
  const refused = needsTerminal(ctx, "conveno devices approve");
  if (refused !== undefined) return refused;
  return withClient(ctx, true, async (c) => {
    const find = async (id?: string): Promise<LinkRequest | undefined> => {
      const { requests } = await c["devices.requests"]({});
      return id
        ? requests.find((r) => r.requestId === id)
        : requests.find((r) => r.state === "new");
    };
    ctx.out("Waiting for a new computer to ask. Run conveno devices link on it now.\n");
    const end = Date.now() + APPROVE_WAIT_MS;
    let r: LinkRequest | undefined;
    while (!r && Date.now() < end) {
      r = await find();
      if (!r) await sleep(LINK_POLL_MS);
    }
    if (!r) {
      return fail(ctx, {
        what: "No computer asked to link",
        fix: `Run ${cmd(t, "conveno devices link")} on the new computer, then ${cmd(t, "conveno devices approve")} here.`,
        exit: 1,
        ref: "e_link",
      });
    }
    ctx.out(
      `\n  A computer called ${t.bold(nameWithSystem(r.name, r.platform))} wants to link to yours.\n  Only say yes if you just set it up and it is in front of you.\n\n`,
    );
    const id = r.requestId;
    if (!(await ctx.confirm("Check it?", false))) {
      await answerRequest(c, id, "notme");
      ctx.out(`${t.status("info")} Nothing got linked.\n`);
      return 0;
    }
    r = await answerRequest(c, id, "check");
    let asked = false;
    let told = false;
    let saidNo = false;
    while (OPEN.includes(r.state) && Date.now() < end) {
      if (r.state === "confirm" && r.sas && !asked) {
        asked = true;
        ctx.out(`\n  Does ${r.name} show this number?\n\n      ${t.bold(r.sas)}\n\n\n`);
        const same = await ctx.confirm("Is it the same number?", false);
        r = await answerRequest(c, id, same ? "yes" : "no");
        saidNo = !same;
        if (saidNo) break;
        continue;
      }
      if (r.state === "waiting_peer" && !told) {
        told = true;
        ctx.out(`Waiting for ${r.name} to say yes.\n`);
      }
      await sleep(LINK_POLL_MS);
      r = (await find(id)) ?? r;
    }
    if (r.state === "done") {
      ctx.out(`${t.status("ok")} ${t.bold(requestEnd(r, false))}\n`);
      return 0;
    }
    return fail(ctx, {
      what: "Linking did not finish",
      detail: [requestEnd(r, saidNo)],
      exit: 1,
      ref: "e_link",
    });
  });
}

/** The new computers waiting for a yes on this one. */
async function requests(ctx: Ctx): Promise<number> {
  return withClient(ctx, false, async (c) => {
    const waiting = (await c["devices.requests"]({})).requests.filter((r) =>
      OPEN.includes(r.state),
    );
    if (waiting.length === 0) {
      ctx.out("No computer is asking to link.\n");
      return 0;
    }
    const q = (w: string) => ctx.theme.paint("quiet", w);
    const rows = waiting.map((r) => [
      `  ${ctx.theme.bold(nameWithSystem(r.name, r.platform))}`,
      q(localStamp(r.since)),
    ]);
    ctx.out(
      `${columns(rows).join("\n")}\n\nRun ${cmd(ctx.theme, "conveno devices approve")} to answer.\n`,
    );
    return 0;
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
        `  This computer is not in that list, so it stays off the relay. Link it again with ${cmd(t, "conveno devices link")}.\n`,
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
      "Forget this computer's list? It is then not linked and has to be linked again.",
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
      `${t.status("ok")} This computer forgot its list. Run ${cmd(t, "conveno devices link")} here, then ${cmd(t, "conveno devices approve")} on a computer you trust.\n`,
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
    case "link":
      return link(ctx);
    case "approve":
      return approve(ctx);
    case "requests":
      return requests(ctx);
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
        detail: ["Known: list, link, approve, requests, revoke, rename, accept, reset."],
        fix: `Run ${cmd(ctx.theme, "conveno devices --help")}.`,
        exit: 2,
        ref: "e_usage",
      });
  }
}

const STATE_TEXT: Record<IpcResult<"relay.status">["state"], string> = {
  logged_out: "off, not logged in",
  unpaired: "off, not linked",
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
