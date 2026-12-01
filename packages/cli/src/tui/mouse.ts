/**
 * Mouse support for the app, with no React in it: an SGR mouse parser, a stream that sits between
 * the real stdin and Ink and strips mouse reports out of the bytes, and a hub that hit-tests
 * registered boxes. `ui.tsx` wraps the hub in hooks.
 */
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { dataPaths, type Settings, writeSettings } from "@conveno/core";
import type { DOMElement } from "ink";
import type { Ctx } from "../ctx.js";

/* ---------- events ---------- */

export type MouseButton = "left" | "middle" | "right";

export interface MouseEvent {
  kind: "press" | "release" | "wheel" | "move";
  button: MouseButton;
  /** Zero-based column and row on the screen. */
  x: number;
  y: number;
  /** -1 up, +1 down. Only for wheel. */
  delta: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

export interface ClickInfo {
  /** Relative to the box that was clicked. */
  x: number;
  y: number;
  button: MouseButton;
  double: boolean;
  shift: boolean;
}

/* ---------- parser ---------- */

const ESC = "\x1b";
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal reports start with ESC.
const SGR = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal reports start with ESC.
const SGR_PREFIX = /^\x1b(?:\[(?:<[0-9;]*)?)?$/;

/** Turn the numbers of an SGR report into an event. */
export function sgrEvent(b: number, x: number, y: number, final: string): MouseEvent {
  const wheel = (b & 64) !== 0;
  const motion = (b & 32) !== 0;
  const low = b & 3;
  const button: MouseButton = wheel ? "left" : low === 1 ? "middle" : low === 2 ? "right" : "left";
  return {
    kind: wheel ? "wheel" : motion ? "move" : final === "m" ? "release" : "press",
    button,
    x: Math.max(0, x - 1),
    y: Math.max(0, y - 1),
    delta: wheel ? ((b & 1) === 0 ? -1 : 1) : 0,
    shift: (b & 4) !== 0,
    alt: (b & 8) !== 0,
    ctrl: (b & 16) !== 0,
  };
}

/**
 * Takes the bytes the terminal sends and splits them into the text Ink should see and mouse
 * events. A report cut by a chunk boundary is held until the rest arrives (`flush` gives it up
 * when nothing follows). Bracketed paste passes through as it is, mouse-looking text included.
 */
export class MouseParser {
  private held = "";
  private inPaste = false;

  push(chunk: string): { text: string; events: MouseEvent[] } {
    const s = this.held + chunk;
    this.held = "";
    const events: MouseEvent[] = [];
    let text = "";
    let i = 0;
    while (i < s.length) {
      if (this.inPaste) {
        const end = s.indexOf(PASTE_END, i);
        if (end >= 0) {
          text += s.slice(i, end + PASTE_END.length);
          i = end + PASTE_END.length;
          this.inPaste = false;
          continue;
        }
        // Keep back a possible start of the end marker.
        let keep = 0;
        for (let n = Math.min(PASTE_END.length - 1, s.length - i); n > 0; n--) {
          if (PASTE_END.startsWith(s.slice(s.length - n))) {
            keep = n;
            break;
          }
        }
        text += s.slice(i, s.length - keep);
        this.held = s.slice(s.length - keep);
        break;
      }
      const esc = s.indexOf(ESC, i);
      if (esc < 0) {
        text += s.slice(i);
        break;
      }
      text += s.slice(i, esc);
      const rest = s.slice(esc);
      const m = SGR.exec(rest);
      if (m) {
        events.push(sgrEvent(Number(m[1]), Number(m[2]), Number(m[3]), m[4] as string));
        i = esc + m[0].length;
        continue;
      }
      if (rest.startsWith(PASTE_START)) {
        text += PASTE_START;
        this.inPaste = true;
        i = esc + PASTE_START.length;
        continue;
      }
      if (SGR_PREFIX.test(rest) || (rest.length < PASTE_START.length && isPasteStartPrefix(rest))) {
        this.held = rest;
        break;
      }
      text += ESC;
      i = esc + 1;
    }
    return { text, events };
  }

  /** Whether bytes are being held back. */
  get pending(): boolean {
    return this.held !== "";
  }

  /** Give up what is held: it was not a mouse report after all. */
  flush(): string {
    const h = this.held;
    this.held = "";
    return h;
  }
}

function isPasteStartPrefix(s: string): boolean {
  return PASTE_START.startsWith(s);
}

/* ---------- hub ---------- */

export interface MouseTarget {
  kind: "click" | "wheel";
  el(): DOMElement | null | undefined;
  /** Whether this target takes events right now. */
  active(): boolean;
  click?(e: ClickInfo): void;
  wheel?(delta: number): void;
}

/** Position of a box on the screen, in cells. Zero size when it is not laid out or hidden. */
export function boxRect(node: DOMElement): { x: number; y: number; w: number; h: number } {
  const own = node.yogaNode;
  if (!own) return { x: 0, y: 0, w: 0, h: 0 };
  let x = own.getComputedLeft();
  let y = own.getComputedTop();
  for (let p = node.parentNode; p; p = p.parentNode) {
    if (p.yogaNode) {
      x += p.yogaNode.getComputedLeft();
      y += p.yogaNode.getComputedTop();
    }
  }
  return { x, y, w: own.getComputedWidth(), h: own.getComputedHeight() };
}

function depthOf(node: DOMElement): number {
  let d = 0;
  for (let p = node.parentNode; p; p = p.parentNode) d++;
  return d;
}

export const DOUBLE_CLICK_MS = 400;

export const ENABLE_SEQ = "\x1b[?1000h\x1b[?1006h";
export const DISABLE_SEQ = "\x1b[?1006l\x1b[?1002l\x1b[?1000l";

export interface MouseHubOptions {
  /** Whether reporting is wanted at the start. */
  enabled?: boolean;
  /** False when there is no terminal to take mouse reports from. */
  available?: boolean;
  /** Send keys to the app as if typed. */
  inject?: (keys: string) => void;
  /** Keep the choice (called by `setEnabled` with `persist: true`). */
  persist?: (on: boolean) => void;
  /** The setting is forced off from outside (`CONVENO_MOUSE=0`). */
  forcedOff?: boolean;
  /** Tell the user once how to select text. */
  showHint?: boolean;
  markHintShown?: () => void;
  now?: () => number;
}

/** Hit testing and dispatch. One per running app. */
export class MouseHub {
  private targets: MouseTarget[] = [];
  private listeners = new Set<() => void>();
  private fallbacks = new Set<(e: MouseEvent) => void>();
  private last: { x: number; y: number; t: number } | undefined;
  private on: boolean;
  private reporter: ((on: boolean) => void) | undefined;
  readonly available: boolean;
  readonly forcedOff: boolean;
  readonly showHint: boolean;
  private inject: (keys: string) => void;
  private persist: ((on: boolean) => void) | undefined;
  private markHint: (() => void) | undefined;
  private now: () => number;

  constructor(opts: MouseHubOptions = {}) {
    this.available = opts.available ?? true;
    this.forcedOff = opts.forcedOff ?? false;
    this.on = this.available && !this.forcedOff && (opts.enabled ?? true);
    this.showHint = (opts.showHint ?? false) && this.on;
    this.inject = opts.inject ?? (() => undefined);
    this.persist = opts.persist;
    this.markHint = opts.markHintShown;
    this.now = opts.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.on;
  }

  /** Switch the mouse on or off at once; with `persist` the choice is also kept. */
  setEnabled(on: boolean, persist = false): void {
    if (persist) this.persist?.(on);
    const next = on && this.available && !this.forcedOff;
    if (next === this.on) return;
    this.on = next;
    this.last = undefined;
    this.reporter?.(next);
    for (const l of this.listeners) l();
  }

  /** Called by the stream that sends the enable and disable sequences. */
  attachReporter(fn: ((on: boolean) => void) | undefined): void {
    this.reporter = fn;
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getEnabled = (): boolean => this.on;

  hintShown(): void {
    this.markHint?.();
  }

  /** Type keys into the app, as if pressed. */
  press(keys: string): void {
    this.inject(keys);
  }

  register(t: MouseTarget): () => void {
    this.targets.push(t);
    return () => {
      this.targets = this.targets.filter((x) => x !== t);
    };
  }

  /** Called with a press that no box took. */
  onUnhandled(fn: (e: MouseEvent) => void): () => void {
    this.fallbacks.add(fn);
    return () => this.fallbacks.delete(fn);
  }

  /** The innermost active target of a kind under a cell. */
  hit(
    kind: "click" | "wheel",
    x: number,
    y: number,
  ): { t: MouseTarget; rx: number; ry: number } | undefined {
    let best: { t: MouseTarget; rx: number; ry: number; depth: number } | undefined;
    for (const t of this.targets) {
      if (t.kind !== kind || !t.active()) continue;
      const el = t.el();
      if (!el) continue;
      const r = boxRect(el);
      if (r.w <= 0 || r.h <= 0) continue;
      if (x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h) continue;
      const depth = depthOf(el);
      if (!best || depth >= best.depth) best = { t, rx: x - r.x, ry: y - r.y, depth };
    }
    return best;
  }

  /** Handle one mouse event from the terminal. */
  dispatch(e: MouseEvent): void {
    if (!this.on) return;
    if (e.kind === "wheel") {
      this.hit("wheel", e.x, e.y)?.t.wheel?.(e.delta);
      return;
    }
    if (e.kind !== "press") return;
    let double = false;
    if (e.button === "left") {
      const t = this.now();
      double =
        this.last !== undefined &&
        this.last.x === e.x &&
        this.last.y === e.y &&
        t - this.last.t <= DOUBLE_CLICK_MS;
      this.last = double ? undefined : { x: e.x, y: e.y, t };
    }
    const h = this.hit("click", e.x, e.y);
    if (h) {
      h.t.click?.({ x: h.rx, y: h.ry, button: e.button, double, shift: e.shift });
      return;
    }
    for (const f of this.fallbacks) f(e);
  }
}

/* ---------- the stream between stdin and Ink ---------- */

type RealStdin = NodeJS.ReadStream & { setRawMode?: (on: boolean) => unknown };

const HOLD_MS = 15;

/** The stream Ink reads. Looks like the terminal's stdin, without the mouse reports. */
export class FilteredStdin extends Readable {
  isTTY = true;
  isRaw = false;
  private parser = new MouseParser();
  private timer: NodeJS.Timeout | undefined;
  private reporting = false;
  private raw = false;
  private shut = false;
  private onData = (chunk: string | Buffer): void => {
    const { text, events } = this.parser.push(
      typeof chunk === "string" ? chunk : chunk.toString("utf8"),
    );
    for (const e of events) this.hub.dispatch(e);
    if (text) this.push(text);
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.parser.pending) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const rest = this.parser.flush();
        if (rest) this.push(rest);
      }, HOLD_MS);
    }
  };

  constructor(
    private real: RealStdin,
    private out: NodeJS.WriteStream,
    private hub: MouseHub,
  ) {
    super();
    real.setEncoding("utf8");
    real.on("data", this.onData);
    hub.attachReporter((on) => this.report(on));
  }

  override _read(): void {
    // Data is pushed from the real stdin.
  }

  setRawMode(on: boolean): this {
    this.real.setRawMode?.(on);
    this.raw = on;
    this.isRaw = on;
    this.report(on && this.hub.enabled);
    return this;
  }

  ref(): this {
    (this.real as { ref?: () => void }).ref?.();
    return this;
  }

  unref(): this {
    (this.real as { unref?: () => void }).unref?.();
    return this;
  }

  /** Put keys in front of Ink as if typed. */
  inject(keys: string): void {
    this.push(keys);
  }

  private report(on: boolean): void {
    const want = on && this.raw && !this.shut;
    if (want === this.reporting) return;
    this.reporting = want;
    try {
      this.out.write(want ? ENABLE_SEQ : DISABLE_SEQ);
    } catch {
      // The terminal is gone.
    }
  }

  /** Stop reading and make sure the terminal is out of mouse mode. */
  close(): void {
    if (this.shut) return;
    this.shut = true;
    if (this.timer) clearTimeout(this.timer);
    this.real.removeListener("data", this.onData);
    this.hub.attachReporter(undefined);
    try {
      this.real.pause();
    } catch {
      // Nothing to pause.
    }
    this.out.write(DISABLE_SEQ);
    this.reporting = false;
  }
}

