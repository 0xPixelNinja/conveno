import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { flush } from "../test-helpers.js";
import { TextBox } from "../ui.js";
import { Kit, renderAt } from "./harness.js";
import { nextBoundary, padCells, prevBoundary, snapBoundary } from "./text.js";

const FAMILY = "👨‍👩‍👧";

describe("grapheme boundaries", () => {
  it("steps over a surrogate pair, a ZWJ sequence and a base plus mark whole", () => {
    expect(prevBoundary("a😀", 3)).toBe(1);
    expect(nextBoundary("😀a", 0)).toBe(2);
    expect(prevBoundary(`x${FAMILY}`, 1 + FAMILY.length)).toBe(1);
    expect(nextBoundary(FAMILY, 0)).toBe(FAMILY.length);
    expect(prevBoundary("é", 2)).toBe(0);
    expect(prevBoundary("", 0)).toBe(0);
    expect(nextBoundary("ab", 2)).toBe(2);
  });

  it("snaps an offset inside a pair back to its start", () => {
    expect(snapBoundary("😀", 1)).toBe(0);
    expect(snapBoundary("ab", 5)).toBe(2);
  });

  it("pads wide text by cells", () => {
    expect(padCells("日本", 6)).toBe("日本  ");
    expect(padCells("日本語テスト", 7)).toBe("日本語…");
  });
});

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

function Host({ onValue }: { onValue(v: string): void }) {
  const [v, setV] = useState("");
  return (
    <TextBox
      value={v}
      onChange={(n) => {
        onValue(n);
        setV(n);
      }}
      onSubmit={() => {}}
      focus
    />
  );
}

describe("TextBox with multi-byte text", () => {
  it("backspace removes a whole emoji, a whole CJK character and a ZWJ family", async () => {
    let last = "";
    const r = renderAt(
      <Kit colour={false}>
        <Host onValue={(v) => (last = v)} />
      </Kit>,
      60,
      6,
    );
    mounted.push(r);
    await flush();
    r.stdin.write(`你好a😀${FAMILY}`);
    await flush();
    expect(last).toBe(`你好a😀${FAMILY}`);
    r.stdin.write("\x7f");
    await flush();
    expect(last).toBe("你好a😀");
    r.stdin.write("\x7f");
    await flush();
    expect(last).toBe("你好a");
    r.stdin.write("\x7f\x7f");
    await flush();
    expect(last).toBe("你");
  });

  it("arrow keys move over whole characters before an insert", async () => {
    let last = "";
    const r = renderAt(
      <Kit colour={false}>
        <Host onValue={(v) => (last = v)} />
      </Kit>,
      60,
      6,
    );
    mounted.push(r);
    await flush();
    r.stdin.write("😀日");
    await flush();
    r.stdin.write("\x1b[D");
    await flush();
    r.stdin.write("\x1b[D");
    await flush();
    r.stdin.write("x");
    await flush();
    expect(last).toBe("x😀日");
  });
});
