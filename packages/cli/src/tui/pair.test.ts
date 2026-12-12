import { ConvenoError } from "@conveno/core";
import type { LinkRequest, LinkStatus } from "@conveno/protocol";
import { RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerRequest,
  LINK_TEXT,
  type LinkView,
  linkEnd,
  linkedText,
  linkStartText,
  nameWithSystem,
  requestEnd,
  startLink,
  wordsOf,
} from "./pair.js";

const status = (over: Partial<LinkStatus> = {}): LinkStatus => ({
  linkId: "l1",
  state: "waiting",
  ...over,
});

/** A client whose status calls answer from `script`, one after the other. */
function fake(script: LinkStatus[], over: Record<string, unknown> = {}) {
  let i = 0;
  const calls: string[] = [];
  const next = () => script[Math.min(i++, script.length - 1)] as LinkStatus;
  const client = {
    "devices.link": async () => {
      calls.push("link");
      return next();
    },
    "devices.linkStatus": async () => {
      calls.push("status");
      return next();
    },
    "devices.linkAnswer": async (p: { accept: boolean }) => {
      calls.push(`answer ${p.accept}`);
      return p.accept ? status({ state: "waiting_peer" }) : status({ state: "failed" });
    },
    ...over,
  };
  return { client: client as never, calls };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("starting a link", () => {
  it("asks once, then follows the status until it is done", async () => {
    const f = fake([
      status(),
      status({ state: "confirm", sas: "4821 0937" }),
      status({ state: "done" }),
    ]);
    const views: LinkView[] = [];
    const run = await startLink(f.client, { pollMs: 10, onView: (v) => views.push(v) });
    await vi.advanceTimersByTimeAsync(40);
    const last = await run.done;
    expect(last.status.state).toBe("done");
    expect(f.calls.filter((c) => c === "link")).toHaveLength(1);
    expect(views.map((v) => v.status.state)).toEqual(["waiting", "confirm", "done"]);
  });

  it("remembers that the number showed, so a late timeout reads as the second kind", async () => {
    const f = fake([
      status({ state: "confirm", sas: "4821 0937" }),
      status({ state: "failed", reason: "timeout" }),
    ]);
    const run = await startLink(f.client, { pollMs: 10, onView: () => undefined });
    await vi.advanceTimersByTimeAsync(20);
    const last = await run.done;
    expect(last.sawNumber).toBe(true);
    expect(linkEnd(last).text).toBe(LINK_TEXT.numberTimeout);
  });

  it("answers with accept and says whose no it was", async () => {
    const f = fake([status({ state: "confirm", sas: "1234 5678" })]);
    const run = await startLink(f.client, { pollMs: 1000, onView: () => undefined });
    await run.answer(false);
    expect(f.calls).toContain("answer false");
    const last = await run.done;
    expect(last.mine).toBe("nomatch");
    expect(linkEnd(last).text).toBe(LINK_TEXT.mismatchMine);
  });

  it("gives up with a plain reason after the daemon stops answering", async () => {
    const f = fake([status()], {
      "devices.linkStatus": async () => {
        throw new Error("gone");
      },
    });
    const run = await startLink(f.client, { pollMs: 10, onView: () => undefined });
    await vi.advanceTimersByTimeAsync(100);
    const last = await run.done;
    expect(last.status.state).toBe("failed");
    expect(linkEnd(last).text).toContain("Lost contact");
  });

  it("stops following when told to", async () => {
    const f = fake([status()]);
    const run = await startLink(f.client, { pollMs: 10, onView: () => undefined });
    run.stop();
    const before = f.calls.length;
    await vi.advanceTimersByTimeAsync(100);
    expect(f.calls.length).toBe(before);
  });

  it("lets the daemon's refusal through with its reason", async () => {
    const f = fake([status()], {
      "devices.link": async () => {
        throw new ConvenoError(RpcErrorCode.Conflict, "limit", "device_limit");
      },
    });
    await expect(startLink(f.client, { onView: () => undefined })).rejects.toMatchObject({
      reason: "device_limit",
    });
  });
});

describe("answering a request", () => {
  it("sends the answer for that request and returns the request as it is now", async () => {
    const seen: unknown[] = [];
    const request: LinkRequest = {
      requestId: "r1",
      deviceId: "01KB0000000000000000000009" as LinkRequest["deviceId"],
      name: "Dev-PC",
      since: "2026-12-12T10:00:00.000Z",
      state: "checking",
    };
    const client = {
      "devices.requestAnswer": async (p: unknown) => {
        seen.push(p);
        return request;
      },
    };
    expect(await answerRequest(client as never, "r1", "check")).toBe(request);
    expect(seen).toEqual([{ requestId: "r1", answer: "check" }]);
  });
});

describe("the words for how a link ends", () => {
  const view = (s: Partial<LinkStatus>, v: Partial<LinkView> = {}): LinkView => ({
    status: status({ state: "failed", ...s }),
    sawNumber: false,
    ...v,
  });
  const peer = { deviceId: "01KB0000000000000000000002" as never, name: "Office laptop" };

  it("names the computer that said no", () => {
    expect(linkEnd(view({ reason: "declined", peer })).text).toContain("Office laptop");
  });

  it("offers to try again, except when the plan is full or this computer was removed", () => {
    expect(linkEnd(view({ reason: "timeout" })).retry).toBe(true);
    expect(linkEnd(view({ reason: "device_limit" }))).toMatchObject({ retry: false, limit: true });
    expect(linkEnd(view({ reason: "removed" })).retry).toBe(false);
  });

  it("tells a check that failed apart from a plain stop", () => {
    expect(linkEnd(view({ reason: "failed" })).text).toBe(LINK_TEXT.checked);
    expect(linkEnd(view({ reason: "cancelled" }, { mine: "cancel" })).text).toBe(LINK_TEXT.stopped);
  });

  it("says why a link did not start", () => {
    const refusal = (reason: string) =>
      new ConvenoError(RpcErrorCode.Conflict, "x", reason as never);
    expect(linkStartText(refusal("device_limit"))).toMatchObject({ limit: true });
    expect(linkStartText(refusal("device_removed"))?.text).toBe(LINK_TEXT.removed);
    expect(linkStartText(new Error("x"))).toBeUndefined();
  });

  it("says what a linked computer saw happen to a request", () => {
    const r = (over: Partial<LinkRequest>): LinkRequest => ({
      requestId: "r1",
      deviceId: "01KB0000000000000000000009" as LinkRequest["deviceId"],
      name: "Dev-PC",
      since: "2026-12-12T10:00:00.000Z",
      state: "failed",
      ...over,
    });
    expect(requestEnd(r({ state: "done" }), false)).toContain("Dev-PC");
    expect(requestEnd(r({ reason: "cancelled" }), false)).toContain("Dev-PC");
    expect(requestEnd(r({ reason: "mismatch" }), true)).toContain("Nothing got linked");
    expect(requestEnd(r({ state: "taken" }), false)).toContain("another computer");
  });

  it("writes a name with its system, or the name alone", () => {
    expect(nameWithSystem("Dev-PC", "windows")).toBe("Dev-PC (Windows)");
    expect(nameWithSystem("Dev-PC")).toBe("Dev-PC");
  });

  it("lists the computers it linked to", () => {
    expect(linkedText(["Office laptop", "Home PC"])).toContain("Office laptop and Home PC");
  });
});

describe("wordsOf", () => {
  it("splits the number in groups", () => {
    expect(wordsOf("1234 5678")).toEqual(["1234", "5678"]);
  });
});
