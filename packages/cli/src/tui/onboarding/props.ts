import type { OnboardingDeps } from "./deps.js";

/** How the onboarding ended. "home": open the switchboard. "quit": leave the app. */
export type OnboardingResult = "home" | "quit";

export interface OnboardingProps {
  /** Side effects, real or fake (tests). */
  deps: OnboardingDeps;
  /** "welcome" for a first run; "tools" when started from `conveno setup` or the home menu. */
  start: "welcome" | "tools";
  onDone(result: OnboardingResult): void;
  /** How long one tool may take before the screen says it is still being checked. */
  slowMs?: number;
  /** How long ctrl+c waits for the step that is running before it gives up on it. */
  stopWaitMs?: number;
  /**
   * Filled in with the function that stops the setup on ctrl+c: it resolves with the line to print
   * once the app has closed, or nothing when there is nothing to stop.
   */
  stopRef?: { current: (() => Promise<string | undefined>) | undefined };
}
