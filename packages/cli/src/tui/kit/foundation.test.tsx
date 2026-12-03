import { Box, Text } from "ink";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MouseHub } from "../mouse.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { cut, MouseProvider } from "../ui.js";
import { Kit, renderAt } from "./harness.js";
import { HeaderBar, planHeader } from "./header-bar.js";
import { fitKeys, KeyBar } from "./keybar.js";
import { LayerContext, useKeys } from "./layer.js";
import { Detail, detailModeFor, detailWidth } from "./overlay.js";
import { type Column, flattenTree, placeColumns, Table, treePrefix } from "./table.js";
import { cellWidth, cutCells, padCells, wrapWords } from "./text.js";
import { boxInner, TitledBox, topBorder } from "./titled-box.js";
import { breakpointOf, budgetRows, readSize, useViewport } from "./viewport.js";

const WIDTHS = [60, 100, 140, 200] as const;

const lines = (frame: string | undefined): string[] => (frame ?? "").split("\n");
const mounted: { unmount(): void }[] = [];
function at(...args: Parameters<typeof renderAt>) {
  const r = renderAt(...args);
  mounted.push(r);
  return r;
}
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

function Show() {
  const v = useViewport();
  return <Text>{`${v.columns}x${v.rows} ${v.breakpoint}`}</Text>;
}

describe("cell widths", () => {
  it("counts CJK and emoji as two cells and cuts by cells", () => {
    expect(cellWidth("abc")).toBe(3);
    expect(cellWidth("日本語")).toBe(6);
    expect(cellWidth("ok 👍")).toBe(5);
    expect(cutCells("日本語のテキスト", 7)).toBe("日本語…");
    expect(cellWidth(cutCells("日本語のテキスト", 7))).toBeLessThanOrEqual(7);
    expect(cutCells("日本語", 6)).toBe("日本語");
    expect(cutCells("hello world", 8, true)).toBe("hello...");
    expect(padCells("日本", 6)).toBe("日本  ");
    expect(padCells("7", 3, { align: "right" })).toBe("  7");
  });

  it("wrapWords breaks at spaces and starts no row with one", () => {
    // "other" ends right at the edge: Ink's own wrap would start the next row with a space.
    expect(wrapWords("lets your other computers join", 15)).toBe("lets your other\ncomputers join");
    expect(wrapWords("  keep   these  gaps", 40)).toBe("  keep   these  gaps");
    expect(wrapWords("one\ntwo three", 5)).toBe("one\ntwo\nthree");
    expect(wrapWords("日本 語", 4)).toBe("日本\n語");
  });

  it("cut in ui.tsx uses cells", () => {
    expect(cut("👍👍👍👍", 5)).toBe("👍👍…");
    expect(cut("plain", 10)).toBe("plain");
  });
});

describe("breakpoints and row budgets", () => {
  it("names each width", () => {
    expect([39, 40, 59, 60, 99, 100, 139, 140, 300].map(breakpointOf)).toEqual([
      "tiny",
      "narrow",
      "narrow",
      "medium",
      "medium",
      "wide",
      "wide",
      "xwide",
      "xwide",
    ]);
  });

  it("splits rows exactly and never overflows", () => {
    expect(
      budgetRows(30, [{ fixed: 1 }, { min: 5, grow: 2 }, { min: 3, grow: 1 }, { fixed: 1 }]),
    ).toEqual([1, 18, 10, 1]);
    expect(
      budgetRows(30, [{ fixed: 1 }, { min: 5, grow: 1, max: 8 }, { min: 3, grow: 1 }]),
    ).toEqual([1, 8, 21]);
    const tight = budgetRows(6, [{ fixed: 1 }, { min: 5 }, { min: 3 }, { fixed: 1 }]);
    expect(tight.reduce((a, b) => a + b, 0)).toBe(6);
    expect(tight[0]).toBe(1);
  });

  it("useViewport follows a resize", async () => {
    const r = at(<Show />, 100, 30);
    expect(r.lastFrame()).toContain("100x30 wide");
    r.stdout.resize(150, 40);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("150x40 xwide"));
  });

  it("treats a 0x0 window as unknown (80x24) until the real size arrives", async () => {
    const r = at(<Show />, 0, 0);
    expect(r.lastFrame()).toContain("80x24 medium");
    r.stdout.resize(0, 0);
    await flush();
    expect(r.lastFrame()).toContain("80x24 medium");
    r.stdout.resize(120, 35);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("120x35 wide"));
    // A later 0 does not throw away the last real size.
    r.stdout.resize(0, 0);
    await flush();
    expect(r.lastFrame()).toContain("120x35 wide");
  });

  it("readSize defaults missing and invalid values", () => {
    expect(readSize({})).toEqual({ columns: 80, rows: undefined, known: false });
    expect(readSize({ columns: Number.NaN, rows: -1 }).columns).toBe(80);
    expect(readSize({ columns: 100, rows: 30 })).toEqual({ columns: 100, rows: 30, known: true });
  });
});

