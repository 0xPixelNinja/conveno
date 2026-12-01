/**
 * One shared clock for every animation in the kit. A ticker is a tiny store (`get`, `subscribe`).
 * The real one fires every 80 ms and only runs while something listens. Tests pass a manual one
 * and call `step()`. With motion off, `useTick` returns `FINAL_TICK` so every animation shows its
 * last frame and nothing re-renders.
 */

import { createContext, type ReactNode, useContext, useRef, useSyncExternalStore } from "react";
import { useTheme } from "../ui.js";

export const TICK_MS = 80;
/** What `useTick` returns when motion is off. Animations clamp to their own last frame. */
export const FINAL_TICK = 1_000_000_000;

export interface Ticker {
  get(): number;
  subscribe(fn: () => void): () => void;
}

export interface ManualTicker extends Ticker {
  /** Move the clock forward by `n` ticks (default 1) and tell every listener. */
  step(n?: number): void;
}

/** The real clock: one interval shared by everything, started by the first listener. */
export function createIntervalTicker(ms: number = TICK_MS): Ticker {
  let n = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const subs = new Set<() => void>();
  return {
    get: () => n,
    subscribe(fn) {
      subs.add(fn);
      if (!timer) {
        timer = setInterval(() => {
          n++;
          for (const s of [...subs]) s();
        }, ms);
        timer.unref?.();
      }
      return () => {
        subs.delete(fn);
        if (subs.size === 0 && timer) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
  };
}

/** A clock that only moves when the test says so. */
export function createManualTicker(start = 0): ManualTicker {
  let n = start;
  const subs = new Set<() => void>();
  return {
    get: () => n,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    step(by = 1) {
      n += by;
      for (const s of [...subs]) s();
    },
  };
}

/** Motion is off for `CONVENO_REDUCED_MOTION=1`, `NO_COLOR`, no colour, or no TTY. */
export function motionAllowed(
  env: Readonly<Record<string, string | undefined>>,
  colour: boolean,
  isTTY: boolean,
): boolean {
  if (env.CONVENO_REDUCED_MOTION === "1") return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  return colour && isTTY;
}

interface TickerValue {
  ticker: Ticker;
  motion: boolean;
}

const OFF: Ticker = { get: () => FINAL_TICK, subscribe: () => () => undefined };
const TickerContext = createContext<TickerValue>({ ticker: OFF, motion: false });

/** The shared interval clock, made once. Nothing runs until a component listens. */
let shared: Ticker | undefined;

export interface TickerProviderProps {
  /** Tests pass a manual ticker. Without one the shared 80 ms clock is used. */
  ticker?: Ticker;
  /** Force motion on or off. Without it the environment and the theme decide. */
  motion?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  children: ReactNode;
}

export function TickerProvider({ ticker, motion, env, children }: TickerProviderProps) {
  const { colour } = useTheme();
  const on = motion ?? motionAllowed(env ?? process.env, colour, Boolean(process.stdout.isTTY));
  shared ??= createIntervalTicker();
  const live = ticker ?? shared;
  const value = useRef<TickerValue>({ ticker: OFF, motion: false });
  const next = on ? live : OFF;
  if (value.current.ticker !== next || value.current.motion !== on) {
    value.current = { ticker: next, motion: on };
  }
  return <TickerContext.Provider value={value.current}>{children}</TickerContext.Provider>;
}

/** The current tick, or `FINAL_TICK` when motion is off. */
export function useTick(): number {
  const { ticker } = useContext(TickerContext);
  return useSyncExternalStore(ticker.subscribe, ticker.get, ticker.get);
}

/** False when motion is off: show the last frame and start no timers. */
export function useMotion(): boolean {
  return useContext(TickerContext).motion;
}

/** Ticks since this component first rendered. `FINAL_TICK` when motion is off. */
export function useElapsed(): number {
  const tick = useTick();
  const start = useRef<number>(tick);
  return tick >= FINAL_TICK ? FINAL_TICK : tick - start.current;
}
