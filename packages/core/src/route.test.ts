import { describe, expect, it } from "vitest";
import {
  classifyRouteFailure,
  isStaleFailure,
  processStartTime,
  procStartTime,
  routeTracker,
  sameFingerprint,
} from "./route.js";

describe("classifyRouteFailure", () => {
  it("reads a missing command or config on stderr as another failure, not a gone conversation", () => {
    expect(classifyRouteFailure("", "sh: agy: command not found")).toBe("other");
    expect(classifyRouteFailure("", "Error: config file not found")).toBe("other");
    expect(classifyRouteFailure("config not found", "")).toBe("other");
    expect(classifyRouteFailure("", "NotFound")).toBe("other");
    expect(
      classifyRouteFailure(`{"error":"rpc error: code = NotFound desc = trajectory not found: x"}`),
    ).toBe("not_found");
  });
  it("takes a rejected token only from agy's answer in a specific form", () => {
    expect(classifyRouteFailure("", "HTTP 403 Forbidden")).toBe("other");
    expect(classifyRouteFailure("processed 4010 files, csrf docs")).toBe("other");
    expect(classifyRouteFailure("see error 4031 in the log")).toBe("other");
    expect(classifyRouteFailure("Invalid CSRF token")).toBe("unauthorized");
    expect(classifyRouteFailure("rpc error: code = PermissionDenied desc = nope")).toBe(
      "unauthorized",
    );
    expect(classifyRouteFailure("", "connect: connection refused")).toBe("refused");
  });
  it("tells a refused connection, a rejected token and an unknown conversation apart", () => {
    expect(classifyRouteFailure("dial tcp 127.0.0.1:43655: connect: connection refused")).toBe(
      "refused",
    );
    expect(
      classifyRouteFailure(
        "No connection could be made because the target machine actively refused it",
      ),
    ).toBe("refused");
    expect(classifyRouteFailure("HTTP 403 Forbidden")).toBe("unauthorized");
    expect(classifyRouteFailure("status 401")).toBe("unauthorized");
    expect(classifyRouteFailure("rpc error: code = NotFound desc = not_found")).toBe("not_found");
    expect(classifyRouteFailure("something else")).toBe("other");
    expect(isStaleFailure("other")).toBe(false);
    expect(isStaleFailure("refused")).toBe(true);
  });
});

describe("process start time", () => {
  const stat =
    "2401020 (agy serve) S 1 2401020 2401020 0 -1 4194560 1 0 0 0 5 3 0 0 20 0 12 0 98765432 1 2";
  it("reads field 22 of /proc/<pid>/stat, also with spaces in the name", () => {
    expect(procStartTime(stat)).toBe("98765432");
    expect(procStartTime("garbage")).toBeUndefined();
  });
  it("is Linux only, and undefined when it cannot be read", async () => {
    const readFile = async () => stat;
    expect(await processStartTime(1, { platform: "linux", readFile })).toBe("98765432");
    expect(await processStartTime(1, { platform: "darwin", readFile })).toBeUndefined();
    const fails = async () => {
      throw new Error("gone");
    };
    expect(await processStartTime(1, { platform: "linux", readFile: fails })).toBeUndefined();
  });
});

describe("routeTracker", () => {
  it("takes a route whose fingerprint changed, and keeps the old one when the source has none", async () => {
    let next: { value: number; fingerprint: { pid: number; instance: string } } | undefined = {
      value: 43655,
      fingerprint: { pid: 7, instance: "A" },
    };
    const r = routeTracker(async () => next);
    expect(await r.refresh()).toBe(true);
    expect(await r.refresh()).toBe(false);
    next = { value: 39481, fingerprint: { pid: 7, instance: "B" } };
    expect(await r.refresh()).toBe(true);
    expect(r.current?.value).toBe(39481);
    next = undefined;
    expect(await r.refresh()).toBe(false);
    expect(r.current?.value).toBe(39481);
    r.markStale("port 39481 refused");
    expect(r.state).toEqual({ state: "stale", reason: "port 39481 refused" });
  });
  it("tells a reused pid by its start time", () => {
    expect(sameFingerprint({ pid: 7, startTime: "1" }, { pid: 7, startTime: "2" })).toBe(false);
    expect(sameFingerprint({ pid: 7, startTime: "1" }, { pid: 7 })).toBe(true);
  });
});
