/** The app: the onboarding or home, whichever the entry picked, and the mouse and theme around them. */
import type { EventEmitter } from "node:events";
import { useApp, useInput, useStdin } from "ink";
import { useEffect, useRef, useState } from "react";
import type { Ctx } from "../ctx.js";
import type { Store } from "./contract.js";
import type { Start } from "./entry.js";
import { createHomeDeps, type HomeDeps } from "./home/deps.js";
import { Home } from "./home/Home.js";
import { DialogProvider, type Ticker, TickerProvider } from "./kit/index.js";
import { joinSplitKeys } from "./kit/split-keys.js";
import { MouseHub, MouseParser } from "./mouse.js";
import { createOnboardingDeps, Onboarding, type OnboardingDeps } from "./onboarding/index.js";
import { MouseProvider, ThemeProvider, type UiTheme } from "./ui.js";

export interface AppProps {
  ctx: Ctx;
  store: Store;
  start: Start;
  theme?: UiTheme;
  /** The mouse hub fed by the stream in front of Ink. Without it the app makes its own. */
  mouse?: MouseHub;
  /**
   * Called once when the app ends, with a last line to print, if any. `stopped` says the person
   * stopped the setup in the middle, so the process must not wait for work still in the air.
   */
  onQuit?: (farewell?: string, stopped?: boolean) => void;
  /** Fixed size for tests. Otherwise the terminal's. */
  size?: { columns: number; rows: number };
  /** Replaced in tests. */
  homeDeps?: HomeDeps;
  onboardingDeps?: OnboardingDeps;
  ticker?: Ticker;
  /** Force motion on or off. Without it the environment decides. */
  motion?: boolean;
}

export function App(props: AppProps) {
  return (
    <ThemeProvider {...(props.theme ? { theme: props.theme } : {})}>
      <TickerProvider
        {...(props.ticker ? { ticker: props.ticker } : {})}
        {...(props.motion !== undefined ? { motion: props.motion } : {})}
      >
        <Shell {...props} />
      </TickerProvider>
    </ThemeProvider>
  );
}

function Shell({ ctx, store, start, mouse, onQuit, size, homeDeps, onboardingDeps }: AppProps) {
  const { exit } = useApp();
  const stdinApi = useStdin();
  const { stdin } = stdinApi;
  // A key whose bytes arrive apart (slow link) is joined, not typed as "[B". The emitter is
  // Ink's own, not in its public types.
  const keys = (stdinApi as unknown as { internal_eventEmitter?: EventEmitter })
    .internal_eventEmitter;
  useEffect(() => (keys ? joinSplitKeys(keys) : undefined), [keys]);
  const stdinRef = useRef(stdin);
  stdinRef.current = stdin;
  // Without a hub from outside (tests), read mouse reports from the same stream Ink reads.
  const [hub] = useState(
    () =>
      mouse ??
      new MouseHub({
        inject: (k) => (stdinRef.current as unknown as { write?: (d: string) => void }).write?.(k),
      }),
  );
  useEffect(() => {
    if (mouse) return;
    const parser = new MouseParser();
    const onData = (chunk: string | Buffer): void => {
      for (const e of parser.push(String(chunk)).events) hub.dispatch(e);
    };
    stdin.on("data", onData);
    return () => {
      stdin.removeListener("data", onData);
    };
  }, [mouse, hub, stdin]);

  const [screen, setScreen] = useState<"onboarding" | "home">(
    start === "home" ? "home" : "onboarding",
  );
  const [from, setFrom] = useState<"welcome" | "tools">(start === "welcome" ? "welcome" : "tools");
  const home = useRef<HomeDeps | undefined>(homeDeps);
  const setup = useRef<OnboardingDeps | undefined>(onboardingDeps);

  const homeDepsNow = (): HomeDeps => {
    if (!home.current) home.current = createHomeDeps(ctx);
    return home.current;
  };
  const setupDepsNow = (): OnboardingDeps => {
    if (!setup.current) setup.current = createOnboardingDeps(ctx);
    return setup.current;
  };

  const quit = (farewell?: string, stopped?: boolean): void => {
    onQuit?.(farewell, stopped);
    exit();
  };

  // The onboarding handles its own keys; ctrl+c leaves from there, but while the tools are being
  // set up it first stops the work and says what happened.
  const stopSetup = useRef<(() => Promise<string | undefined>) | undefined>(undefined);
  const stopping = useRef(false);
  useInput(
    (input, key) => {
      if (!(key.ctrl && input === "c")) return;
      const stop = stopSetup.current;
      if (!stop) return quit();
      if (stopping.current) return;
      stopping.current = true;
      void stop().then((line) => {
        if (line === undefined) {
          stopping.current = false;
          quit();
        } else quit(line, true);
      });
    },
    { isActive: screen === "onboarding" },
  );

  return (
    <MouseProvider value={hub}>
      <DialogProvider>
        {screen === "onboarding" ? (
          <Onboarding
            deps={setupDepsNow()}
            start={from}
            stopRef={stopSetup}
            onDone={(result) => {
              if (result === "quit") return quit();
              void store.actions.refreshSetup();
              setScreen("home");
            }}
          />
        ) : (
          <Home
            store={store}
            deps={homeDepsNow()}
            {...(size ? { size } : {})}
            onSetup={() => {
              setFrom("tools");
              setScreen("onboarding");
            }}
            onQuit={quit}
          />
        )}
      </DialogProvider>
    </MouseProvider>
  );
}
