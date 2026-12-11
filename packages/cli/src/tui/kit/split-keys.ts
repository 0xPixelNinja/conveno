/**
 * Arrow and other special keys arrive as an escape sequence (`ESC [ B`). On a slow link the bytes
 * can come apart. Ink waits 20 ms for the rest and then gives up, so a late `[B` would be typed
 * into a text line as "[B". This holds a lone escape, or the start of a sequence, a little longer
 * and joins it with the rest when it comes. Nothing else is touched.
 */
import type { EventEmitter } from "node:events";

const ESC = "\u001b";
/** How long a lone Escape waits for a `[` or `O` to follow, on top of Ink's own wait. */
export const ESCAPE_WAIT_MS = 60;
/** How long the start of a sequence waits for its end. */
export const PARTIAL_WAIT_MS = 400;

// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is the point
const COMPLETE = /^\u001b(?:\[\[?[0-9;?<>]*[A-Za-z~]|O[0-9;]*[A-Za-z])$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is the point
const PARTIAL = /^\u001b(?:\[\[?[0-9;?<>]*|O[0-9;]*)$/;

/**
 * Patch the emitter Ink sends keys through. Returns a function that undoes it. Only `input`
 * events carrying text are looked at.
 */
export function joinSplitKeys(emitter: EventEmitter): () => void {
  const original = emitter.emit.bind(emitter);
  let held: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = (): void => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const release = (): void => {
    stop();
    const out = held;
    held = undefined;
    if (out !== undefined) original("input", out);
  };
  const hold = (text: string, ms: number): void => {
    stop();
    held = text;
    timer = setTimeout(release, ms);
    timer.unref?.();
  };

  emitter.emit = (event: string | symbol, ...args: unknown[]): boolean => {
    const data = args[0];
    if (event !== "input" || typeof data !== "string") return original(event, ...args);
    if (held !== undefined) {
      stop();
      const candidate = held === ESC ? (/^[[O]/.test(data) ? ESC + data : "") : held + data;
      if (COMPLETE.test(candidate)) {
        held = undefined;
        return original("input", candidate);
      }
      if (candidate !== "" && PARTIAL.test(candidate)) {
        hold(candidate, PARTIAL_WAIT_MS);
        return true;
      }
      // Not the rest of a key after all: let go of what was held, then take this as it is.
      release();
      return original("input", data);
    }
    if (data === ESC) {
      hold(data, ESCAPE_WAIT_MS);
      return true;
    }
    if (PARTIAL.test(data)) {
      hold(data, PARTIAL_WAIT_MS);
      return true;
    }
    return original("input", data);
  };

  return () => {
    release();
    emitter.emit = original;
  };
}
