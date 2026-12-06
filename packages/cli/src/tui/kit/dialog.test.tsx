import { Box, Text } from "ink";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MouseHub } from "../mouse.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { MouseProvider, makeUiTheme, type UiTheme } from "../ui.js";
import {
  DialogConfirm,
  DialogPrompt,
  DialogProvider,
  DialogSelect,
  dialogBox,
  dimTheme,
  useDialog,
} from "./dialog.js";
import { Kit, renderAt, testTheme } from "./harness.js";
import { useKeys } from "./layer.js";
import { cellWidth } from "./text.js";
import { strong } from "./util.js";

const ESC = "\u001b";
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const LEFT = "\u001b[D";
const SHIFT_TAB = "\u001b[Z";
const press = (x: number, y: number) =>
  ({
    kind: "press",
    button: "left",
    x,
    y,
    delta: 0,
    shift: false,
    alt: false,
    ctrl: false,
  }) as const;

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

/** A screen that counts `a` presses and opens dialogs with `o`. */
function Screen({ width, rows, onA }: { width: number; rows: number; onA?: () => void }) {
  const dialog = useDialog();
  const [n, setN] = useState(0);
  useKeys((input) => {
    if (input === "a") {
      setN((x) => x + 1);
      onA?.();
    }
    if (input === "o") dialog.push(<Inner />, { title: "First" });
  });
  return (
    <Box flexDirection="column" width={width}>
      <Text>{`screen a=${n}`}</Text>
      {Array.from({ length: rows - 1 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: filler rows
        <Text key={i}>{"·".repeat(width)}</Text>
      ))}
    </Box>
  );
}

function Inner() {
  const dialog = useDialog();
  useKeys((input) => {
    if (input === "p") dialog.push(<Text>second dialog</Text>, { title: "Second" });
  });
  return <Text>first dialog</Text>;
}

/** A theme for a colour level, as `makeUiTheme` builds it for a terminal. */
const level = (l: 1 | 2 | 3): UiTheme => makeUiTheme({}, { colourLevel: l, unicode: true });

function mount(columns: number, rows: number, hub?: MouseHub, onA?: () => void) {
  const tree = (
    <Kit colour={false}>
      <DialogProvider>
        <Screen width={columns} rows={rows} {...(onA ? { onA } : {})} />
      </DialogProvider>
    </Kit>
  );
  const r = renderAt(hub ? <MouseProvider value={hub}>{tree}</MouseProvider> : tree, columns, rows);
  mounted.push(r);
  return r;
}

