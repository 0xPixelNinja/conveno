// Contract between the onboarding and the rest of the app. The onboarding builder fills these in;
// run.tsx (owned by the home builder) only uses what is declared here.
import type { ReactElement } from "react";
import type { Ctx } from "../../ctx.js";

/** How the onboarding ended. "home": open the switchboard. "quit": leave the app. */
export type OnboardingResult = "home" | "quit";

export interface OnboardingProps {
  /** Side effects, real or fake (tests). */
  deps: OnboardingDeps;
  /** "welcome" for a first run; "tools" when started from `conveno setup` or the home menu. */
  start: "welcome" | "tools";
  onDone(result: OnboardingResult): void;
}

/** Everything the onboarding does to the outside world. Filled in by the onboarding builder. */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by the onboarding work
export interface OnboardingDeps {}

/** True when no CLI has Conveno set up yet: `conveno` opens the onboarding instead of home. */
export async function needsOnboarding(_ctx: Ctx): Promise<boolean> {
  throw new Error("not implemented yet");
}

/** The real side effects for `ctx`. */
export function createOnboardingDeps(_ctx: Ctx): OnboardingDeps {
  throw new Error("not implemented yet");
}

/** The onboarding screens. */
export function Onboarding(_props: OnboardingProps): ReactElement {
  throw new Error("not implemented yet");
}
