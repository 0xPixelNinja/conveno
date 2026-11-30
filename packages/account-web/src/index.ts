import { createApp } from "./app.ts";
import { makeStripe } from "./billing.ts";
import { runCleanup } from "./cleanup.ts";
import type { Env } from "./env.ts";

export { createApp } from "./app.ts";
export type { Env } from "./env.ts";

const app = createApp({ stripe: makeStripe, now: () => Date.now() });

export default {
  fetch: (request: Request, env: Env) => app.fetch(request, env),
  // The cron trigger in wrangler.jsonc. Logs counts only.
  scheduled: async (_controller: ScheduledController, env: Env) => {
    console.log("cleanup", JSON.stringify(await runCleanup(env.DB, Date.now())));
  },
} satisfies ExportedHandler<Env>;