describe("TitledBox", () => {
  it("puts the title and label in the top border at every width", () => {
    for (const w of WIDTHS) {
      const r = at(
        <Kit colour={false}>
          <TitledBox width={w} height={4} title="Sessions" label="↑↓ 14">
            <Text>one</Text>
          </TitledBox>
        </Kit>,
        w,
      );
      const ls = lines(r.lastFrame());
      expect(ls).toHaveLength(4);
      expect(ls[0]).toMatch(/^╭─ Sessions ─+ ↑↓ 14 ─╮$/);
      expect(cellWidth(ls[0] as string)).toBe(w);
      expect(ls[1]).toMatch(/^│ one +│$/);
      expect(ls[3]).toMatch(/^╰─+╯$/);
      expect(cellWidth(ls[3] as string)).toBe(w);
    }
  });

  it("clips content to its height instead of overlapping what is below", () => {
    const r = at(
      <Kit colour={false}>
        <Box flexDirection="column">
          <TitledBox width={30} height={4} title="Short">
            {["a", "b", "c", "d", "e"].map((x) => (
              <Text key={x}>{x}</Text>
            ))}
          </TitledBox>
          <Text>below</Text>
        </Box>
      </Kit>,
      60,
    );
    const ls = lines(r.lastFrame());
    expect(ls).toHaveLength(5);
    expect(ls[1]).toContain("a");
    expect(ls[2]).toContain("b");
    expect(ls[3]).toMatch(/^╰/);
    expect(ls[4]).toBe("below");
    expect(boxInner(30, 4)).toEqual({ width: 26, height: 2 });
  });

  it("drops the label, then cuts the title, when narrow", () => {
    const t = topBorder(16, "A long title", "esc close", false);
    expect(t.label).toBe("");
    const all = t.left + t.title + t.fill + t.label + t.right;
    expect(cellWidth(all)).toBe(16);
    expect(all).toContain("…");
  });

  it("has an ASCII fallback and wide characters line up", () => {
    const r = at(
      <Kit colour={false} ascii>
        <TitledBox width={24} height={3} title="会話" label="2">
          <Text>日本語</Text>
        </TitledBox>
      </Kit>,
      60,
    );
    const ls = lines(r.lastFrame());
    expect(ls[0]).toMatch(/^\+- 会話 -+ 2 -\+$/);
    expect(cellWidth(ls[0] as string)).toBe(24);
    expect(ls[1]).toMatch(/^\| 日本語 +\|$/);
    expect(cellWidth(ls[1] as string)).toBe(24);
    expect(ls[2]).toMatch(/^\+-+\+$/);
  });

  it("draws unboxed for narrow windows", () => {
    const r = at(
      <Kit colour={false}>
        <TitledBox width={44} height={3} title="Sessions" label="14" boxed={false}>
          <Text>row</Text>
        </TitledBox>
      </Kit>,
      44,
    );
    const ls = lines(r.lastFrame());
    expect(ls[0]).toMatch(/^Sessions +14$/);
    expect(ls[1]).toBe("row");
  });
});