describe("dialog stack", () => {
  it("pushes, opens one from another, and Esc pops the top one", async () => {
    const r = mount(100, 20);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
    await pressUntil(r.stdin, "p", () => expect(r.lastFrame()).toContain("second dialog"));
    expect(r.lastFrame()).toContain("Second");
    await pressUntil(r.stdin, ESC, () => expect(r.lastFrame()).not.toContain("second dialog"));
    expect(r.lastFrame()).toContain("first dialog");
    await pressUntil(r.stdin, ESC, () => expect(r.lastFrame()).not.toContain("first dialog"));
  });

  it("sends keys only to the top dialog", async () => {
    const onA = vi.fn();
    const r = mount(100, 20, undefined, onA);
    await flush();
    await pressUntil(r.stdin, "a", () => expect(r.lastFrame()).toContain("screen a=1"));
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
    r.stdin.write("a");
    // The first dialog takes "p"; the screen under it must not see "o" or "a".
    await pressUntil(r.stdin, "p", () => expect(r.lastFrame()).toContain("second dialog"));
    await flush();
    expect(onA).toHaveBeenCalledTimes(1);
    expect(r.lastFrame()).toContain("screen a=1");
  });

  it("closes the top dialog on a click outside, not inside", async () => {
    const hub = new MouseHub();
    const r = mount(100, 20, hub);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
    const box = dialogBox(100, 20);
    await hubReady(hub, "click", box.left + 2, box.top + 1);
    hub.dispatch(press(box.left + 2, box.top + 1));
    await flush();
    expect(r.lastFrame()).toContain("first dialog");
    hub.dispatch(press(1, 18));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("first dialog"));
  });

  it("keeps the screen visible around the dialog and sizes it by width", async () => {
    for (const [cols, rows] of [
      [50, 16],
      [100, 30],
      [200, 40],
    ] as const) {
      const r = mount(cols, rows);
      await flush();
      await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
      const ls = (r.lastFrame() ?? "").split("\n");
      const box = dialogBox(cols, rows);
      const top = ls[box.top] as string;
      expect(top.indexOf("╭─ First")).toBe(box.left);
      if (box.full) {
        expect(box.width).toBe(cols);
        expect(ls[0]).toMatch(/^╭─ First/);
      } else {
        expect(ls[0]).toContain("screen a=0");
        expect(top.startsWith("·")).toBe(true);
        expect(top.endsWith("·")).toBe(true);
        expect(cellWidth(top)).toBe(cols);
        // The dialog's own rows are blank where the screen was: no dots inside it.
        const inside = (ls[box.top + 1] as string).slice(box.left + 1, box.left + box.width - 1);
        expect(inside).not.toContain("·");
      }
      r.unmount();
    }
  });

  it("dims the theme of the screen under a dialog: very faint on a backdrop with 256 colours", () => {
    const t = testTheme();
    const d = dimTheme(t);
    // One faint colour for all text, between the backdrop and the rule colour, and no bold.
    expect(d.c.ink).toBe("#1A2432");
    expect(d.c.quiet).toBe(d.c.ink);
    expect(d.c.entry).toBe(d.c.ink);
    expect(d.c.rule).toBe(d.c.ink);
    expect(d.c.fill).toBe(t.c.sunken);
    expect(d.c.select).toBeUndefined();
    expect(d.bold).toBe(false);
    expect(strong(d)).toEqual({});
    expect(strong(t)).toEqual({ bold: true });
    // 16 colours: bright black (SGR 90), nothing painted.
    const sixteen = level(1);
    const d16 = dimTheme(sixteen);
    expect(sixteen.c.shadow).toBeUndefined();
    expect(d16.c.ink).toBe("gray");
    expect(d16.c.quiet).toBe("gray");
    expect(d16.c.fill).toBeUndefined();
    expect(level(2).c.shadow).toBeDefined();
    const plain = testTheme({ colour: false });
    expect(dimTheme(plain)).toBe(plain);
  });

  it("draws only the top dialog, and the one under it again when it closes", async () => {
    const r = mount(100, 24);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
    await pressUntil(r.stdin, "p", () => expect(r.lastFrame()).toContain("second dialog"));
    expect(r.lastFrame()).not.toContain("first dialog");
    expect(r.lastFrame()).not.toContain("First");
    await pressUntil(r.stdin, ESC, () => expect(r.lastFrame()).toContain("first dialog"));
    expect(r.lastFrame()).not.toContain("second dialog");
  });
});

function Opener({ open }: { open: (d: ReturnType<typeof useDialog>) => void }) {
  const dialog = useDialog();
  useKeys((input) => {
    if (input === "o") open(dialog);
  });
  return <Text>screen</Text>;
}

function mountOpener(open: (d: ReturnType<typeof useDialog>) => void, hub?: MouseHub) {
  const tree = (
    <Kit colour={false}>
      <DialogProvider>
        <Opener open={open} />
      </DialogProvider>
    </Kit>
  );
  const r = renderAt(hub ? <MouseProvider value={hub}>{tree}</MouseProvider> : tree, 100, 24);
  mounted.push(r);
  return r;
}

