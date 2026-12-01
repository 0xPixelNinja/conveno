import { Text } from "ink";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { flush } from "../test-helpers.js";
import { Kit } from "./harness.js";
import { Mark, markFinalTick } from "./mark.js";
import { Spinner, SpinnerCell } from "./spinner.js";
import {
  createManualTicker,
  FINAL_TICK,
  motionAllowed,
  TickerProvider,
  useElapsed,
  useMotion,
  useTick,
} from "./ticker.js";
import { useTravel, Wire, wireCells } from "./wire.js";

const ESC = "\u001b";

function TickProbe() {
  const tick = useTick();
  const motion = useMotion();
  return (
    <Text>
      {tick >= FINAL_TICK ? "final" : `t${tick}`} {String(motion)}
    </Text>
  );
}

function MotionProbe() {
  return <Text>{String(useMotion())}</Text>;
}

function ElapsedProbe() {
  return <Text>e{useElapsed()}</Text>;
}

describe("ticker", () => {
  it("is off for reduced motion, NO_COLOR, no colour or no TTY", () => {
    expect(motionAllowed({}, true, true)).toBe(true);
    expect(motionAllowed({ CONVENO_REDUCED_MOTION: "1" }, true, true)).toBe(false);
    expect(motionAllowed({ NO_COLOR: "1" }, true, true)).toBe(false);
    expect(motionAllowed({}, false, true)).toBe(false);
    expect(motionAllowed({}, true, false)).toBe(false);
  });

  it("gives the final tick when off and the injected tick when on", async () => {
    const off = render(
      <Kit>
        <TickProbe />
      </Kit>,
    );
    expect(off.lastFrame()).toBe("final false");
    const ticker = createManualTicker();
    const on = render(
      <Kit motion ticker={ticker}>
        <TickProbe />
      </Kit>,
    );
    expect(on.lastFrame()).toBe("t0 true");
    ticker.step(3);
    await flush();
    expect(on.lastFrame()).toBe("t3 true");
  });

  it("decides from the environment when not forced", () => {
    const ticker = createManualTicker();
    const reduced = render(
      <TickerProvider ticker={ticker} env={{ CONVENO_REDUCED_MOTION: "1" }}>
        <MotionProbe />
      </TickerProvider>,
    );
    expect(reduced.lastFrame()).toBe("false");
  });

  it("counts from where a component first drew", async () => {
    const ticker = createManualTicker(10);
    const r = render(
      <Kit motion ticker={ticker}>
        <ElapsedProbe />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("e0");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("e2");
  });
});

describe("Mark", () => {
  it("draws the large mark, unicode", () => {
    const r = render(
      <Kit>
        <Mark />
      </Kit>,
    );
    expect(r.lastFrame()).toBe(
      [" ██████", "██", "██  ──────────●", "██", " ██████", "    conveno"].join("\n"),
    );
  });

  it("draws the large mark, ascii", () => {
    const r = render(
      <Kit ascii>
        <Mark />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("c ----*\nconveno");
  });

  it("has a small form and can drop the wordmark", () => {
    expect(
      render(
        <Kit>
          <Mark size="small" />
        </Kit>,
      ).lastFrame(),
    ).toBe("c●");
    expect(
      render(
        <Kit ascii>
          <Mark size="small" />
        </Kit>,
      ).lastFrame(),
    ).toBe("c*");
    expect(
      render(
        <Kit ascii>
          <Mark wordmark={false} />
        </Kit>,
      ).lastFrame(),
    ).toBe("c ----*");
  });

  it("shows the final frame without motion even when asked to animate", () => {
    const r = render(
      <Kit>
        <Mark animate />
      </Kit>,
    );
    expect(r.lastFrame()).toContain("●");
    expect(r.lastFrame()).toContain("──────────");
  });

  it("draws the line, then lights the point, then stops", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit motion ticker={ticker}>
        <Mark animate wordmark={false} />
      </Kit>,
    );
    const row = () => r.lastFrame()?.split("\n")[2] ?? "";
    expect(row()).toBe("██");
    ticker.step(3);
    await flush();
    expect(row()).toBe("██  ───");
    expect(r.lastFrame()).not.toContain("●");
    ticker.step(7);
    await flush();
    expect(row()).toBe("██  ──────────");
    expect(r.lastFrame()).not.toContain("●");
    ticker.step(1);
    await flush();
    expect(row()).toBe("██  ──────────●");
    expect(markFinalTick(false)).toBe(11);
    const done = r.lastFrame();
    ticker.step(20);
    await flush();
    expect(r.lastFrame()).toBe(done);
  });

  it("animates the ascii form the same way", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit ascii motion ticker={ticker}>
        <Mark animate wordmark={false} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("c");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("c --");
    ticker.step(3);
    await flush();
    expect(r.lastFrame()).toBe("c ----*");
  });

  it("has no colour codes without colour", () => {
    const r = render(
      <Kit colour={false}>
        <Mark />
      </Kit>,
    );
    expect(r.lastFrame()).not.toContain(ESC);
  });
});

