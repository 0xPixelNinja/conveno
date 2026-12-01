/** Shared set-up for the kit's tests and the preview script. Not exported from the kit. */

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
