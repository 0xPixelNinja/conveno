/** Opens the app: connects to the daemon, draws the screen and puts the terminal back on exit. */
import { swapGlyphs } from "@conveno/brand";
import { ClientError } from "@conveno/client";
import { render } from "ink";
import type { Ctx } from "../ctx.js";
import { connectOpts } from "../ctx.js";
import { failUpdating, replaceStaleDaemon } from "../daemon.js";
import { daemonProblem } from "../daemonError.js";
import { cmd, fail } from "../fmt.js";
import { App } from "./App.js";
import type { AppState } from "./contract.js";
import { chooseStart } from "./entry.js";
import { createMouseInput } from "./mouse.js";
import { createStore } from "./store.js";
import { uiThemeFrom } from "./ui.js";

/**
 * stdout with the glyphs the console's font lacks swapped for ones it has (the classic Windows
 * console's Consolas has no `✓`, `✗`, `◉` or `◆`). One cell for one cell, so the layout is the
 * same. Plain stdout when there is nothing to swap.
 */
export function glyphSafeStdout(
  out: NodeJS.WriteStream,
  swaps: Readonly<Record<string, string>>,
): NodeJS.WriteStream {
  if (Object.keys(swaps).length === 0) return out;
  return new Proxy(out, {
    get(target, prop) {
      if (prop === "write") {
        return (chunk: unknown, ...rest: unknown[]) =>
          (target.write as (...a: unknown[]) => boolean)(
            typeof chunk === "string" ? swapGlyphs(chunk, swaps) : chunk,
            ...rest,
          );
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/** The line left in the terminal after the app closes, from what the app already knows. */
export function closingLine(connection: AppState["connection"]): string | undefined {
  if (connection === "ready") {
    return "Conveno is still running, so your AI tools stay connected. To stop it: conveno daemon stop";
  }
  if (connection === "stopped") {
    return "Conveno is stopped. Your AI tools can't reach each other. To start it: conveno daemon start";
  }
  return undefined;
}

/** `start: "setup"` opens the onboarding at the tool list; otherwise it picks onboarding or home. */
export async function runTui(ctx: Ctx, opts: { start?: "setup" } = {}): Promise<number> {
  // Start the daemon the way other commands do, before taking over the screen, so a failure is
  // a normal message in the normal terminal.
  let first: Awaited<ReturnType<Ctx["connect"]>> | undefined;
  // An upgrade can leave the old daemon running: replace it before connecting.
  const restarted = await replaceStaleDaemon(ctx);
  try {
    first = await ctx.connect(connectOpts(ctx, true));
  } catch (e) {
    // Held stopped: the app still opens, says so, and offers Start in its menu.
    if (e instanceof ClientError && e.kind === "updating") return failUpdating(ctx);
    if (!(e instanceof ClientError && e.kind === "stopped")) {
      const problem = daemonProblem(ctx.theme, e);
      return fail(ctx, {
        what: "Conveno can't start its background service",
        detail: [problem.why],
        fix: problem.fix,
        exit: 1,
        ref: "e_daemon",
      });
    }
  }
  let used = false;
  const store = await createStore(ctx, {
    connect: () => {
      if (used || !first) return ctx.connect({ ...connectOpts(ctx, true), keepStopped: true });
      used = true;
      return Promise.resolve(first);
    },
  });
  // Mouse reports are taken out of the input before Ink reads it. Without a terminal this hands
  // back the plain stdin and a hub that is off.
  const input = createMouseInput(ctx);
  let farewell: string | undefined;
  let stopped = false;
  try {
    const start = await chooseStart(ctx, opts);
    const app = render(
      <App
        ctx={ctx}
        store={store}
        start={start}
        theme={uiThemeFrom(ctx.theme)}
        mouse={input.hub}
        onQuit={(line, midSetup) => {
          farewell = line;
          stopped = midSetup === true;
        }}
      />,
      {
        stdin: input.stdin,
        stdout: glyphSafeStdout(process.stdout, ctx.theme.swaps ?? {}),
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: true,
      },
    );
    await app.waitUntilExit();
    // A farewell of its own (uninstall, a stopped setup) replaces this; "" says nothing.
    farewell ??= closingLine(store.getState().connection);
    return 0;
  } catch (e) {
    return fail(ctx, {
      what: "The Conveno app stopped",
      detail: [e instanceof Error ? e.message : String(e)],
      fix: `Run ${cmd(ctx.theme, "conveno doctor")}, or use the commands, such as ${cmd(ctx.theme, "conveno status")}.`,
      exit: 1,
      ref: "e_internal",
    });
  } finally {
    input.dispose();
    await store.close();
    // The screen is gone by now, so this stays in the terminal.
    if (farewell) ctx.out(`${farewell}\n`);
    if (restarted) ctx.out(`${restarted}\n`);
    // Stopped in the middle of the setup: leave now, whatever a tool that does not answer is
    // still doing. What was written is already safe on disk.
    if (stopped) {
      await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
      process.exit(130);
    }
  }
}