describe("HeaderBar", () => {
  const counts = [
    "14 open",
    { text: "2 need you", tone: "stamp" as const },
    { text: "1 denied", tone: "error" as const },
  ];

  it("fits at every width and never drops the mark", () => {
    for (const w of [30, ...WIDTHS]) {
      const r = at(
        <Kit colour={false}>
          <HeaderBar width={w} middle="daemon up 3h 12m · relay connected" counts={counts} />
        </Kit>,
        w,
      );
      const line = lines(r.lastFrame())[0] as string;
      expect(cellWidth(line)).toBeLessThanOrEqual(w);
      expect(line.startsWith("c●")).toBe(true);
    }
  });

  it("drops the last counts, then the middle", () => {
    expect(
      planHeader(
        200,
        "daemon up",
        counts.map((c) => (typeof c === "string" ? { text: c } : c)),
        false,
      ).counts,
    ).toHaveLength(3);
    const p60 = planHeader(
      60,
      "daemon up 3h 12m · relay connected",
      counts.map((c) => (typeof c === "string" ? { text: c } : c)),
      false,
    );
    expect(p60.middle).toBe("");
    expect(p60.counts.map((c) => c.text)).toEqual(["14 open", "2 need you"]);
    const p100 = planHeader(
      100,
      "daemon up 3h 12m · relay connected",
      counts.map((c) => (typeof c === "string" ? { text: c } : c)),
      false,
    );
    expect(p100.middle).not.toBe("");
    expect(p100.counts).toHaveLength(3);
  });

  it("puts the counts flush right", () => {
    const r = at(
      <Kit colour={false}>
        <HeaderBar width={100} middle="relay connected" counts={counts} />
      </Kit>,
      100,
    );
    const line = lines(r.lastFrame())[0] as string;
    expect(line.endsWith("14 open · 2 need you · 1 denied")).toBe(true);
    expect(line).toHaveLength(100);
  });

  it("uses ASCII glyphs", () => {
    const r = at(
      <Kit colour={false} ascii>
        <HeaderBar width={60} counts={["3 open", "1 need you"]} />
      </Kit>,
      60,
    );
    expect(lines(r.lastFrame())[0]).toMatch(/^c\* conveno +3 open - 1 need you$/);
  });
});

describe("KeyBar", () => {
  const keys = [
    { k: "↑↓", label: "move", priority: 3 },
    { k: "enter", label: "message", priority: 2 },
    { k: "r", label: "rename" },
    { k: "x", label: "remove" },
    { k: "/", label: "menu", priority: 2 },
    { k: "?", label: "keys" },
  ];

  it("drops low priority keys first and always keeps ? keys", () => {
    expect(fitKeys(keys, 200, false).map((h) => h.k)).toEqual(["↑↓", "enter", "r", "x", "/", "?"]);
    expect(fitKeys(keys, 41, false).map((h) => h.k)).toEqual(["↑↓", "enter", "/", "?"]);
    expect(fitKeys(keys, 10, false).map((h) => h.k)).toEqual(["?"]);
  });

  it("fits the bar to each width", () => {
    for (const w of WIDTHS) {
      const r = at(
        <Kit colour={false}>
          <KeyBar keys={keys} width={w} />
        </Kit>,
        w,
      );
      const line = lines(r.lastFrame())[0] as string;
      expect(cellWidth(line)).toBeLessThanOrEqual(w);
      expect(line.endsWith("? keys")).toBe(true);
    }
  });

  it("measures wide characters in cells", () => {
    const wide = [
      { k: "a", label: "日本語日本語" },
      { k: "b", label: "two" },
    ];
    // "a 日本語日本語" is 14 cells; with " · b two" it is 22.
    expect(fitKeys(wide, 21, false).map((h) => h.k)).toEqual(["a"]);
    expect(fitKeys(wide, 22, false).map((h) => h.k)).toEqual(["a", "b"]);
  });

  it("runs a key's action on a click, and does nothing with the mouse off", async () => {
    const run = vi.fn();
    const hub = new MouseHub();
    at(
      <MouseProvider value={hub}>
        <Kit colour={false}>
          <KeyBar
            keys={[
              { k: "f", label: "fix", run },
              { k: "?", label: "keys" },
            ]}
            width={40}
          />
        </Kit>
      </MouseProvider>,
      40,
    );
    await hubReady(hub, "click", 1, 0);
    hub.dispatch(press(1, 0));
    expect(run).toHaveBeenCalledTimes(1);
    hub.setEnabled(false);
    hub.dispatch(press(1, 0));
    expect(run).toHaveBeenCalledTimes(1);
  });
});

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
const wheel = (x: number, y: number, delta: number) =>
  ({ kind: "wheel", button: "left", x, y, delta, shift: false, alt: false, ctrl: false }) as const;

