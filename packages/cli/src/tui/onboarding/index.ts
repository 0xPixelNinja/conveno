// Contract between the onboarding and the rest of the app (run.tsx only uses what is exported here).
export { createOnboardingDeps, needsOnboarding, type OnboardingDeps } from "./deps.js";
export { Onboarding } from "./onboarding.js";
export type { OnboardingResult } from "./props.js";
