import type { OnboardingDeps } from "./deps.js";

/** How the onboarding ended. "home": open the switchboard. "quit": leave the app. */
export type OnboardingResult = "home" | "quit";

export interface OnboardingProps {
  /** Side effects, real or fake (tests). */
  deps: OnboardingDeps;
  /** "welcome" for a first run; "tools" when started from `conveno setup` or the home menu. */
  start: "welcome" | "tools";
  onDone(result: OnboardingResult): void;
}
