/** Text that matters is wrapped, never cut: the kit pieces that make sure of it. */
import { PassThrough } from "node:stream";
import { Box } from "ink";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { glyphSafeStdout } from "../run.js";
import { Buttons } from "./buttons.js";
import { CardFrame } from "./card.js";
import { Choices, choiceRows } from "./choices.js";
import { checkFrame, showsWhole } from "./fit-check.js";
import { Kit, renderAt } from "./harness.js";
import { cellWidth, wrapRows } from "./text.js";
import { WholeText } from "./whole-text.js";

const URL = "https://app.conveno.dev/device?user_code=56PD79JH";
const PATH = "C:\\Users\\Alexandra.Whitfield\\AppData\\Roaming\\npm\\node_modules\\conveno";

describe("wrapRows", () => {
  it("breaks at spaces, and breaks a word longer than a row instead of cutting it", () => {
    const rows = wrapRows(`Go to ${URL} now`, 20);
    for (const r of rows) expect(cellWidth(r)).toBeLessThanOrEqual(20);
    expect(rows.join("").replace(/\s/g, "")).toBe(`Goto${URL}now`);
    expect(rows[0]).toBe("Go to");
  });

  it("counts wide characters as two cells", () => {
    for (const r of wrapRows("日本語のテキスト".repeat(3), 7)) {
      expect(cellWidth(r)).toBeLessThanOrEqual(7);
    }
  });
});

describe("WholeText", () => {
  it("shows a path longer than the row whole, on rows of its own", () => {
    const r = render(
      <Kit>
        <WholeText text={PATH} width={30} />
      </Kit>,
    );
    const frame = r.lastFrame() ?? "";
    expect(frame).not.toContain("…");
    expect(frame.replace(/\n/g, "")).toBe(PATH);
  });
});

describe("Buttons", () => {
  it("goes onto more rows in a narrow window, each button whole", () => {
    const r = render(
      <Kit>
        <Box width={24}>
          <Buttons
            items={[
              { id: "add", label: "Add a computer" },
              { id: "join", label: "Join with a code" },
            ]}
            value="add"
            onChange={() => {}}
            onSubmit={() => {}}
          />
        </Box>
      </Kit>,
    );
    const rows = (r.lastFrame() ?? "").split("\n");
    expect(rows[0]?.trim()).toBe("[ Add a computer ]");
    expect(rows[1]?.trim()).toBe("Join with a code");
  });
});

describe("Choices hints", () => {
  const items = [
    { id: "read", label: "Read only", hint: "read and search files, list folders" },
    { id: "edit", label: "Read and edit", hint: "also edit files; commands are asked" },
  ];

  it("wrap beside the label when there is room, never cut", () => {
    const r = render(
      <Kit>
        <Choices items={items} value={[]} onChange={() => {}} onSubmit={() => {}} width={44} />
      </Kit>,
    );
    const frame = r.lastFrame() ?? "";
    expect(frame).not.toContain("…");
    expect(showsWhole(frame, "read and search files, list folders")).toBe(true);
    expect(frame.split("\n")).toHaveLength(choiceRows(items, 44));
  });

  it("go under the focused label in a narrow window", () => {
    const r = render(
      <Kit>
        <Choices items={items} value={[]} onChange={() => {}} onSubmit={() => {}} width={26} />
      </Kit>,
    );
    const frame = r.lastFrame() ?? "";
    expect(frame).not.toContain("…");
    expect(showsWhole(frame, "read and search files, list folders")).toBe(true);
    expect(frame).not.toContain("also edit");
    expect(frame.split("\n").length).toBeLessThanOrEqual(choiceRows(items, 26));
  });
});

describe("CardFrame", () => {
  it("puts a title too long for the border inside the card, whole", async () => {
    const title = "What may background workers do?";
    const r = renderAt(
      <Kit>
        <CardFrame title={title} stage={{ index: 1, count: 4 }} keys={[]} need={1}>
          <Box>
            <WholeText text="body" width={10} />
          </Box>
        </CardFrame>
      </Kit>,
      40,
      15,
    );
    await new Promise((res) => setImmediate(res));
    const frame = r.lastFrame() ?? "";
    r.unmount();
    expect(frame).not.toContain("…");
    expect(showsWhole(frame, title)).toBe(true);
    expect(
      checkFrame(frame, { columns: 40, rows: 15 }).filter((i) => i.kind !== "ellipsis"),
    ).toEqual([]);
  });
});

describe("glyphSafeStdout", () => {
  it("swaps what the console's font lacks as the frame is written, cell for cell", () => {
    const out = new PassThrough() as unknown as NodeJS.WriteStream;
    let written = "";
    (out as unknown as PassThrough).on("data", (d: Buffer) => {
      written += d.toString();
    });
    const safe = glyphSafeStdout(out, { "✓": "√", "✗": "×" });
    safe.write("✓ connected  ✗ failed  ╭─╮");
    expect(written).toBe("√ connected  × failed  ╭─╮");
  });

  it("is the stream itself when there is nothing to swap", () => {
    const out = process.stdout;
    expect(glyphSafeStdout(out, {})).toBe(out);
  });
});
