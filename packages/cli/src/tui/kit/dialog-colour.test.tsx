/**
 * The layered dialog look, read from the colour codes. Ink's colours come from chalk, which reads
 * FORCE_COLOR once when it loads, so this file sets it before it imports anything that draws.
 */
import { afterEach, describe, expect, it } from "vitest";

process.env.FORCE_COLOR = "3";
const { Box, Text } = await import("ink");
const { DialogProvider, dialogBox, useDialog } = await import("./dialog.js");
const { renderAt } = await import("./harness.js");
const { makeUiTheme, ThemeProvider } = await import("../ui.js");
const { useKeys } = await import("./layer.js");
const { flush, pressUntil } = await import("../test-helpers.js");

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

/** A window of `·` that opens a dialog with `o`. */
function Screen({ columns, rows }: { columns: number; rows: number }) {
  const dialog = useDialog();
  useKeys((input) => {
    if (input === "o") dialog.push(<Text>first dialog</Text>, { title: "First" });
  });
  return (
    <Box flexDirection="column">
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: filler rows
        <Text key={i}>{"·".repeat(columns)}</Text>
      ))}
    </Box>
  );
}

/** Each cell of a line: its character and the background code in force there ("" for none). */
function cells(line: string): { ch: string; bg: string }[] {
  const out: { ch: string; bg: string }[] = [];
  let bg = "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: colour codes.
  for (const m of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/g)) {
    if (m[2] !== undefined) {
      out.push({ ch: m[2], bg });
      continue;
    }
    const codes = (m[1] || "0").split(";");
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      const span = codes[i + 1] === "2" ? 5 : 3;
      if (c === "0" || c === "49") bg = "";
      else if (c === "48") bg = codes.slice(i, i + span).join(";");
      if (c === "48" || c === "38") i += span - 1;
    }
  }
  return out;
}

/** The background code for `#rrggbb`. */
const bgOf = (hex: string): string =>
  `48;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(";")}`;

describe("dialog shadow", () => {
  it("casts a shadow on the right of the panel with 256 colours, and none below", async () => {
    const theme = makeUiTheme({}, { colourLevel: 3, unicode: true });
    const shadow = bgOf(theme.c.shadow as string);
    const r = renderAt(
      <ThemeProvider theme={theme}>
        <DialogProvider>
          <Screen columns={100} rows={24} />
        </DialogProvider>
      </ThemeProvider>,
      100,
      24,
    );
    mounted.push(r);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
    const ls = (r.lastFrame() ?? "").split("\n").map(cells);
    const box = dialogBox(100, 24);
    const bottom = ls.findIndex((l, y) => y > box.top && l[box.left]?.ch === "╰");
    expect(bottom).toBeGreaterThan(box.top);
    const right = box.left + box.width;
    for (let y = box.top + 1; y <= bottom; y++) expect(ls[y]?.[right]?.bg).toBe(shadow);
    // The row below belongs to the page: its cells are not painted over.
    for (let x = box.left; x <= right; x++) {
      expect(ls[bottom + 1]?.[x]?.ch).toBe("·");
      expect(ls[bottom + 1]?.[x]?.bg).not.toBe(shadow);
    }
    // The corner above the shadow shows the faint screen, not the shadow.
    expect(ls[box.top]?.[right]?.ch).toBe("·");
    expect(ls[box.top]?.[right]?.bg).not.toBe(shadow);
  });

  it("casts none with 16 colours", async () => {
    const theme = makeUiTheme({}, { colourLevel: 1, unicode: true });
    const r = renderAt(
      <ThemeProvider theme={theme}>
        <DialogProvider>
          <Screen columns={100} rows={24} />
        </DialogProvider>
      </ThemeProvider>,
      100,
      24,
    );
    mounted.push(r);
    await flush();
    await pressUntil(r.stdin, "o", () => expect(r.lastFrame()).toContain("first dialog"));
    const ls = (r.lastFrame() ?? "").split("\n").map(cells);
    const box = dialogBox(100, 24);
    const bottom = ls.findIndex((l, y) => y > box.top && l[box.left]?.ch === "╰");
    expect(ls[box.top + 1]?.[box.left + box.width]?.ch).toBe("·");
    expect(ls[bottom + 1]?.[box.left + 1]?.ch).toBe("·");
  });
});