export interface MouseInput {
  /** Pass this to Ink as `stdin`. */
  stdin: NodeJS.ReadStream;
  hub: MouseHub;
  /** Give the terminal back. Safe to call more than once. */
  dispose(): void;
}

/**
 * Put the mouse filter between the real stdin and Ink. Reporting is switched on when Ink turns raw
 * mode on and off again on every way out: dispose, process exit (which also covers an uncaught
 * error), SIGTERM and SIGHUP.
 */
export function createMouseInput(
  ctx: Ctx,
  real: NodeJS.ReadStream = process.stdin,
  out: NodeJS.WriteStream = process.stdout,
): MouseInput {
  const usable =
    real.isTTY === true &&
    out.isTTY === true &&
    typeof (real as RealStdin).setRawMode === "function";
  const forcedOff = mouseForcedOff(ctx);
  const hint = usable && getMouseSetting(ctx) && !hintWasShown(ctx);
  let stream: FilteredStdin | undefined;
  const hub = new MouseHub({
    available: usable,
    forcedOff,
    enabled: getMouseSetting(ctx),
    showHint: hint,
    inject: (k) => stream?.inject(k),
    persist: (on) => saveSetting(ctx, { appMouse: on }),
    markHintShown: () => saveSetting(ctx, { appMouseHintShown: true }),
  });
  setActiveHub(hub);
  if (!usable) return { stdin: real, hub, dispose: () => setActiveHub(undefined) };
  stream = new FilteredStdin(real as RealStdin, out, hub);
  const restore = (): void => {
    try {
      out.write(DISABLE_SEQ);
    } catch {
      // The terminal is gone.
    }
  };
  const onTerm = (sig: NodeJS.Signals): void => {
    restore();
    process.removeListener("SIGTERM", onTerm);
    process.removeListener("SIGHUP", onTerm);
    process.kill(process.pid, sig);
  };
  process.on("exit", restore);
  process.on("SIGTERM", onTerm);
  process.on("SIGHUP", onTerm);
  let done = false;
  return {
    stdin: stream as unknown as NodeJS.ReadStream,
    hub,
    dispose() {
      if (done) return;
      done = true;
      stream?.close();
      process.removeListener("exit", restore);
      process.removeListener("SIGTERM", onTerm);
      process.removeListener("SIGHUP", onTerm);
      setActiveHub(undefined);
    },
  };
}

