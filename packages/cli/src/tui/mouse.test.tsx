import { EventEmitter } from "node:events";
import { Box, type DOMElement, Text } from "ink";
import { render } from "ink-testing-library";
import { createRef, type ReactNode, type RefObject, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { testCtx } from "../test-utils.js";
import {
  createMouseInput,
  DISABLE_SEQ,
  ENABLE_SEQ,
  FilteredStdin,
  getMouseSetting,
  MouseHub,
  MouseParser,
  sgrEvent,
} from "./mouse.js";
import { hubReady, pressUntil } from "./test-helpers.js";
import {
  type ClickInfo,
  MouseProvider,
  ScrollList,
  ScrollView,
  type ScrollViewHandle,
  useClick,
} from "./ui.js";

const press = (x: number, y: number, button: "left" | "right" = "left") =>
  ({ kind: "press", button, x, y, delta: 0, shift: false, alt: false, ctrl: false }) as const;
const wheel = (x: number, y: number, delta: number) =>
  ({ kind: "wheel", button: "left", x, y, delta, shift: false, alt: false, ctrl: false }) as const;

describe("MouseParser", () => {
  it("parses press, release and wheel, one-based to zero-based", () => {
    const p = new MouseParser();
    const r = p.push("\x1b[<0;10;5M\x1b[<0;10;5m\x1b[<64;3;4M\x1b[<65;3;4M\x1b[<2;1;1M");
    expect(r.text).toBe("");
    expect(r.events.map((e) => [e.kind, e.button, e.x, e.y, e.delta])).toEqual([
      ["press", "left", 9, 4, 0],
      ["release", "left", 9, 4, 0],
      ["wheel", "left", 2, 3, -1],
      ["wheel", "left", 2, 3, 1],
      ["press", "right", 0, 0, 0],
    ]);
  });

  it("reads the modifier bits", () => {
    const e = sgrEvent(4 | 8 | 16, 1, 1, "M");
    expect([e.shift, e.alt, e.ctrl]).toEqual([true, true, true]);
    expect(sgrEvent(32, 1, 1, "M").kind).toBe("move");
  });

  it("keeps keys and takes only the mouse reports out of a mixed chunk", () => {
    const p = new MouseParser();
    const r = p.push("a\x1b[<0;2;3Mb\x1b[A\x1b[<65;1;1Mc");
    expect(r.text).toBe("ab\x1b[Ac");
    expect(r.events).toHaveLength(2);
  });

  it("holds a report split across chunks, at every cut", () => {
    const whole = "x\x1b[<0;123;45My";
    for (let cut = 1; cut < whole.length; cut++) {
      const p = new MouseParser();
      const a = p.push(whole.slice(0, cut));
      const b = p.push(whole.slice(cut));
      expect(a.text + b.text).toBe("xy");
      expect(a.events.length + b.events.length).toBe(1);
      expect(p.pending).toBe(false);
    }
  });

  it("gives up a held escape when nothing follows", () => {
    const p = new MouseParser();
    expect(p.push("\x1b").text).toBe("");
    expect(p.pending).toBe(true);
    expect(p.flush()).toBe("\x1b");
    expect(p.pending).toBe(false);
  });

  it("passes other escape sequences through", () => {
    const p = new MouseParser();
    expect(p.push("\x1b[1;5C\x1bOP\x1b[5~").text).toBe("\x1b[1;5C\x1bOP\x1b[5~");
    expect(p.push("\x1bx").text).toBe("\x1bx");
  });

  it("leaves bracketed paste alone, even mouse-looking text in it", () => {
    const p = new MouseParser();
    const paste = "\x1b[200~hello \x1b[<0;1;1M world\x1b[201~";
    const r = p.push(paste);
    expect(r.text).toBe(paste);
    expect(r.events).toHaveLength(0);
    // After it, reports are taken again.
    expect(p.push("\x1b[<0;1;1M").events).toHaveLength(1);
  });

  it("handles paste cut at any point", () => {
    const paste = "\x1b[200~a\x1b[<0;1;1Mb\x1b[201~\x1b[<0;2;2M";
    for (let cut = 1; cut < paste.length; cut++) {
      const p = new MouseParser();
      const a = p.push(paste.slice(0, cut));
      const b = p.push(paste.slice(cut));
      expect(a.text + b.text).toBe("\x1b[200~a\x1b[<0;1;1Mb\x1b[201~");
      expect(a.events.length + b.events.length).toBe(1);
    }
  });
});

describe("FilteredStdin", () => {
  function fake() {
    const real = Object.assign(new EventEmitter(), {
      isTTY: true,
      setEncoding: vi.fn(),
      setRawMode: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      ref: vi.fn(),
      unref: vi.fn(),
    });
    const written: string[] = [];
    const out = { isTTY: true, write: (s: string) => written.push(s) };
    return { real, out, written };
  }

  it("strips mouse reports, passes keys, and frames the reporting with raw mode", async () => {
    const { real, out, written } = fake();
    const hub = new MouseHub();
    const got: string[] = [];
    const s = new FilteredStdin(real as never, out as never, hub);
    s.setEncoding("utf8");
    s.on("data", (d: string) => got.push(String(d)));
    const seen: unknown[] = [];
    hub.register({
      kind: "click",
      el: () => undefined,
      active: () => true,
    });
    hub.onUnhandled((e) => seen.push([e.x, e.y]));
    s.setRawMode(true);
    expect(real.setRawMode).toHaveBeenCalledWith(true);
    expect(written).toEqual([ENABLE_SEQ]);
    real.emit("data", "hi\x1b[<0;4;");
    real.emit("data", "2Mthere");
    await vi.waitFor(() => expect(got.join("")).toBe("hithere"));
    expect(seen).toEqual([[3, 1]]);
    hub.setEnabled(false);
    expect(written.at(-1)).toBe(DISABLE_SEQ);
    hub.setEnabled(true);
    expect(written.at(-1)).toBe(ENABLE_SEQ);
    s.setRawMode(false);
    expect(written.at(-1)).toBe(DISABLE_SEQ);
    s.close();
    expect(written.at(-1)).toBe(DISABLE_SEQ);
    expect(real.listenerCount("data")).toBe(0);
  });

  it("stops reading before raw mode ends, so quitting does not crash the Windows console", () => {
    const { real, out } = fake();
    const s = new FilteredStdin(real as never, out as never, new MouseHub());
    s.setRawMode(true);
    expect(real.resume).toHaveBeenCalled();
    s.setRawMode(false);
    const paused = real.pause.mock.invocationCallOrder[0] as number;
    expect(paused).toBeLessThan(real.setRawMode.mock.invocationCallOrder[1] as number);
  });

  it("flushes a lone Escape after a short wait", async () => {
    const { real, out } = fake();
    const s = new FilteredStdin(real as never, out as never, new MouseHub());
    const got: string[] = [];
    s.on("data", (d: string) => got.push(String(d)));
    real.emit("data", "\x1b");
    await vi.waitFor(() => expect(got.join("")).toBe("\x1b"));
    s.close();
  });
});

function Clickable({
  onClick,
  children,
  isActive,
}: {
  onClick: (e: ClickInfo) => void;
  children: ReactNode;
  isActive?: boolean;
}) {
  const ref = useRef<DOMElement>(null);
  useClick(ref, onClick, isActive === undefined ? undefined : { isActive });
  return <Box ref={ref}>{children}</Box>;
}

function Pad({ hitRef, onClick }: { hitRef?: RefObject<null>; onClick: (e: unknown) => void }) {
  void hitRef;
  return (
    <Box
      flexDirection="column"
      alignItems="flex-start"
      paddingLeft={2}
      paddingTop={1}
      borderStyle="single"
    >
      <Clickable onClick={onClick}>
        <Text>target</Text>
      </Clickable>
    </Box>
  );
}

describe("hit testing", () => {
  it("finds a box inside padding and a border, by screen cell", async () => {
    const hub = new MouseHub();
    const onClick = vi.fn();
    render(
      <MouseProvider value={hub}>
        <Pad onClick={onClick} />
      </MouseProvider>,
    );
    // border 1 + padding 2 = column 3; border 1 + padding 1 = row 2.
    await hubReady(hub, "click", 3, 2);
    hub.dispatch(press(3, 2));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]?.[0]).toMatchObject({ x: 0, y: 0, button: "left", double: false });
    hub.dispatch(press(8, 2));
    expect(onClick.mock.calls[1]?.[0]).toMatchObject({ x: 5 });
    hub.dispatch(press(2, 2));
    hub.dispatch(press(3, 1));
    hub.dispatch(press(9, 2));
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("gives the event to the innermost box", async () => {
    const hub = new MouseHub();
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <MouseProvider value={hub}>
        <Clickable onClick={outer}>
          <Box width={10} height={3}>
            <Clickable onClick={inner}>
              <Text>in</Text>
            </Clickable>
          </Box>
        </Clickable>
      </MouseProvider>,
    );
    await hubReady(hub, "click", 0, 0);
    hub.dispatch(press(0, 0));
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    hub.dispatch(press(5, 1));
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("does not deliver to an inactive target, and passes the press on to the fallback", () => {
    const hub = new MouseHub();
    const onClick = vi.fn();
    const fallback = vi.fn();
    hub.onUnhandled(fallback);
    render(
      <MouseProvider value={hub}>
        <Clickable onClick={onClick} isActive={false}>
          <Text>off</Text>
        </Clickable>
      </MouseProvider>,
    );
    hub.dispatch(press(0, 0));
    expect(onClick).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("ignores everything while off", () => {
    const hub = new MouseHub({ enabled: false });
    const onClick = vi.fn();
    render(
      <MouseProvider value={hub}>
        <Clickable onClick={onClick}>
          <Text>x</Text>
        </Clickable>
      </MouseProvider>,
    );
    hub.dispatch(press(0, 0));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("calls two presses on one cell within 400 ms a double-click", async () => {
    let t = 1000;
    const hub = new MouseHub({ now: () => t });
    const onClick = vi.fn();
    render(
      <MouseProvider value={hub}>
        <Clickable onClick={onClick}>
          <Text>click me</Text>
        </Clickable>
      </MouseProvider>,
    );
    await hubReady(hub, "click", 1, 0);
    hub.dispatch(press(1, 0));
    t += 300;
    hub.dispatch(press(1, 0));
    t += 300;
    hub.dispatch(press(1, 0));
    t += 500;
    hub.dispatch(press(1, 0));
    t += 100;
    hub.dispatch(press(2, 0));
    expect(onClick.mock.calls.map((c) => (c[0] as { double: boolean }).double)).toEqual([
      false,
      true,
      false,
      false,
      false,
    ]);
  });
});

const hubRef = { current: new MouseHub() };

function List({
  onSelect,
  onActivate,
}: {
  onSelect(i: number): void;
  onActivate(i: number): void;
}) {
  return (
    <MouseProvider value={hubRef.current}>
      <Box marginTop={2}>
        <ScrollList
          items={["a", "b", "c", "d"]}
          selected={1}
          height={4}
          keyOf={(x) => x}
          renderItem={(x) => <Text>{x}</Text>}
          onSelect={onSelect}
          onActivate={onActivate}
        />
      </Box>
    </MouseProvider>
  );
}

describe("ScrollList mouse", () => {
  it("selects a row, activates the selected one, and the wheel moves the selection", async () => {
    hubRef.current = new MouseHub();
    const hub = hubRef.current;
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(<List onSelect={onSelect} onActivate={onActivate} />);
    await hubReady(hub, "click", 0, 4);
    await hubReady(hub, "wheel", 0, 3);
    hub.dispatch(press(0, 4)); // row "c"
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(onActivate).not.toHaveBeenCalled();
    hub.dispatch(press(0, 3)); // row "b", the selected one
    expect(onActivate).toHaveBeenCalledWith(1);
    hub.dispatch(wheel(0, 3, 1));
    expect(onSelect).toHaveBeenLastCalledWith(2);
    hub.dispatch(wheel(0, 3, -1));
    expect(onSelect).toHaveBeenLastCalledWith(0);
  });
});

describe("ScrollView", () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);

  function mountView(props: Partial<Parameters<typeof ScrollView>[0]> = {}) {
    const hub = new MouseHub();
    const handle = createRef<ScrollViewHandle>();
    const atBottom = vi.fn();
    const el = (n = 20) => (
      <MouseProvider value={hub}>
        <ScrollView
          lines={lines.slice(0, n)}
          height={5}
          onAtBottomChange={atBottom}
          handleRef={handle}
          {...props}
        />
      </MouseProvider>
    );
    const r = render(el());
    return { ...r, hub, handle, atBottom, el };
  }

  it("starts at the top and scrolls with the wheel", async () => {
    const { lastFrame, hub, atBottom } = mountView();
    expect(lastFrame()).toContain("line 0");
    expect(lastFrame()).not.toContain("line 5");
    await hubReady(hub, "wheel", 0, 1);
    hub.dispatch(wheel(0, 1, 1));
    await vi.waitFor(() => expect(lastFrame()).not.toContain("line 0"));
    expect(lastFrame()).toContain("line 3");
    // The report comes from an effect after the frame, so wait for it.
    await vi.waitFor(() => expect(atBottom).toHaveBeenLastCalledWith(false));
    for (let i = 0; i < 5; i++) hub.dispatch(wheel(0, 1, 1));
    await vi.waitFor(() => expect(lastFrame()).toContain("line 19"));
    await vi.waitFor(() => expect(atBottom).toHaveBeenLastCalledWith(true));
  });

  it("pages and jumps with PgUp, PgDn, Home and End", async () => {
    const { lastFrame, stdin } = mountView();
    await pressUntil(stdin, "\x1b[6~", () => expect(lastFrame()).toContain("line 8"));
    await pressUntil(stdin, "\x1b[F", () => expect(lastFrame()).toContain("line 19"));
    await pressUntil(stdin, "\x1b[5~", () => expect(lastFrame()).toContain("line 11"));
    await pressUntil(stdin, "\x1b[H", () => expect(lastFrame()).toContain("line 0"));
  });

  it("follows new lines at the bottom, stays when scrolled up, and jumps back on request", async () => {
    const { lastFrame, hub, handle, atBottom, rerender } = mountView({ stickToBottom: true });
    expect(lastFrame()).toContain("line 19");
    await hubReady(hub, "wheel", 0, 1);
    hub.dispatch(wheel(0, 1, -1));
    await vi.waitFor(() => expect(lastFrame()).toContain("line 13"));
    await vi.waitFor(() => expect(atBottom).toHaveBeenLastCalledWith(false));
    const more = Array.from({ length: 24 }, (_, i) => `row ${i}`);
    rerender(
      <MouseProvider value={hub}>
        <ScrollView
          lines={more}
          height={5}
          stickToBottom
          onAtBottomChange={atBottom}
          handleRef={handle}
        />
      </MouseProvider>,
    );
    // Scrolled up, so the new lines do not move the view: it still shows what it showed.
    await vi.waitFor(() => expect(lastFrame()).toContain("row 13"));
    expect(lastFrame()).not.toContain("row 23");
    expect(atBottom).toHaveBeenLastCalledWith(false);
    handle.current?.scrollToBottom();
    await vi.waitFor(() => expect(lastFrame()).toContain("row 23"));
    await vi.waitFor(() => expect(atBottom).toHaveBeenLastCalledWith(true));
  });

  it("follows new lines again once a taller view reaches the bottom", async () => {
    const { lastFrame, hub, atBottom, rerender } = mountView({ stickToBottom: true });
    await hubReady(hub, "wheel", 0, 1);
    hub.dispatch(wheel(0, 1, -1));
    await vi.waitFor(() => expect(lastFrame()).not.toContain("line 19"));
    const view = (n: number, height: number) => (
      <MouseProvider value={hub}>
        <ScrollView
          lines={Array.from({ length: n }, (_, i) => `line ${i}`)}
          height={height}
          stickToBottom
          onAtBottomChange={atBottom}
        />
      </MouseProvider>
    );
    // The window grows: everything fits, so the view is at the bottom again.
    rerender(view(20, 25));
    await vi.waitFor(() => expect(lastFrame()).toContain("line 19"));
    await vi.waitFor(() => expect(atBottom).toHaveBeenLastCalledWith(true));
    // New lines arrive, more than were scrolled past: the view follows them.
    rerender(view(40, 25));
    await vi.waitFor(() => expect(lastFrame()).toContain("line 39"));
    // The window shrinks again: still at the newest line, and the wheel scrolls up from there.
    rerender(view(40, 5));
    await vi.waitFor(() => expect(lastFrame()).toContain("line 39"));
    hub.dispatch(wheel(0, 1, -1));
    await vi.waitFor(() => expect(lastFrame()).toContain("line 34"));
    expect(lastFrame()).not.toContain("line 39");
  });

  it("stays at the bottom when new lines arrive and you never left", async () => {
    const { lastFrame, hub, rerender, handle } = mountView({ stickToBottom: true });
    const more = Array.from({ length: 22 }, (_, i) => `row ${i}`);
    rerender(
      <MouseProvider value={hub}>
        <ScrollView lines={more} height={5} stickToBottom handleRef={handle} />
      </MouseProvider>,
    );
    await vi.waitFor(() => expect(lastFrame()).toContain("row 21"));
  });

  it("calls onReachTop when a scroll up lands on or stays at the first line", async () => {
    const onReachTop = vi.fn();
    const hub = new MouseHub();
    const { stdin } = render(
      <MouseProvider value={hub}>
        <ScrollView lines={lines} height={5} stickToBottom onReachTop={onReachTop} />
      </MouseProvider>,
    );
    await hubReady(hub, "wheel", 0, 1);
    hub.dispatch(wheel(0, 1, -1));
    expect(onReachTop).not.toHaveBeenCalled();
    for (let i = 0; i < 4; i++) hub.dispatch(wheel(0, 1, -1));
    await vi.waitFor(() => expect(onReachTop).toHaveBeenCalledTimes(1));
    hub.dispatch(wheel(0, 1, -1));
    await vi.waitFor(() => expect(onReachTop).toHaveBeenCalledTimes(2));
    // Home at the top counts too. Key handlers attach after the frame, so retry until it lands.
    await pressUntil(stdin, "\x1b[H", () => expect(onReachTop).toHaveBeenCalledTimes(3));
  });

  it("scrollBy keeps a line in place after lines are added above", async () => {
    const hub = new MouseHub();
    const handle = createRef<ScrollViewHandle>();
    const mk = (n: number) => Array.from({ length: n }, (_, i) => `n${i}`);
    const { lastFrame, rerender } = render(
      <MouseProvider value={hub}>
        <ScrollView lines={mk(20)} height={5} handleRef={handle} />
      </MouseProvider>,
    );
    handle.current?.scrollBy(0);
    await vi.waitFor(() => expect(lastFrame()).toContain("n0"));
    rerender(
      <MouseProvider value={hub}>
        <ScrollView lines={mk(30)} height={5} handleRef={handle} />
      </MouseProvider>,
    );
    handle.current?.scrollBy(10);
    await vi.waitFor(() => expect(lastFrame()).toContain("n10"));
    expect(lastFrame()).not.toContain("n9\n");
  });
});

describe("mouse setting", () => {
  it("is on by default, saved as appMouse, and CONVENO_MOUSE=0 wins", async () => {
    const ctx = await testCtx();
    expect(getMouseSetting(ctx)).toBe(true);
    // The app saves the choice through the hub that `createMouseInput` builds.
    const { hub } = createMouseInput(ctx);
    hub.setEnabled(false, true);
    expect(getMouseSetting(ctx)).toBe(false);
    hub.setEnabled(true, true);
    expect(getMouseSetting(ctx)).toBe(true);
    expect(getMouseSetting({ ...ctx, env: { CONVENO_MOUSE: "0" } })).toBe(false);
  });

  it("applies live through the hub and saves with persist", () => {
    const persist = vi.fn();
    const hub = new MouseHub({ persist });
    const seen = vi.fn();
    hub.subscribe(seen);
    hub.setEnabled(false, true);
    expect(hub.enabled).toBe(false);
    expect(persist).toHaveBeenCalledWith(false);
    expect(seen).toHaveBeenCalled();
    expect(new MouseHub({ forcedOff: true }).enabled).toBe(false);
    expect(new MouseHub({ available: false }).enabled).toBe(false);
  });
});
