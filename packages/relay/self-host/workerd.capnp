# Runs the relay on your own server with workerd, Cloudflare's open-source Workers runtime.
# Build first (pnpm --filter @conveno/relay build), then from packages/relay:
#
#   mkdir -p data
#   pnpm exec workerd serve self-host/workerd.capnp --directory-path data=data
#
# It listens on 127.0.0.1:8787 without TLS: put a reverse proxy in front of it.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "relay", worker = .relay),
    # Durable Object storage: one SQLite file per account under the `data` directory.
    (name = "data", disk = (writable = true)),
    # Outbound requests (the access-token JWKS) may only reach public addresses.
    (name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true))),
  ],
  sockets = [(name = "http", address = "127.0.0.1:8787", http = (), service = "relay")],
);

const relay :Workerd.Worker = (
  modules = [(name = "index.js", esModule = embed "../dist/index.js")],
  compatibilityDate = "2026-07-30",
  durableObjectNamespaces = [
    (className = "AccountRoom", uniqueKey = "conveno-relay-account-room", enableSql = true),
  ],
  durableObjectStorage = (localDisk = "data"),
  globalOutbound = "internet",
  bindings = [
    (name = "ACCOUNT_ROOM", durableObjectNamespace = "AccountRoom"),
    # Empty: the Conveno account service. See README.md.
    (name = "ACCOUNT_JWKS_URL", fromEnvironment = "ACCOUNT_JWKS_URL"),
    (name = "ACCOUNT_ISSUER", fromEnvironment = "ACCOUNT_ISSUER"),
    (name = "ACCOUNT_AUDIENCE", fromEnvironment = "ACCOUNT_AUDIENCE"),
    (name = "MIN_CLIENT_VERSION", fromEnvironment = "MIN_CLIENT_VERSION"),
  ],
);
