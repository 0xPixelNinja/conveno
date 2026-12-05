/** Several keys in one read (a paste, SSH, tmux): each one applies to the result of the last. */
import { Text } from "ink";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickList } from "../home/parts.js";
import { flush } from "../test-helpers.js";
import { TextBox } from "../ui.js";
import { Buttons } from "./buttons.js";
import { CardButtons, useCardFocus } from "./card.js";
import { Choices } from "./choices.js";
import { DialogPrompt, DialogProvider, DialogSelect } from "./dialog.js";
import { Kit, renderAt } from "./harness.js";

const DOWN = "\x1b[B";
const UP = "\x1b[A";
const RIGHT = "\x1b[C";
const LEFT = "\x1b[D";

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

function mount(node: React.ReactNode) {
  const r = renderAt(<Kit colour={false}>{node}</Kit>, 60, 20);
  mounted.push(r);
  return r;
}

const ITEMS = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, label: `Item ${id}` }));

describe("a burst of keys in one write", () => {
  it("Choices moves once per arrow", async () => {
    const r = mount(<Choices items={ITEMS} value={[]} onChange={() => {}} onSubmit={() => {}} />);
    await flush();
    r.stdin.write(DOWN.repeat(4));
    await flush();
    expect(r.lastFrame()).toMatch(/›\s+Item e/);
    r.stdin.write(UP.repeat(2));
    await flush();
    expect(r.lastFrame()).toMatch(/›\s+Item c/);
  });

  it("Choices toggles each space on the latest picks", async () => {
    const seen: string[][] = [];
    function Host() {
      const [v, setV] = useState<string[]>([]);
      return (
        <Choices
          items={ITEMS}
          multi
          value={v}
          onChange={(n) => {
            seen.push(n);
            setV(n);
          }}
          onSubmit={() => {}}
        />
      );
    }
    const r = mount(<Host />);
    await flush();
    r.stdin.write(` ${DOWN} ${DOWN} `);
    await flush();
    expect(seen.at(-1)).toEqual(["a", "b", "c"]);
  });

  it("PickList moves once per arrow", async () => {
    const rows = ITEMS.map((i) => ({ id: i.id, label: i.label }));
    function Host() {
      const [at, setAt] = useState(0);
      return <PickList rows={rows} selected={at} width={40} height={8} onSelect={setAt} />;
    }
    const r = mount(<Host />);
    await flush();
    r.stdin.write(DOWN.repeat(4));
    await flush();
    expect(r.lastFrame()).toMatch(/›\s+Item e/);
  });

  it("Buttons moves once per arrow", async () => {
    const items = [
      { id: "a", label: "One" },
      { id: "b", label: "Two" },
      { id: "c", label: "Three" },
      { id: "d", label: "Four" },
    ];
    function Host() {
      const [v, setV] = useState("a");
      return (
        <>
          <Buttons items={items} value={v} onChange={setV} onSubmit={() => {}} />
          <Text>{`on ${v}`}</Text>
        </>
      );
    }
    const r = mount(<Host />);
    await flush();
    r.stdin.write(RIGHT.repeat(3));
    await flush();
    expect(r.lastFrame()).toContain("on d");
    r.stdin.write(LEFT.repeat(2));
    await flush();
    expect(r.lastFrame()).toContain("on b");
  });

  it("the card focus walks the list and into the buttons", async () => {
    function Host() {
      const f = useCardFocus({ items: 4, buttons: ["next", "back"], onPress: () => {} });
      return (
        <>
          <Text>{`zone ${f.zone} row ${f.item} button ${f.button}`}</Text>
          <CardButtons
            {...f.buttons}
            items={[
              { id: "next", label: "Next" },
              { id: "back", label: "Back" },
            ]}
          />
        </>
      );
    }
    const r = mount(<Host />);
    await flush();
    r.stdin.write(DOWN.repeat(3));
    await flush();
    expect(r.lastFrame()).toContain("zone list row 3");
    r.stdin.write(DOWN.repeat(2));
    await flush();
    expect(r.lastFrame()).toContain("zone buttons row 3 button back");
  });

  it("DialogSelect moves once per arrow, and typing keeps every letter", async () => {
    const onSelect = vi.fn();
    const r = mount(
      <DialogProvider>
        <DialogSelect items={ITEMS} filter onSelect={onSelect} closeOnSelect={false} />
      </DialogProvider>,
    );
    await flush();
    r.stdin.write(`${DOWN.repeat(3)}\r`);
    await flush();
    expect(onSelect).toHaveBeenLastCalledWith("d");
    r.stdin.write("ite");
    await flush();
    expect(r.lastFrame()).toContain("› ite");
  });

  it("TextBox keeps every typed character", async () => {
    function Host() {
      const [v, setV] = useState("");
      return <TextBox value={v} onChange={setV} onSubmit={() => {}} focus />;
    }
    const r = mount(<Host />);
    await flush();
    for (const ch of "hello") r.stdin.write(ch);
    r.stdin.write("!!");
    await flush();
    expect(r.lastFrame()).toContain("hello!!");
  });

  it("DialogPrompt goes to the buttons and back in one write", async () => {
    const onSubmit = vi.fn(() => undefined);
    const r = mount(
      <DialogProvider>
        <DialogPrompt action="Save" onSubmit={onSubmit} />
      </DialogProvider>,
    );
    await flush();
    r.stdin.write(`x${DOWN}${UP}y`);
    await flush();
    expect(r.lastFrame()).toContain("xy");
  });
});