interface Row {
  id: string;
  name: string;
  state: string;
  model: string;
  age: string;
  group?: string;
  parent?: string;
}
const cols: Column<Row>[] = [
  { id: "name", head: "Session", min: 14, ideal: 26, cell: (r) => r.name },
  { id: "state", head: "State", min: 10, ideal: 36, grow: true, cell: (r) => r.state },
  { id: "model", head: "Model", min: 8, ideal: 14, drop: 2, cell: (r) => r.model },
  { id: "age", head: "Age", min: 4, ideal: 5, drop: 1, align: "right", cell: (r) => r.age },
];

describe("Table", () => {
  it("drops columns by priority and fills the width exactly", () => {
    expect(placeColumns(cols, 30).map((p) => p.col.id)).toEqual(["name", "state"]);
    expect(placeColumns(cols, 40).map((p) => p.col.id)).toEqual(["name", "state", "age"]);
    for (const w of [56, 96, 136, 196]) {
      const placed = placeColumns(cols, w);
      expect(placed.map((p) => p.col.id)).toEqual(["name", "state", "model", "age"]);
      expect(placed.reduce((a, p) => a + p.width, 0) + 2 * (placed.length - 1)).toBe(w);
    }
  });

  it("gives an eager column its ideal width before the others", () => {
    const width = (cs: Column<Row>[], id: string) =>
      placeColumns(cs, 56).find((p) => p.col.id === id)?.width;
    expect(width(cols, "model")).toBe(8);
    const eager = cols.map((c) => (c.id === "model" ? { ...c, eager: true } : c));
    expect(width(eager, "model")).toBe(14);
  });

  it("draws the tree prefixes", () => {
    expect(treePrefix([])).toBe("");
    expect(treePrefix([false])).toBe("├─ ");
    expect(treePrefix([false, true])).toBe("│  └─ ");
    expect(treePrefix([true, false])).toBe("   ├─ ");
    expect(treePrefix([false, true], { compact: true })).toBe("│ └ ");
    expect(treePrefix([false, true], { ascii: true })).toBe("|  `- ");
  });

  it("flattens a tree in sibling order", () => {
    const items = [
      { id: "a" },
      { id: "c", p: "b" },
      { id: "b", p: "a" },
      { id: "d", p: "a" },
      { id: "e", p: "gone" },
    ];
    const flat = flattenTree(
      items,
      (i) => i.id,
      (i) => i.p,
    );
    expect(flat.map((r) => `${treePrefix(r.lasts)}${r.item.id}`)).toEqual([
      "a",
      "├─ b",
      "│  └─ c",
      "└─ d",
      "e",
    ]);
  });

  it("keeps rows caught in a parent cycle, as roots in the order given", () => {
    const items = [
      { id: "r" },
      { id: "self", p: "self" },
      { id: "a", p: "b" },
      { id: "b", p: "a" },
      { id: "k", p: "r" },
    ];
    const flat = flattenTree(
      items,
      (i) => i.id,
      (i) => i.p,
    );
    expect(flat.map((r) => `${treePrefix(r.lasts)}${r.item.id}`)).toEqual([
      "r",
      "└─ k",
      "self",
      "a",
      "└─ b",
    ]);
  });

  const rows: Row[] = [
    { id: "g1", name: "", state: "", model: "", age: "", group: "this computer" },
    { id: "1", name: "Claude Code boss", state: "working", model: "sonnet · high", age: "42m" },
    {
      id: "2",
      name: "├─ Codex 日本",
      state: "waiting for permission: pnpm test --filter api",
      model: "gpt-5",
      age: "31m",
    },
    { id: "3", name: "└─ OpenCode", state: "idle", model: "kimi-k2", age: "8m" },
  ];

  it("renders at every width with heads, groups and the selected marker", () => {
    for (const w of WIDTHS) {
      const r = at(
        <Kit colour={false}>
          <Table
            columns={cols}
            rows={rows}
            width={w}
            selected={2}
            keyOf={(x) => x.id}
            heading={(x) => x.group}
          />
        </Kit>,
        w,
      );
      const ls = lines(r.lastFrame());
      expect(ls).toHaveLength(5);
      expect(ls[0]).toMatch(/^ {2}SESSION/);
      expect(ls[1]).toBe("this computer");
      expect(ls[3]?.startsWith("› ├─ Codex 日本")).toBe(true);
      for (const l of ls) expect(cellWidth(l)).toBeLessThanOrEqual(w);
      // Columns line up in cells: STATE starts at the same cell on every row, CJK included.
      const stateAt = ls[0]?.indexOf("STATE") as number;
      const cellsBefore = (l: string, s: string) => cellWidth(l.slice(0, l.indexOf(s)));
      expect(cellsBefore(ls[2] as string, "working")).toBe(stateAt);
      expect(cellsBefore(ls[3] as string, "waiting")).toBe(stateAt);
      if (w >= 140) expect(ls[3]).toContain("waiting for permission: pnpm test --filter api");
      if (w === 60) expect(ls[3]).toContain("…");
    }
  });

  it("scrolls inside its height and takes clicks and the wheel", async () => {
    const hub = new MouseHub();
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    const many: Row[] = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      name: `job-${i}`,
      state: "idle",
      model: "m",
      age: "1m",
    }));
    const r = at(
      <MouseProvider value={hub}>
        <Kit colour={false}>
          <Table
            columns={cols}
            rows={many}
            width={60}
            height={6}
            selected={0}
            keyOf={(x) => x.id}
            onSelect={onSelect}
            onActivate={onActivate}
          />
        </Kit>
      </MouseProvider>,
      60,
    );
    const ls = lines(r.lastFrame());
    expect(ls).toHaveLength(6);
    expect(ls[5]).toContain("16 more");
    await hubReady(hub, "click", 5, 2);
    hub.dispatch(press(5, 2));
    expect(onSelect).toHaveBeenCalledWith(1);
    hub.dispatch(press(5, 1));
    expect(onActivate).toHaveBeenCalledWith(0);
    hub.dispatch(wheel(5, 2, 1));
    expect(onSelect).toHaveBeenLastCalledWith(1);
  });

  it("uses ASCII for the marker", () => {
    const r = at(
      <Kit colour={false} ascii>
        <Table columns={cols} rows={rows.slice(1)} width={60} selected={0} keyOf={(x) => x.id} />
      </Kit>,
      60,
    );
    expect(lines(r.lastFrame())[1]?.startsWith("> Claude Code boss")).toBe(true);
  });
});

