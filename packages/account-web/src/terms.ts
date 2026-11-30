import type { Interval } from "./billing.ts";

export const TERMS_URL = "https://conveno.dev/terms/";
export const PRIVACY_URL = "https://conveno.dev/privacy/";

/** What each plan costs, as shown to the customer. The Stripe prices must match (`stripe-catalog.ts`). */
const PLAN_TEXT: Record<Interval, { price: string; period: string }> = {
  monthly: { price: "$6", period: "month" },
  yearly: { price: "$60", period: "year" },
};

/** The auto-renewal sentence on the account page, beside the subscribe buttons. */
export const RENEWAL_NOTICE =
  "Renews automatically at $6 a month (or $60 a year) until you cancel. Cancel any time in the billing portal. The 14-day trial needs no card and ends on its own unless you add one; a card added during the trial is charged when the trial ends.";

/** Shown next to the Checkout submit button. Stripe allows 1,200 characters. */
export function checkoutRenewalText(interval: Interval, trial: boolean): string {
  const { price, period } = PLAN_TEXT[interval];
  const start = trial
    ? `Your 14-day trial is free. If you add a card, it is charged ${price} when the trial ends. Without a card, the trial ends and you are not charged. `
    : `You are charged ${price} today. `;
  return `${start}Conveno Pro renews automatically every ${period} at ${price} until you cancel. Cancel any time in the billing portal on your account page.`;
}
