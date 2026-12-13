import { spawn } from "node:child_process";
import {
  AccountError,
  type AccountIo,
  type AccountStatus,
  completeLogin,
  dataPaths,
  fetchAccountStatus,
  localDeviceDetails,
  loginAccountApi,
  logoutAccount,
  pollDeviceCode,
  readAccountTokens,
  requestDeviceCode,
  signedInAccountApi,
} from "@conveno/core";
import { COMMANDS, parseFlags } from "./args.js";
import { type Ctx, connectOpts } from "./ctx.js";
import { cmd, fail } from "./fmt.js";

/** Things a test replaces. */
export interface AccountCommandIo {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Open a URL in the user's browser. Never throws. */
  open?: (url: string) => void;
}

const tokenFile = (ctx: Ctx): string => dataPaths(ctx.platform, ctx.dataDir).account;

/** The account server of the saved login, the one its tokens may be sent to. */
const accountServer = (ctx: Ctx): string => signedInAccountApi(tokenFile(ctx), ctx.env);

const accountIo = (
  ctx: Ctx,
  io: AccountCommandIo,
  apiBase: string = accountServer(ctx),
): AccountIo => ({
  apiBase,
  now: () => ctx.now().getTime(),
  ...(io.fetch ? { fetch: io.fetch } : {}),
});

/** Tell a running daemon the sign-in changed, so it connects or disconnects now. Never throws. */
export async function pokeDaemon(ctx: Ctx): Promise<void> {
  try {
    const c = await ctx.connect(connectOpts(ctx, false));
    try {
      await c["relay.recheck"]({});
    } finally {
      await c.close();
    }
  } catch {
    // No daemon running: it reads the sign-in when it starts.
  }
}

/** Show the code as ABCD-1234, the way the page asks for it. */
export const showCode = (code: string): string =>
  /^[A-Za-z0-9]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code;

/** Open a page with the system's own opener. No shell is involved, so the URL is one argument. */
export function openInBrowser(platform: NodeJS.Platform, url: string): void {
  if (!/^https?:\/\//.test(url)) return;
  const [file, args]: [string, string[]] =
    platform === "darwin"
      ? ["open", [url]]
      : platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(file, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL is printed too. A missing opener is not an error.
  }
}

function accountFailure(ctx: Ctx, e: unknown, what: string): number {
  const t = ctx.theme;
  if (e instanceof AccountError) {
    const fixes: Partial<Record<AccountError["code"], string>> = {
      session_expired: `Run ${cmd(t, "conveno login")} to sign in again.`,
      not_logged_in: `Run ${cmd(t, "conveno login")}.`,
      denied: `Run ${cmd(t, "conveno login")} again and approve the code in the browser.`,
      expired: `Run ${cmd(t, "conveno login")} again. The code lasts 15 minutes.`,
      network: "Check your connection and try again.",
      server: "Try again in a few minutes.",
    };
    return fail(ctx, {
      what,
      detail: [e.message],
      ...(fixes[e.code] ? { fix: fixes[e.code] as string } : {}),
      exit: 1,
      ref: `e_account_${e.code}`,
    });
  }
  throw e;
}

function planLine(ctx: Ctx, s: AccountStatus): string {
  const t = ctx.theme;
  if (s.plan !== "pro") return "Free";
  if (s.status === "trialing") return `${t.paint("ok", "Pro")} (trial)`;
  return t.paint("ok", "Pro");
}

const day = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);

