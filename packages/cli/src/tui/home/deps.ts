/**
 * What home does outside the store: sign in and out, and take Conveno away. Real in the app, fake
 * in tests. No Ink or React in here.
 */
import {
  completeLogin,
  dataPaths,
  localDeviceDetails,
  loginAccountApi,
  logoutAccount,
  pollDeviceCode,
  requestDeviceCode,
  UPDATING,
} from "@conveno/core";
import { openInBrowser } from "../../account.js";
import type { Ctx } from "../../ctx.js";
import { runDaemon, stopAndHold } from "../../daemon.js";
import { loginStartEnabled } from "../../login-start.js";
import { updateRunning } from "../../tools.js";
import { runUninstall } from "../../uninstall.js";

export interface SignInCode {
  /** The page to approve on, with the code in it: what the browser opens. */
  url: string;
  /**
   * The same page without the code, short enough to read and type: it asks for the code. Shown
   * for when the browser does not open. Absent: `url` is shown.
   */
  page?: string;
  /** What the page should show, as `ABCD-1234`. */
  code: string;
}

export interface HomeDeps {
  /** Sign in through the browser. Calls `onCode` once with what to show; resolves when approved. */
  signIn(onCode: (c: SignInCode) => void, signal: AbortSignal): Promise<void>;
  signOut(): Promise<void>;
  /** Stop Conveno's background part. */
  stopService(): Promise<void>;
  /** Start it (and turn on starting at login), as `conveno daemon start` does. */
  startService(): Promise<void>;
  /** Stop it and start it again, as `conveno daemon restart` does. */
  restartService(): Promise<void>;
  /** Does it start by itself when you log in? Never throws. */
  loginStart(): Promise<boolean>;
  /** Take Conveno out of every AI tool, from the backups. */
  removeSetup(): Promise<void>;
}

const showCode = (code: string): string =>
  /^[A-Za-z0-9]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code;

/** The text without colour codes. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape character is the point
const strip = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "");

export function createHomeDeps(ctx: Ctx): HomeDeps {
  const io = () => ({
    apiBase: loginAccountApi(ctx.env),
    now: () => ctx.now().getTime(),
  });
  const tokenFile = () => dataPaths(ctx.platform, ctx.dataDir).account;
  return {
    async signIn(onCode, signal) {
      // The computer reports itself with the login, so the web app lists it at once.
      const aio = { ...io(), device: localDeviceDetails() };
      const code = await requestDeviceCode(aio);
      onCode({
        url: code.verificationUriComplete,
        page: code.verificationUri,
        code: showCode(code.userCode),
      });
      openInBrowser(ctx.platform, code.verificationUriComplete);
      const session = await pollDeviceCode(code, { ...aio, signal });
      await completeLogin(tokenFile(), session, aio);
    },
    async signOut() {
      await logoutAccount(tokenFile(), io());
    },
    async stopService() {
      if (updateRunning(ctx)) throw new Error(UPDATING);
      const code = await stopAndHold(silent(ctx).ctx);
      if (code !== 0) throw new Error("Conveno wouldn't stop. Close your AI tools and try again.");
    },
    async startService() {
      const quiet = silent(ctx);
      if ((await runDaemon(quiet.ctx, ["start"])) !== 0) {
        throw new Error(failureText(quiet.text(), "Conveno wouldn't start. Try again."));
      }
    },
    async restartService() {
      const quiet = silent(ctx);
      if ((await runDaemon(quiet.ctx, ["restart"])) !== 0) {
        throw new Error(failureText(quiet.text(), "Conveno wouldn't restart. Try again."));
      }
    },
    loginStart: () => loginStartEnabled(ctx),
    async removeSetup() {
      const quiet = silent(ctx);
      const code = await runUninstall(quiet.ctx, ["--yes"]);
      if (code !== 0) {
        const why = strip(quiet.text())
          .split("\n")
          .find((l) => l.trim() !== "");
        throw new Error(
          why
            ? `Couldn't take Conveno out of your AI tools. ${why.trim()}`
            : "Couldn't take Conveno out of your AI tools. Close your AI tools and try again.",
        );
      }
    },
  };
}

/** What a failed command said went wrong, and why if it said: its first two lines. */
function failureText(printed: string, fallback: string): string {
  const lines = strip(printed)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("fix ") && !l.startsWith("exit "));
  const what = lines[0]?.replace(/^[^\w]+/, "");
  const why = lines[1];
  const text = [what, why].filter(Boolean).join(" ");
  return text === "" ? fallback : text;
}

/** The same context with nothing printed: the app draws its own words. */
function silent(ctx: Ctx): { ctx: Ctx; text(): string } {
  let said = "";
  return {
    ctx: {
      ...ctx,
      out: (t) => {
        said += t;
      },
      err: (t) => {
        said += t;
      },
      confirm: async () => true,
    },
    text: () => said,
  };
}
