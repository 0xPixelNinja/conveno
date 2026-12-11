/**
 * Key handlers run once per key, and several keys can arrive in one read (a paste, SSH, tmux).
 * React has not re-rendered between them, so a handler that reads state from its closure sees the
 * value from before the first key, and a burst of arrows moves once. These hooks keep the latest
 * value in a ref, written at once, so each key applies to the result of the one before.
 */

import { useCallback, useRef, useState } from "react";

export interface Live<T> {
  /** The latest value, including keys handled since the last render. */
  get(): T;
  /** Set it for the next key at once; a controlled value is reset by the next render. */
  set(next: T): void;
}

/** A controlled value (a prop): `get` is the prop on render, or what `set` wrote since. */
export function useLive<T>(current: T): Live<T> {
  const ref = useRef(current);
  ref.current = current;
  return useRef<Live<T>>({
    get: () => ref.current,
    set: (next) => {
      ref.current = next;
    },
  }).current;
}

/** State whose setter takes effect for the next key before React renders. */
export function useLiveState<T>(
  initial: T | (() => T),
): [T, (next: T | ((prev: T) => T)) => void, () => T] {
  const [value, setValue] = useState(initial);
  const ref = useRef(value);
  const set = useCallback((next: T | ((prev: T) => T)): void => {
    const n = typeof next === "function" ? (next as (p: T) => T)(ref.current) : next;
    ref.current = n;
    setValue(n);
  }, []);
  const get = useCallback(() => ref.current, []);
  return [value, set, get];
}
