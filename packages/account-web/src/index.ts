import { createApp } from "./app.ts";
import { makeStripe } from "./billing.ts";

export { createApp } from "./app.ts";
export type { Env } from "./env.ts";

const app = createApp({ stripe: makeStripe, now: () => Date.now() });

export default {
  fetch: (request: Request, env: import("./env.ts").Env) => app.fetch(request, env),
} satisfies ExportedHandler<import("./env.ts").Env>;
