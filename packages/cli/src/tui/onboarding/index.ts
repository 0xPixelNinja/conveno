// Contract between the onboarding and the rest of the app (run.tsx only uses what is exported here).
export {
  createOnboardingDeps,
  needsOnboarding,
  type OnboardingDeps,
  type SignInResult,
  type StepIo,
  type StepResult,
  type ToolInfo,
  type ToolOption,
} from "./deps.js";
export { Onboarding } from "./onboarding.js";
export type { OnboardingProps, OnboardingResult } from "./props.js";
