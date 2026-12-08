import { AccountError, ConvenoError } from "@conveno/core";
import { ERROR_REASONS, RELAY_STATES, RpcErrorCode } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { ACCOUNT_TEXT, REASON_TEXT, reasonOf, relayReason, swapText } from "./util.js";

const noCommands = (text: string): void => {
  expect(text).not.toMatch(/\bconveno [a-z]/);
  expect(text).not.toMatch(/npm |[—–!]/);
};

describe("reasonOf", () => {
  it("has app wording for every error reason, with no commands in it", () => {
    for (const r of ERROR_REASONS) {
      const text = REASON_TEXT[r];
      expect(text, r).toBeTruthy();
      noCommands(text);
    }
  });

  it("uses that wording instead of the daemon's command-style message", () => {
    for (const r of ERROR_REASONS) {
      const e = new ConvenoError(RpcErrorCode.Conflict, 'Run "conveno devices".', r);
      expect(reasonOf(e)).toBe(REASON_TEXT[r]);
    }
  });

  it("points a sign-in problem at the app", () => {
    expect(reasonOf(new AccountError("not_logged_in", "Not logged in. Run conveno login."))).toBe(
      ACCOUNT_TEXT.not_logged_in,
    );
    const expired = reasonOf(new AccountError("session_expired", "Run conveno login."));
    expect(expired).toContain("Other computers");
    noCommands(expired);
  });

  it("keeps the message of an error that has no reason", () => {
    expect(reasonOf(new Error("The disk is full.\nmore"))).toBe("The disk is full.");
    expect(reasonOf(new ConvenoError(RpcErrorCode.NotFound, "No session."))).toBe("No session.");
    expect(reasonOf(undefined, "Oops.")).toBe("Oops.");
  });
});

describe("relayReason", () => {
  it("says plainly why the link to other computers is off", () => {
    for (const s of ["logged_out", "unpaired", "upgrade_required"] as const) {
      const text = relayReason(s, 'Run "conveno login".');
      expect(text, s).toBeTruthy();
      noCommands(text as string);
    }
  });

  it("falls back to the daemon's own detail for other states", () => {
    const other = RELAY_STATES.find((s) => s === "disconnected");
    expect(relayReason(other ?? "disconnected", "Retrying.")).toBe("Retrying.");
  });
});

describe("swapText", () => {
  it("says what moved and leaves out zero parts", () => {
    expect(swapText({ name: "codex-api", helpers: 3, messages: 2 })).toBe(
      "codex-api leads now. 3 helpers and 2 unread reports moved to it.",
    );
    expect(swapText({ name: "codex-api", helpers: 1, messages: 1 })).toBe(
      "codex-api leads now. 1 helper and 1 unread report moved to it.",
    );
    expect(swapText({ name: "codex-api", helpers: 2, messages: 0 })).toBe(
      "codex-api leads now. 2 helpers moved to it.",
    );
    expect(swapText({ name: "codex-api", helpers: 0, messages: 4 })).toBe(
      "codex-api leads now. 4 unread reports moved to it.",
    );
    expect(swapText({ name: "codex-api", helpers: 0, messages: 0 })).toBe("codex-api leads now.");
    expect(swapText({ name: "codex-api", helpers: 1, messages: 2, tasks: 2, needs: 1 })).toBe(
      "codex-api leads now. 1 helper, 2 open tasks, 1 question and 2 unread reports moved to it.",
    );
    expect(swapText({ name: "codex-api", helpers: 0, messages: 0, tasks: 1 })).toBe(
      "codex-api leads now. 1 open task moved to it.",
    );
  });
});
