import { createApp } from "./app.ts";
import { type Deps, deleteAccount } from "./auth.ts";
import { makeStripe } from "./billing.ts";
import { runCleanup } from "./cleanup.ts";
import { drainOutbox, makeTransport, runInactiveAccounts } from "./email.ts";
import type { Env } from "./env.ts";

export { createApp } from "./app.ts";
export type { Env } from "./env.ts";

const deps: Deps = { stripe: makeStripe, now: () => Date.now() };
const app = createApp(deps);

/**
 * The first cron in wrangler.jsonc ("17 3 * * *") does cleanup, inactive accounts, then email.
 * The one named here only sends email. Every D1 and fetch call counts toward the Free plan's 50 subrequests per run:
 * this run does about 25 for cleanup and deletions plus at most 16 sends; a send-only run does 3
 * plus at most 40. The daily cap is kept in D1, so the runs share it.
 */
export const SEND_ONLY_CRON = "17 9,15,21 * * *";

export default {
  fetch: (request: Request, env: Env) => app.fetch(request, env),
  // The cron triggers in wrangler.jsonc. Logs counts only.
  scheduled: async (controller: ScheduledController, env: Env) => {
    const nowMs = Date.now();
    const maintenance = controller.cron !== SEND_ONLY_CRON;
    if (maintenance) {
      console.log("cleanup", JSON.stringify(await runCleanup(env.DB, nowMs)));
      console.log(
        "inactive",
        JSON.stringify(
          await runInactiveAccounts(env.DB, (id) => deleteAccount(env, deps, id), nowMs),
        ),
      );
    }
    console.log(
      "email",
      JSON.stringify(
        await drainOutbox(env, makeTransport(env), { nowMs, maxSends: maintenance ? 16 : 40 }),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