describe("Wire", () => {
  it("draws a straight line right, unicode and ascii", () => {
    expect(
      render(
        <Kit>
          <Wire length={5} direction="right" />
        </Kit>,
      ).lastFrame(),
    ).toBe("─────");
    expect(
      render(
        <Kit ascii>
          <Wire length={5} direction="right" />
        </Kit>,
      ).lastFrame(),
    ).toBe("-----");
  });

  it("draws down, with the point on a cell", () => {
    const r = render(
      <Kit>
        <Wire length={3} direction="down" dotAt={1} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("│\n●\n│");
    const a = render(
      <Kit ascii>
        <Wire length={3} direction="down" dotAt={1} />
      </Kit>,
    );
    expect(a.lastFrame()).toBe("|\n*\n|");
  });

  it("joins corners at either end", () => {
    expect(wireCells(4, "right", "down", "up", false).join("")).toBe("╭──╯");
    expect(wireCells(4, "right", "up", "down", false).join("")).toBe("╰──╮");
    expect(wireCells(3, "down", "right", "left", false).join("")).toBe("╭│╯");
    expect(wireCells(3, "down", "left", "right", false).join("")).toBe("╮│╰");
    expect(wireCells(4, "right", "down", "none", true).join("")).toBe("+---");
    expect(wireCells(4, "right", "none", "none", true).join("")).toBe("----");
  });

  it("puts no point when dotAt is null or out of range", () => {
    const r = render(
      <Kit>
        <Wire length={4} direction="right" dotAt={null} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("────");
    const o = render(
      <Kit>
        <Wire length={4} direction="right" dotAt={9} />
      </Kit>,
    );
    expect(o.lastFrame()).toBe("────");
  });

  it("has no colour codes without colour", () => {
    const r = render(
      <Kit colour={false}>
        <Wire length={4} direction="right" dotAt={1} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("─●──");
    expect(r.lastFrame()).not.toContain(ESC);
  });
});

function Travelling({ trigger }: { trigger: string }) {
  const at = useTravel(trigger, 4);
  return <Wire length={4} direction="right" dotAt={at} />;
}

describe("useTravel", () => {
  it("moves the point one cell per tick when the trigger changes, then clears it", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit motion ticker={ticker}>
        <Travelling trigger="a" />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("────");
    r.rerender(
      <Kit motion ticker={ticker}>
        <Travelling trigger="b" />
      </Kit>,
    );
    await flush();
    expect(r.lastFrame()).toBe("●───");
    ticker.step();
    await flush();
    expect(r.lastFrame()).toBe("─●──");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("───●");
    ticker.step();
    await flush();
    expect(r.lastFrame()).toBe("────");
  });

  it("does not travel without motion", async () => {
    const r = render(
      <Kit>
        <Travelling trigger="a" />
      </Kit>,
    );
    r.rerender(
      <Kit>
        <Travelling trigger="b" />
      </Kit>,
    );
    await flush();
    expect(r.lastFrame()).toBe("────");
  });
});

describe("Spinner", () => {
  it("shows one still frame without motion, with the label", () => {
    expect(
      render(
        <Kit>
          <Spinner label="Working" />
        </Kit>,
      ).lastFrame(),
    ).toBe("c ───● Working");
    expect(
      render(
        <Kit ascii>
          <Spinner label="Working" />
        </Kit>,
      ).lastFrame(),
    ).toBe("-      Working");
  });

  it("moves the point along the line as the ticker steps", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit motion ticker={ticker}>
        <Spinner />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("c ─●");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("c ──●");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("c ───●");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("c ─●");
  });

  it("turns |/-\\ in ascii", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit ascii motion ticker={ticker}>
        <Spinner />
      </Kit>,
    );
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      seen.push((r.lastFrame() ?? "").trim());
      ticker.step(2);
      await flush();
    }
    expect(seen).toEqual(["|", "/", "-", "\\"]);
  });

  it("has a one-cell form for lists", () => {
    expect(
      render(
        <Kit>
          <SpinnerCell />
        </Kit>,
      ).lastFrame(),
    ).toBe("●");
    expect(
      render(
        <Kit ascii>
          <SpinnerCell />
        </Kit>,
      ).lastFrame(),
    ).toBe("-");
  });
});
