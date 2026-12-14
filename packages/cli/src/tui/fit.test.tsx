/**
 * Text that matters is never cut: URLs, codes, commands, paths and error reasons show whole at the
 * window sizes people start with, wrapped if they must, and nothing runs past the window or
 * through a box's border. `scripts/fit-audit.tsx` runs the same checks over every screen.
 */
import { stripVTControlCharacters } from "node:util";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { AppActions, AppState } from "./contract.js";
import type { HomeDeps } from "./home/deps.js";
import { fakeSession, fakeStore, fleet, fleetActivity } from "./home/fixtures.js";
import { Home } from "./home/Home.js";
import { DialogProvider } from "./kit/dialog.js";
import { checkFrame } from "./kit/fit-check.js";
import { Kit, renderAt } from "./kit/harness.js";
import { scenes } from "./onboarding/fakes.js";
import { OnboardingView } from "./onboarding/onboarding.js";
import { flush } from "./test-helpers.js";

/** Windows Terminal, the classic Windows console, a common Linux size, and the smallest. */
const SIZES: [number, number][] = [
  [120, 30],
  [80, 25],
  [80, 24],
  [40, 15],
];

const WINPATH = "C:\\Users\\Alexandra.Whitfield\\AppData\\Roaming\\npm\\node_modules\\conveno";
const WINPROJ = "C:\\Users\\Alexandra.Whitfield\\Documents\\GitHub\\payments-service\\api";
const PAGE = "https://app.conveno.dev/device";

const team = (): Partial<AppState> => ({
  sessions: fleet(5),
  activity: fleetActivity(),
  relay: { state: "connected" } as AppState["relay"],
  setup: { clis: [{ cli: "codex", label: "Codex", status: "ready" }], health: [] },
});

function deps(over: Partial<HomeDeps> = {}): HomeDeps {
  return {
    signIn: async () => undefined,
    signOut: async () => undefined,
    stopService: async () => undefined,
    startService: async () => undefined,
    restartService: async () => undefined,
    loginStart: async () => true,
    removeSetup: async () => undefined,
    ...over,
  };
}

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

async function frameOf(
  node: ReactNode,
  columns: number,
  rows: number,
  keys: (string | number)[] = [],
): Promise<string> {
  const r = renderAt(<Kit>{node}</Kit>, columns, rows);
  mounted.push(r);
  await flush(10);
  for (const key of keys) {
    if (typeof key === "number") await new Promise((res) => setTimeout(res, key));
    else r.stdin.write(key);
    await flush(10);
  }
  return stripVTControlCharacters(r.lastFrame() ?? "");
}

function home(state: Partial<AppState>, actions: Partial<AppActions> = {}, d = deps()) {
  return (
    <DialogProvider>
      <Home
        store={fakeStore(state, actions)}
        deps={d}
        onSetup={() => undefined}
        onQuit={() => undefined}
      />
    </DialogProvider>
  );
}

/** Fails with the frame, so a failure shows what was drawn. */
function expectFits(frame: string, columns: number, rows: number, must: string[]): void {
  const issues = checkFrame(frame, { columns, rows, must }).filter((i) => i.kind !== "ellipsis");
  expect(issues, `${frame}\n`).toEqual([]);
}

const menu = (label: string): string[] => ["/", ...label, "\r"];

describe.each(SIZES)("at %ix%i", (columns, rows) => {
  it("sign-in shows the code and the page to go to, whole", async () => {
    const d = deps({
      signIn: (onCode) => {
        onCode({ url: `${PAGE}?user_code=56PD79JH`, page: PAGE, code: "56PD-79JH" });
        return new Promise(() => undefined);
      },
    });
    const frame = await frameOf(
      home({ ...team(), account: { signedIn: false, checked: true } }, {}, d),
      columns,
      rows,
      [...menu("account"), "\r", 30],
    );
    expectFits(frame, columns, rows, ["56PD-79JH", PAGE]);
    // The page has a row of its own, so it can be copied without the words around it.
    expect(frame.split("\n").some((l) => l.includes(PAGE) && !l.includes("open"))).toBe(true);
  });

  it("onboarding sign-in shows the page to go to, whole", async () => {
    const scene = scenes().find((s) => s.id === "6-account-waiting");
    if (!scene) throw new Error("no such scene");
    const frame = await frameOf(
      <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />,
      columns,
      rows,
    );
    expectFits(frame, columns, rows, ["ABCD-1234", PAGE]);
  });

  it("the details show a long folder whole", async () => {
    const state = {
      ...team(),
      sessions: [fakeSession(1, { name: "main", model: "claude-opus-4-1 · high", cwd: WINPROJ })],
    };
    const frame = await frameOf(home(state), columns, rows, [" "]);
    expectFits(frame, columns, rows, columns >= 100 || rows >= 24 ? [WINPROJ] : []);
  });

  it("a failed update shows its reason and the command whole", async () => {
    const actions: Partial<AppActions> = {
      checkUpdate: async () => ({ current: "0.2.1", latest: "0.2.2" }) as never,
      installUpdate: async () => ({
        kind: "failed",
        reason: `npm couldn't write to ${WINPATH} (EPERM)`,
        command: "npm install -g conveno@latest",
      }),
    };
    const frame = await frameOf(
      home({ ...team(), update: { current: "0.2.1", latest: "0.2.2" } }, actions),
      columns,
      rows,
      ["u", 30, "\r", 30],
    );
    expectFits(frame, columns, rows, ["npm install -g conveno@latest", WINPATH]);
  });

  it("a fix that failed shows why, whole", async () => {
    const reason = `The settings file is locked: ${WINPATH}\\config.toml`;
    const state = {
      ...team(),
      setup: {
        clis: [{ cli: "codex", label: "Codex", status: "needs-update" as const }],
        health: [{ level: "warn" as const, text: "Codex needs an update", fixId: "init:codex" }],
      },
    };
    const actions: Partial<AppActions> = {
      applyFix: async () => {
        throw new Error(reason);
      },
    };
    const frame = await frameOf(home(state, actions), columns, rows, ["f", 30]);
    expectFits(frame, columns, rows, [reason]);
  });

  it("Check setup shows the picked line whole", async () => {
    const text = `Codex's settings file has an error: ${WINPATH}\\config.toml`;
    const actions: Partial<AppActions> = {
      getCheckup: async () => ({
        groups: [{ title: "Codex", lines: [{ level: "warn", text, fixId: "init:codex" }] }],
      }),
    };
    const frame = await frameOf(home(team(), actions), columns, rows, ["c", 30]);
    expectFits(frame, columns, rows, [text]);
  });

  it("an error on the status line shows whole", async () => {
    const reason = `Couldn't open ${WINPROJ}`;
    const actions: Partial<AppActions> = {
      canOpenWindow: () => true,
      spawn: async () => {
        throw new Error(reason);
      },
    };
    const state = {
      ...team(),
      setup: { clis: [{ cli: "codex", label: "Codex", status: "ready" as const }], health: [] },
    };
    const frame = await frameOf(home(state, actions), columns, rows, [
      "n",
      "\r",
      ..."go",
      "\r",
      "\r",
      30,
    ]);
    expectFits(frame, columns, rows, columns >= 80 ? [reason] : []);
  });

  it("every onboarding step fits, with no border broken", async () => {
    for (const scene of scenes()) {
      const frame = await frameOf(
        <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />,
        columns,
        rows,
      );
      const issues = checkFrame(frame, { columns, rows }).filter(
        (i) => i.kind === "overflow" || i.kind === "rows",
      );
      expect(issues, `${scene.id}\n${frame}`).toEqual([]);
    }
  });
});
