import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSessionId } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_HINT_FOLDER, SESSION_HINT_MAX_AGE_MS, sessionHint } from "./session-hint.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "conveno-hint-"));
  dirs.push(d);
  return d;
};

describe("sessionHint", () => {
  it("gives back the id written for the same window", async () => {
    const dir = fresh();
    const id = newSessionId();
    await sessionHint(dir, "claude", 42, "/w").write(id);
    expect(await sessionHint(dir, "claude", 42, "/w").read()).toBe(id);
    expect(await sessionHint(dir, "claude", 43, "/w").read()).toBeUndefined();
    expect(await sessionHint(dir, "claude", 42, "/x").read()).toBeUndefined();
    expect(await sessionHint(dir, "codex", 42, "/w").read()).toBeUndefined();
  });

  it("ignores an old hint", async () => {
    const dir = fresh();
    const h = sessionHint(dir, "claude", 42, "/w");
    await h.write(newSessionId());
    expect(await h.read(Date.now() + SESSION_HINT_MAX_AGE_MS + 60_000)).toBeUndefined();
    expect(SESSION_HINT_FOLDER).toBe("session-hints");
    utimesSync(join(dir, SESSION_HINT_FOLDER), new Date(), new Date());
  });
});