/** Position of `text` in the frame. */
function find(frame: string | undefined, text: string): { x: number; y: number } {
  const ls = (frame ?? "").split("\n");
  const y = ls.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen:\n${frame}`);
  return { x: (ls[y] as string).indexOf(text), y };
}

const tools = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex", hint: "needs an update" },
  { id: "opencode", label: "OpenCode" },
  { id: "grok", label: "Grok Build" },
];

describe("DialogSelect", () => {
  it("filters as you type and picks with enter", async () => {
    const onSelect = vi.fn();
    const r = mountOpener((d) =>
      d.push(<DialogSelect items={tools} onSelect={onSelect} />, { title: "Pick a tool" }),
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Pick a tool"));
    expect(r.lastFrame()).toContain("Type to filter");
    // The filter takes keys once its effect has run, after the frame that shows it.
    await pressUntil(r.stdin, "c", () => expect(r.lastFrame()).not.toContain("Grok Build"));
    for (const ch of "od") r.stdin.write(ch);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("cod"));
    expect(r.lastFrame()).toContain("Codex");
    expect(r.lastFrame()).toContain("OpenCode");
    expect(r.lastFrame()).toContain("Claude Code");
    r.stdin.write("e");
    r.stdin.write("x");
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Claude Code"));
    expect(r.lastFrame()).toContain("Codex");
    r.stdin.write("\u007f"); // backspace
    await vi.waitFor(() => expect(r.lastFrame()).toContain("Claude Code"));
    r.stdin.write(`${ESC}[B`); // down
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› Codex"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("codex"));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Pick a tool"));
  });

  it("selects on a click and picks on a click on the selected row", async () => {
    const hub = new MouseHub();
    const onSelect = vi.fn();
    const r = mountOpener(
      (d) => d.push(<DialogSelect items={tools} onSelect={onSelect} />, { title: "Pick" }),
      hub,
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Grok Build"));
    const at = find(r.lastFrame(), "Grok Build");
    await hubReady(hub, "click", at.x, at.y);
    hub.dispatch(press(at.x, at.y));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› Grok Build"));
    expect(onSelect).not.toHaveBeenCalled();
    hub.dispatch(press(at.x, at.y));
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("grok"));
  });
});

describe("DialogSelect key bar", () => {
  it("says esc close, or esc back when it was opened from another dialog", async () => {
    const root = mountOpener((d) =>
      d.push(<DialogSelect items={tools} onSelect={() => undefined} />, { title: "Pick" }),
    );
    await flush();
    await pressUntil(root.stdin, "o", () =>
      expect(root.lastFrame()).toContain("enter pick · esc close"),
    );
    const over = mountOpener((d) =>
      d.push(<DialogSelect items={tools} onSelect={() => undefined} />, {
        title: "Pick",
        back: true,
      }),
    );
    await flush();
    await pressUntil(over.stdin, "o", () =>
      expect(over.lastFrame()).toContain("enter pick · esc back"),
    );
    expect(over.lastFrame()).not.toContain("esc close");
  });

  it("shows a group's heading once, on its first row, and arrows move over rows only", async () => {
    const grouped = [
      { id: "a", label: "Alpha", group: "One" },
      { id: "b", label: "Beta", group: "One" },
      { id: "c", label: "Gamma", group: "Two" },
    ];
    const r = mountOpener((d) =>
      d.push(<DialogSelect items={grouped} onSelect={() => undefined} />, { title: "Pick" }),
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toMatch(/One\s+› Alpha/));
    expect((r.lastFrame() ?? "").match(/One/g)?.length).toBe(1);
    r.stdin.write(`${ESC}[B`);
    r.stdin.write(`${ESC}[B`);
    await vi.waitFor(() => expect(r.lastFrame()).toMatch(/Two\s+› Gamma/));
  });
});

describe("DialogConfirm", () => {
  it("answers with y and closes", async () => {
    const onYes = vi.fn();
    const onNo = vi.fn();
    const r = mountOpener((d) =>
      d.push(<DialogConfirm message="Make Codex the lead?" onYes={onYes} onNo={onNo} />, {
        title: "Lead",
      }),
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Make Codex the lead?"));
    expect(r.lastFrame()).toContain("[ Yes (y) ]");
    await pressUntil(r.stdin, "y", () => expect(onYes).toHaveBeenCalledTimes(1));
    expect(onNo).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Make Codex the lead?"));
  });

  it("answers No with a click on the button", async () => {
    const hub = new MouseHub();
    const onYes = vi.fn();
    const onNo = vi.fn();
    const r = mountOpener(
      (d) => d.push(<DialogConfirm message="Remove it?" onYes={onYes} onNo={onNo} defaultNo />),
      hub,
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Remove it?"));
    expect(r.lastFrame()).toContain("[ No (n) ]");
    const at = find(r.lastFrame(), "No (n)");
    await hubReady(hub, "click", at.x, at.y);
    hub.dispatch(press(at.x, at.y));
    await vi.waitFor(() => expect(onNo).toHaveBeenCalledTimes(1));
    expect(onYes).not.toHaveBeenCalled();
  });
});

describe("DialogPrompt", () => {
  const prompt = (
    onSubmit: (t: string) => string | undefined | Promise<string | undefined>,
    onCancel = vi.fn(),
    hub?: MouseHub,
    initial?: string,
  ) =>
    mountOpener(
      (d) =>
        d.push(
          <DialogPrompt
            detail="Say what it should do."
            placeholder="what should it do?"
            action="Send"
            onSubmit={onSubmit}
            onCancel={onCancel}
            {...(initial !== undefined ? { initial } : {})}
          />,
          { title: "Message Codex" },
        ),
      hub,
    );

  it("submits the trimmed text on enter and closes; empty text is ignored", async () => {
    const onSubmit = vi.fn(() => undefined);
    const onCancel = vi.fn();
    const r = prompt(onSubmit, onCancel);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    expect(r.lastFrame()).toContain("what should it do?");
    expect(r.lastFrame()).toContain("Cancel");
    // The box has the focus, so no button is highlighted.
    expect(r.lastFrame()).toContain("  Send  ");
    expect(r.lastFrame()).not.toContain("[ Send ]");
    await flush();
    r.stdin.write(" ");
    await flush();
    r.stdin.write("\r");
    await flush();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(r.lastFrame()).toContain("Message Codex");
    for (const ch of "hi there ") {
      r.stdin.write(ch);
      await flush(2);
    }
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("hi there"));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Message Codex"));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on esc", async () => {
    const onSubmit = vi.fn(() => undefined);
    const onCancel = vi.fn();
    const r = prompt(onSubmit, onCancel);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, "x", () => expect(r.lastFrame()).toContain("› x"));
    r.stdin.write(ESC);
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(r.lastFrame()).not.toContain("Message Codex");
  });

  it("keeps an error under the box without closing, and starts from the initial text", async () => {
    const onSubmit = vi.fn(async (t: string) => (t === "boss" ? "Pick a new name." : undefined));
    const r = prompt(onSubmit, vi.fn(), undefined, "boss");
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("› boss"));
    await pressUntil(r.stdin, "\r", () => expect(r.lastFrame()).toContain("Pick a new name."));
    expect(r.lastFrame()).toContain("Message Codex");
    // The box takes keys again once the submit is over, an effect after this frame.
    await pressUntil(r.stdin, "2", () => expect(r.lastFrame()).not.toContain("Pick a new name."));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith("boss2"));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Message Codex"));
  });

  it("moves the focus between the box and the buttons with the keys", async () => {
    const onSubmit = vi.fn(() => undefined);
    const onCancel = vi.fn();
    const r = prompt(onSubmit, onCancel);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, "hi", () => expect(r.lastFrame()).toContain("› hi"));
    // Down goes to the buttons, on Send; left and right move between them.
    r.stdin.write(DOWN);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Send ]"));
    r.stdin.write(LEFT);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Cancel ]"));
    r.stdin.write(RIGHT);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Send ]"));
    // Up goes back to the box; tab to the buttons again, shift+tab back.
    r.stdin.write(UP);
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("[ Send ]"));
    r.stdin.write("\t");
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Send ]"));
    r.stdin.write(SHIFT_TAB);
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("[ Send ]"));
    // Typing on the buttons goes back to the box with that text, at its end.
    r.stdin.write(DOWN);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Send ]"));
    r.stdin.write("!");
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› hi!"));
    expect(r.lastFrame()).not.toContain("[ Send ]");
    r.stdin.write("?");
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› hi!?"));
    // Enter on Send submits.
    r.stdin.write(DOWN);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Send ]"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("hi!?"));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Message Codex"));
    // Enter on Cancel cancels.
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("[ Send ]"));
    r.stdin.write(LEFT);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ Cancel ]"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("opened with back: Back and esc return to the dialog under it, a submit closes both", async () => {
    const onSubmit = vi.fn(() => undefined);
    const r = mountOpener((d) => {
      d.push(<Text>the menu</Text>, { title: "Menu" });
      d.push(<DialogPrompt action="Send" onSubmit={onSubmit} />, {
        title: "Message Codex",
        back: true,
      });
    });
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    expect(r.lastFrame()).toContain("esc back");
    expect(r.lastFrame()).toContain("Back");
    expect(r.lastFrame()).not.toContain("Cancel");
    r.stdin.write(ESC);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("the menu"));
    r.stdin.write(ESC);
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("the menu"));
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, "hi", () => expect(r.lastFrame()).toContain("› hi"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("hi"));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Message Codex"));
    expect(r.lastFrame()).not.toContain("the menu");
  });

  it("cannot be closed while a submit runs, and closes only itself and what it came from", async () => {
    const hub = new MouseHub();
    let finish: (v: string | undefined) => void = () => undefined;
    const onSubmit = vi.fn(
      () =>
        new Promise<string | undefined>((resolve) => {
          finish = resolve;
        }),
    );
    const onCancel = vi.fn();
    const r = mountOpener((d) => {
      d.push(<Text>the menu</Text>, { title: "Menu" });
      d.push(<DialogPrompt action="Send" onSubmit={onSubmit} onCancel={onCancel} />, {
        title: "Message Codex",
        back: true,
      });
    }, hub);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, "hi", () => expect(r.lastFrame()).toContain("› hi"));
    // Two enters before it draws again submit once.
    r.stdin.write("\r");
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await flush(4);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // Esc, a click outside and Back do nothing while it runs.
    r.stdin.write(ESC);
    await flush(4);
    hub.dispatch(press(0, 23));
    await flush(4);
    const back = find(r.lastFrame(), "Back");
    hub.dispatch(press(back.x, back.y));
    await flush(4);
    expect(r.lastFrame()).toContain("Message Codex");
    expect(onCancel).not.toHaveBeenCalled();
    finish(undefined);
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Message Codex"));
    expect(r.lastFrame()).not.toContain("the menu");
    expect(r.lastFrame()).toContain("screen");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("clears the text on ctrl+c from the buttons too, and wraps a long error", async () => {
    const onSubmit = vi.fn(
      () => "That name is taken by another session on this computer, pick another one please.",
    );
    const r = mountOpener((d) =>
      d.push(<DialogPrompt action="Send" onSubmit={onSubmit} />, {
        title: "Message Codex",
        size: "small",
      }),
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, "hi", () => expect(r.lastFrame()).toContain("› hi"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(r.lastFrame()).toContain("That name is taken"));
    for (const l of (r.lastFrame() ?? "").split("\n")) expect(l).not.toMatch(/│ {2}\S/);
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("[ Send ]"));
    r.stdin.write("\x03");
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("› hi"));
    expect(r.lastFrame()).not.toContain("[ Send ]");
    r.stdin.write("x");
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› x"));
  });

  it("submits and cancels with clicks on its buttons", async () => {
    const hub = new MouseHub();
    const onSubmit = vi.fn(() => undefined);
    const onCancel = vi.fn();
    const r = prompt(onSubmit, onCancel, hub);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    await pressUntil(r.stdin, "go", () => expect(r.lastFrame()).toContain("› go"));
    const send = find(r.lastFrame(), "Send");
    await hubReady(hub, "click", send.x, send.y);
    hub.dispatch(press(send.x, send.y));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("go"));
    await vi.waitFor(() => expect(r.lastFrame()).not.toContain("Message Codex"));
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Message Codex"));
    const cancel = find(r.lastFrame(), "Cancel");
    await hubReady(hub, "click", cancel.x, cancel.y);
    hub.dispatch(press(cancel.x, cancel.y));
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("mouse off", () => {
  it("ignores clicks and keeps every key working", async () => {
    const hub = new MouseHub({ enabled: false });
    const onYes = vi.fn();
    const onNo = vi.fn();
    const r = mountOpener(
      (d) => d.push(<DialogConfirm message="Go?" onYes={onYes} onNo={onNo} />),
      hub,
    );
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("Go?"));
    const at = find(r.lastFrame(), "No (n)");
    hub.dispatch(press(at.x, at.y));
    hub.dispatch(press(0, 23));
    await flush();
    expect(onNo).not.toHaveBeenCalled();
    expect(r.lastFrame()).toContain("Go?");
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onYes).toHaveBeenCalledTimes(1));
  });
});

describe("dialogBox against the page behind it", () => {
  it("takes the page's whole span when it would fall a few columns short", () => {
    // The page's boxes run from column 1 to column `columns - 2`.
    for (const columns of [60, 64, 66, 80, 98, 99, 100, 101, 102]) {
      const size = columns <= 66 ? "medium" : "large";
      const box = dialogBox(columns, 30, size);
      expect(box.left, `${columns} columns`).toBe(1);
      expect(box.left + box.width, `${columns} columns`).toBe(columns - 1);
    }
  });

  it("stays centred and at its own width when the window is much wider", () => {
    expect(dialogBox(140, 30, "large")).toMatchObject({ left: 15, width: 110 });
    expect(dialogBox(100, 30, "small")).toMatchObject({ left: 26, width: 48 });
  });
});
