/** Where the app opens. No Ink or React in here. */
import type { Ctx } from "../ctx.js";
import { needsOnboarding } from "./onboarding/index.js";

/** "welcome": the first-run onboarding. "tools": the onboarding at the tool list. "home": the switchboard. */
export type Start = "welcome" | "tools" | "home";

/**
 * `conveno setup` goes to the tool list. `conveno` goes to the onboarding when nothing is set up
 * yet, and home otherwise. When the check itself fails, home: it shows the problem in plain words.
 */
export async function chooseStart(ctx: Ctx, opts: { start?: "setup" } = {}): Promise<Start> {
  if (opts.start === "setup") return "tools";
  try {
    return (await needsOnboarding(ctx)) ? "welcome" : "home";
  } catch {
    return "home";
  }
}
