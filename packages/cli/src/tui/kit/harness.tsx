/** Shared set-up for the kit's tests and the preview script. Not exported from the kit. */

import { EventEmitter } from "node:events";
import { render } from "ink";
import type { ReactNode } from "react";
import { makeUiTheme, ThemeProvider, type UiTheme } from "../ui.js";
import { type Ticker, TickerProvider } from "./ticker.js";

export function testTheme(opts: { ascii?: boolean; colour?: boolean } = {}): UiTheme {
  return makeUiTheme(opts.colour === false ? { NO_COLOR: "1" } : {}, {
    colourLevel: opts.colour === false ? 0 : 3,
    unicode: !opts.ascii,
  });
}

export function Kit({
  ascii,
  colour,
  ticker,
  motion = false,
  children,
}: {
  ascii?: boolean;
  colour?: boolean;
  ticker?: Ticker;
  /** Motion is off unless a test asks for it. */
  motion?: boolean;
  children: ReactNode;
}) {
  const opts: { ascii?: boolean; colour?: boolean } = {};
  if (ascii !== undefined) opts.ascii = ascii;
  if (colour !== undefined) opts.colour = colour;
  return (
    <ThemeProvider theme={testTheme(opts)}>
      <TickerProvider motion={motion} {...(ticker ? { ticker } : {})}>
        {children}
      </TickerProvider>
    </ThemeProvider>
  );
}

class SizedStdout extends EventEmitter {
  frames: string[] = [];
  isTTY = true;
  constructor(
    public columns: number,
    public rows: number,
  ) {
    super();
  }
  write = (frame: string): boolean => {
    this.frames.push(frame);
    return true;
  };
  lastFrame = (): string | undefined => this.frames.at(-1);
  /** Change the size and tell Ink, like a terminal resize. */
  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.emit("resize");
  }
}

class FakeStdin extends EventEmitter {
  isTTY = true;
  private data: string | null = null;
  write = (data: string): void => {
    this.data = data;
    this.emit("readable");
    this.emit("data", data);
  };
  read = (): string | null => {
    const d = this.data;
    this.data = null;
    return d;
  };
  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
}

/**
 * Render at any terminal size. ink-testing-library always reports 100 columns and no rows; this
 * gives the tree a stdout of `columns` x `rows` and a stdin to type into.
 */
export function renderAt(tree: ReactNode, columns: number, rows = 24) {
  const stdout = new SizedStdout(columns, rows);
  const stdin = new FakeStdin();
  const instance = render(tree, {
    stdout: stdout as never,
    stderr: stdout as never,
    stdin: stdin as never,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  return { ...instance, stdout, stdin, lastFrame: stdout.lastFrame };
}
