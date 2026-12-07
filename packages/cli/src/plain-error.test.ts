import { NO_ORCHESTRATOR_MESSAGE, unknownRecipientMessage } from "@conveno/core";
import { describe, expect, it } from "vitest";
import { plainError } from "./fmt.js";

const path = "/conveno/state.json";

describe("plainError", () => {
  describe.each([
    {
      code: "EACCES",
      withPath: `Conveno has no permission to use ${path}.`,
      withoutPath: "Conveno has no permission to use a file it needs.",
    },
    {
      code: "EPERM",
      withPath: `Conveno has no permission to use ${path}.`,
      withoutPath: "Conveno has no permission to use a file it needs.",
    },
    {
      code: "ENOENT",
      withPath: `${path} does not exist.`,
      withoutPath: "A file or folder does not exist.",
    },
    {
      code: "ENOSPC",
      withPath: "The disk is full.",
      withoutPath: "The disk is full.",
    },
    {
      code: "EROFS",
      withPath: `${path} is read-only.`,
      withoutPath: "The location is read-only.",
    },
    {
      code: "EISDIR",
      withPath: `${path} is not the kind of entry Conveno expected.`,
      withoutPath: "A path is not the kind of entry Conveno expected.",
    },
    {
      code: "ENOTDIR",
      withPath: `${path} is not the kind of entry Conveno expected.`,
      withoutPath: "A path is not the kind of entry Conveno expected.",
    },
    {
      code: "EMFILE",
      withPath: "Too many files are open.",
      withoutPath: "Too many files are open.",
    },
  ])("$code", ({ code, withPath, withoutPath }) => {
    it("formats the error with a path", () => {
      expect(plainError(Object.assign(new Error(), { code, path }))).toBe(withPath);
    });

    it("formats the error without a path", () => {
      expect(plainError(Object.assign(new Error(), { code }))).toBe(withoutPath);
    });
  });

  it("formats an unknown errno code", () => {
    const error = Object.assign(new Error("Operation failed"), { code: "EWHATEVER" });
    expect(plainError(error)).toBe("The system refused an operation (EWHATEVER).");
  });

  it.each([new TypeError(), new RangeError(), new ReferenceError()])(
    "formats %s as an internal error",
    (error) => {
      expect(plainError(error)).toBe("Conveno hit an internal error.");
    },
  );

  it("formats a non-Error value", () => {
    expect(plainError("failure")).toBe("Something unexpected stopped the command.");
  });

  it("rewrites the orchestrator role and command", () => {
    expect(plainError(new Error(NO_ORCHESTRATOR_MESSAGE))).toBe(
      "No session is the lead yet. Run conveno lead <session>.",
    );
  });

  it("removes the list_sessions hint", () => {
    expect(plainError(new Error(unknownRecipientMessage("worker")))).toBe(
      'No session named "worker".',
    );
  });

  it("rewrites the daemon prefix and removes the autoStart hint", () => {
    const error = new Error(
      'No Conveno daemon is listening at localhost:4321. Run "conveno daemon start", or enable autoStart.',
    );
    expect(plainError(error)).toBe(
      'Conveno\'s background service is not listening at localhost:4321. Run "conveno daemon start".',
    );
  });

  it("leaves one trailing period after removing the autoStart hint", () => {
    expect(plainError(new Error("The service is unavailable. Or enable autoStart."))).toBe(
      "The service is unavailable.",
    );
  });

  it("passes through a message with a code that is not an errno", () => {
    const error = Object.assign(new Error("Configuration is invalid."), { code: "E_CONFIG" });
    expect(plainError(error)).toBe("Configuration is invalid.");
  });

  it("omits the raw errno message and stack trace", () => {
    const error = Object.assign(new Error(`EACCES: permission denied, open '${path}'`), {
      code: "EACCES",
      path,
    });
    expect(plainError(error)).toBe(`Conveno has no permission to use ${path}.`);
  });
});