/** `conveno login`: the device authorization grant, RFC 8628. */
export async function runLogin(
  ctx: Ctx,
  argv: string[],
  io: AccountCommandIo = {},
): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "login");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const t = ctx.theme;
  // The computer reports itself with the login, so the web app lists it at once.
  const aio = { ...accountIo(ctx, io, loginAccountApi(ctx.env)), device: localDeviceDetails() };
  try {
    const code = await requestDeviceCode(aio);
    ctx.err(
      [
        "Sign in to Conveno in your browser:",
        `  ${code.verificationUriComplete}`,
        "",
        `It should show the code ${t.bold(showCode(code.userCode))}. Approve only if it matches.`,
        t.paint("quiet", "Waiting for approval. Press Ctrl+C to cancel."),
        "",
      ].join("\n"),
    );
    if (ctx.interactive && parsed.values["no-browser"] !== true) {
      (io.open ?? ((u) => openInBrowser(ctx.platform, u)))(code.verificationUriComplete);
    }
    const session = await pollDeviceCode(code, {
      ...aio,
      ...(io.sleep ? { sleep: io.sleep } : {}),
    });
    await completeLogin(tokenFile(ctx), session, aio);
    await pokeDaemon(ctx);
    let plan = "";
    try {
      plan = ` Plan: ${planLine(ctx, await fetchAccountStatus(session, aio))}.`;
    } catch {
      // Signed in is the result. The plan line is a bonus.
    }
    ctx.out(`${t.status("ok")} Signed in.${plan}\n`);
    return 0;
  } catch (e) {
    return accountFailure(ctx, e, "Could not sign in");
  }
}

/** `conveno logout`: end the login on the server and delete the local tokens. */
export async function runLogout(
  ctx: Ctx,
  argv: string[],
  io: AccountCommandIo = {},
): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "logout");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const server = accountServer(ctx);
  const r = await logoutAccount(tokenFile(ctx), accountIo(ctx, io, server));
  await pokeDaemon(ctx);
  if (!r.hadLogin) {
    ctx.out("You were not signed in.\n");
    return 0;
  }
  ctx.out(`${ctx.theme.status("ok")} Signed out.\n`);
  if (!r.revoked) {
    ctx.err(
      `${ctx.theme.status("warn")} The account server could not be reached, so the login was only removed from this computer. Sign out everywhere at ${server}/account.\n`,
    );
  }
  return 0;
}

/** `conveno account`: plan and trial. */
export async function runAccount(
  ctx: Ctx,
  argv: string[],
  io: AccountCommandIo = {},
): Promise<number> {
  const spec = COMMANDS.find((c) => c.name === "account");
  if (!spec) return 2;
  const parsed = parseFlags(ctx, spec, argv);
  if (typeof parsed === "number") return parsed;
  const t = ctx.theme;
  const tokens = await readAccountTokens(tokenFile(ctx));
  if (!tokens) {
    return fail(ctx, {
      what: "You are not signed in",
      detail: [
        "Conveno works without an account. An account links your computers: 2 free, up to 64 with Pro.",
      ],
      fix: `Run ${cmd(t, "conveno login")}.`,
      exit: 1,
      ref: "e_account_not_logged_in",
    });
  }
  try {
    const server = accountServer(ctx);
    const s = await fetchAccountStatus(tokens.refreshToken, accountIo(ctx, io, server));
    const rows: [string, string][] = [
      ["Account", s.user.name],
      ["Plan", planLine(ctx, s)],
    ];
    if (s.status === "trialing" && s.trialEnd !== null) {
      const left = s.trialDaysLeft ?? 0;
      rows.push(["Trial", `${left} ${left === 1 ? "day" : "days"} left, until ${day(s.trialEnd)}`]);
    } else if (s.plan === "pro" && s.currentPeriodEnd !== null) {
      rows.push([s.cancelAtPeriodEnd ? "Ends" : "Renews", day(s.currentPeriodEnd)]);
    }
    if (s.paymentFailed) rows.push(["Billing", t.paint("warn", "last payment failed")]);
    const width = Math.max(...rows.map(([k]) => k.length)) + 2;
    const lines = rows.map(([k, v]) => `${t.paint("quiet", k.padEnd(width))}${v}`);
    // The trial takes a card up front, so a trial always has one on file.
    if (s.plan === "free") {
      const offer =
        s.status === "canceled" ? "Subscribe again" : "Upgrade or start the 14-day trial";
      lines.push("", `${offer} at ${t.bold(`${server}/account`)}.`);
    } else if (s.status === "trialing" && s.cancelAtPeriodEnd) {
      lines.push("", `Pro stops when the trial ends. Turn it back on at ${server}/account.`);
    } else if (s.status === "trialing") {
      lines.push(
        "",
        `Your card is charged when the trial ends. Cancel any time at ${server}/account.`,
      );
    }
    ctx.out(`${lines.join("\n")}\n`);
    return 0;
  } catch (e) {
    return accountFailure(ctx, e, "Could not read your account");
  }
}