/* ---------- setting ---------- */

let active: MouseHub | undefined;
function setActiveHub(h: MouseHub | undefined): void {
  active = h;
}

function settingsFile(ctx: Pick<Ctx, "platform" | "dataDir">): string {
  return dataPaths(ctx.platform, ctx.dataDir).settings;
}

function readRaw(ctx: Pick<Ctx, "platform" | "dataDir">): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(readFileSync(settingsFile(ctx), "utf8"));
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function saveSetting(ctx: Pick<Ctx, "platform" | "dataDir">, patch: Record<string, unknown>): void {
  try {
    writeSettings(settingsFile(ctx), patch as Settings);
  } catch {
    // A settings file we cannot write must not stop the app.
  }
}

function hintWasShown(ctx: Pick<Ctx, "platform" | "dataDir">): boolean {
  return readRaw(ctx).appMouseHintShown === true;
}

/** `CONVENO_MOUSE=0` (or `off`, `false`) switches the mouse off whatever was saved. */
export function mouseForcedOff(ctx: Pick<Ctx, "env">): boolean {
  const v = ctx.env.CONVENO_MOUSE?.trim().toLowerCase();
  return v === "0" || v === "off" || v === "false" || v === "no";
}

/** Whether the mouse should be on: on unless forced off or saved as off (`appMouse: false`). */
export function getMouseSetting(ctx: Pick<Ctx, "env" | "platform" | "dataDir">): boolean {
  if (mouseForcedOff(ctx)) return false;
  return readRaw(ctx).appMouse !== false;
}

/** Save the choice and, when the app is running, apply it at once. */
export function setMouseSetting(ctx: Pick<Ctx, "env" | "platform" | "dataDir">, on: boolean): void {
  saveSetting(ctx, { appMouse: on });
  active?.setEnabled(on);
}
