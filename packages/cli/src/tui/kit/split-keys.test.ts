import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESCAPE_WAIT_MS, joinSplitKeys, PARTIAL_WAIT_MS } from "./split-keys.js";

const ESC = "\u001b";

let emitter: EventEmitter;
let seen: string[];
let undo: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  emitter = new EventEmitter();
  seen = [];
  emitter.on("input", (d: string) => seen.push(d));
  undo = joinSplitKeys(emitter);
});
afterEach(() => {
  undo();
  vi.useRealTimers();
});

describe("joinSplitKeys", () => {
  it("passes ordinary keys straight through", () => {
    emitter.emit("input", "a");
    emitter.emit("input", `${ESC}[B`);
    expect(seen).toEqual(["a", `${ESC}[B`]);
  });

  it("joins a flushed ESC [ with the B that comes later", () => {
    emitter.emit("input", `${ESC}[`);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(100);
    emitter.emit("input", "B");
    expect(seen).toEqual([`${ESC}[B`]);
  });

  it("joins a lone escape with a [B that follows", () => {
    emitter.emit("input", ESC);
    emitter.emit("input", "[B");
    expect(seen).toEqual([`${ESC}[B`]);
  });

  it("joins a sequence with a number, one byte at a time", () => {
    emitter.emit("input", `${ESC}[`);
    emitter.emit("input", "3");
    emitter.emit("input", "~");
    expect(seen).toEqual([`${ESC}[3~`]);
  });

  it("still delivers a lone escape, after a short wait", () => {
    emitter.emit("input", ESC);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(ESCAPE_WAIT_MS);
    expect(seen).toEqual([ESC]);
  });

  it("delivers an escape and then the next key when it is not a sequence", () => {
    emitter.emit("input", ESC);
    emitter.emit("input", "x");
    expect(seen).toEqual([ESC, "x"]);
  });

  it("gives up on a sequence that never finishes", () => {
    emitter.emit("input", `${ESC}[`);
    vi.advanceTimersByTime(PARTIAL_WAIT_MS);
    expect(seen).toEqual([`${ESC}[`]);
  });

  it("puts the emitter back", () => {
    undo();
    emitter.emit("input", ESC);
    expect(seen).toEqual([ESC]);
    undo = joinSplitKeys(emitter);
  });
});
