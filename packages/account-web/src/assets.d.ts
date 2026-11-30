// wrangler.jsonc loads these files as text (`rules`, type "Text").
declare module "*.umd.min.js" {
  const source: string;
  export default source;
}

// The bindings `cloudflare:workers` and `cloudflare:test` expose as `env`.
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
  }
}