describe("Detail", () => {
  it("is docked when extra wide, an overlay when wide, the screen when narrow", () => {
    expect(detailModeFor("xwide")).toBe("docked");
    expect(detailModeFor("wide")).toBe("overlay");
    expect(detailModeFor("medium")).toBe("overlay");
    expect(detailModeFor("narrow")).toBe("screen");
    expect(detailWidth(200, "docked")).toBe(68);
    expect(detailWidth(50, "screen")).toBe(50);
  });

  it("draws over the screen and blanks what it covers", () => {
    const r = at(
      <Kit colour={false}>
        <Box flexDirection="column" width={100} height={8}>
          {Array.from({ length: 8 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: test rows
            <Text key={i}>{"x".repeat(100)}</Text>
          ))}
          <Detail mode="overlay" width={40} height={5} top={1} left={50} title="Peek · Codex">
            <Text>state waiting</Text>
          </Detail>
        </Box>
      </Kit>,
      100,
    );
    const ls = lines(r.lastFrame());
    expect(ls[0]).toBe("x".repeat(100));
    expect(ls[1]).toMatch(/^x{50}╭─ Peek · Codex ─+ esc close ─╮x{10}$/);
    expect(ls[2]).toMatch(/^x{50}│ state waiting {24}│x{10}$/);
    expect(ls[3]).toMatch(/^x{50}│ {38}│x{10}$/);
  });

  it("is a plain box when docked", () => {
    const r = at(
      <Kit colour={false}>
        <Detail mode="docked" width={50} height={3} title="Codex api-fix">
          <Text>gpt-5</Text>
        </Detail>
      </Kit>,
      140,
    );
    expect(lines(r.lastFrame())[0]).toMatch(/^╭─ Codex api-fix ─+╮$/);
  });
});

function Keys({ seen }: { seen: string[] }) {
  useKeys((input) => {
    seen.push(input);
  });
  return <Text>keys</Text>;
}

describe("useKeys", () => {
  it("is a useInput that stops while its layer is not active", async () => {
    const seen: string[] = [];
    const off: string[] = [];
    const r = at(
      <>
        <Keys seen={seen} />
        <LayerContext.Provider value={false}>
          <Keys seen={off} />
        </LayerContext.Provider>
      </>,
      60,
    );
    await flush();
    await pressUntil(r.stdin, "a", () => expect(seen).toContain("a"));
    expect(off).toEqual([]);
  });
});
