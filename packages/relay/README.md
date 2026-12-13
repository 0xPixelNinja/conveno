# @conveno/relay

The Conveno relay: a Cloudflare Worker with one Durable Object per account that carries end-to-end
encrypted envelopes between one person's devices. It sees ciphertext and routing metadata only.
Licence: AGPL-3.0-only (see `LICENSE`). It is not part of the npm package.

The wire protocol is in `packages/protocol/PROTOCOL.md` section 6, the cryptography in
`packages/crypto`.

## Access token contract

The account service's side of this contract is `packages/protocol/PROTOCOL.md` section 8. Every
connection presents the account's access token on the WebSocket upgrade:

```
GET /v1/connect
Upgrade: websocket
Authorization: Bearer <access token>
```

The access token is a JWT (RFC 7519) signed with an Ed25519 key published in the account
service's JSON Web Key Set (RFC 7517). The relay checks:

| What | Rule |
|---|---|
| Key set | `ACCOUNT_JWKS_URL`, default `https://api.conveno.dev/api/auth/jwks`. Keys are cached and refetched for an unknown `kid`, so they can rotate without a relay deploy. |
| `alg` | `EdDSA` (Ed25519) only, which rules out `none`, `HS*` and algorithm confusion (RFC 8725 sections 2.1 and 3.1). |
| `kid` | required, and the `kid` of a key in the set. Without it a set with one key would match any token. |
| `typ` | absent or `JWT`. Any other type is refused (RFC 8725 section 3.11). |
| `iss` | equals `ACCOUNT_ISSUER`, default `https://api.conveno.dev` |
| `aud` | contains `ACCOUNT_AUDIENCE`, default `conveno` |
| `exp` | required, in the future, 30 seconds of clock leeway |
| `sub` | required: the user id, a non-empty string of at most 128 characters. One Durable Object per `sub`. |
| `plan` | required: `"free"` or `"pro"`. Both connect. |
| `mdv` | optional: how many devices the account may link (1 to 64). Without it, 2 for `free` and 64 for `pro`. A new device past the limit gets `device_limit`; known devices keep connecting, but with more active devices than the limit only the most recently connected ones do, and the rest get `device_limit`. |
| `did` | required: the relay device id the login is bound to. The hello must name it. |
| `iat` | required. After a reset, only a later second than the reset's connects. |
| `rep` | required: the account's relay epoch (count of device resets). One below the last reset's is refused. |

Answers before the upgrade are JSON `{ "error": { "code": "...", "message": "..." } }`:

| HTTP | `code` | When |
|---|---|---|
| 401 | `unauthorized` | No bearer token, bad signature, unknown key, wrong algorithm, no `kid`, another `typ`, wrong issuer or audience, missing claims |
| 401 | `token_expired` | `exp` passed. The client should refresh the token and reconnect. |
| 403 | `plan_required` | No longer sent. Older relays sent it when `plan` was not `"pro"` |
| 426 | `upgrade_required` | The token is valid but the request was not a WebSocket upgrade |

The token is checked before the upgrade header, so a client whose upgrade failed can repeat the
request without `Upgrade` to learn the reason. The daemon does this.

The relay closes a connection when its token's `exp` passes (`error` frame `token_expired`, close
code 4001), so a downgrade or a revoked login loses access within the token's lifetime. The daemon
then reconnects with a renewed token. The relay never sees the refresh token.

## What it stores

Per account, in the Durable Object's SQLite storage:

- `devices`: device id, the device's Ed25519 public key, first and last seen time.
- `queue`: envelopes waiting for an offline device: id, sender and recipient device id, size,
  enqueue time and the ciphertext frame. Deleted on `ack` or after 7 days.
- `kv`: the signed device list and what the relay derives from it (members, keys, revoked ids,
  head and length), the account id, and the epoch and time of the last reset. After the account is
  deleted, only a `deleted` marker.
- `account_revoke`: revoked device ids not yet reported to the account service (only with the
  `ACCOUNT` binding, below).

The relay stores a new list only if it comes from an active member, strictly extends the stored
one and its new entries verify, so the list has one history (PROTOCOL.md section 6.4). Revoked
devices are disconnected, lose their queues and are refused from then on. Only members get the
list; other devices get its head and length. A device outside the list can also send a `join`
with a web add: the entry must be the next one of the list, add that device under its bound key and
verify with a passkey approver.

A device that has not connected for 30 days stops counting against the limit and loses its queue.
Its id stays bound to its key, so nobody else can take it.

No IP addresses, no message content, no logs.

## Limits

In `src/limits.ts`: per recipient device, a queue of 1,000 envelopes and 32 MiB, and 100 envelopes
and 8 MiB from any one sender; 7 days in the queue; 64 active devices per account; 120 frames
burst, then 20 per second per device; 16 connections per account in the handshake, each closed
after 10 seconds; frames up to 512 KiB of base64 ciphertext. Per account, 2,000 non-ephemeral envelopes per UTC day on free and 20,000 on pro.

## Account service hooks

Both are optional. A relay without them works on its own.

- `ACCOUNT` service binding: when a stored list changes, the relay calls
  `revokeDevices(accountId, [{ deviceId, listedAt }])`,
  `addDevices(accountId, [{ deviceId, listedAt, via }])` (`via` is `"computer"` or `"web"`) and
  `approvers(accountId, [{ approverId, credentialId, active }])` on it, and retries each every
  minute until it succeeds. Without the binding nothing is reported.
- `AccountAdmin` entrypoint: a Worker bound to it can call `resetAccount(accountId, epoch)` (forget
  the device list, queues and key bindings, disconnect every device, refuse older tokens),
  `raiseEpoch(accountId, epoch)` (refuse older tokens, keep the list) and
  `deleteAccount(accountId)` (delete everything and refuse later connections). Named entrypoints
  are reachable only through a service binding.

## Self-hosting

Build the bundle first:

```sh
pnpm --filter @conveno/relay build   # bundles @conveno/crypto and @conveno/protocol from their sources
```

By default the relay accepts access tokens from the Conveno account service. Set
`ACCOUNT_JWKS_URL`, `ACCOUNT_ISSUER` and `ACCOUNT_AUDIENCE` to use your own. `MIN_CLIENT_VERSION`
turns away older clients (PROTOCOL.md, relay versions); `wrangler.jsonc` sets it to `0.2.7`, the
first version that links with the compare number and web approval.
Web approval also needs an approve page. Set `CONVENO_APPROVE_ORIGIN` on each client to its origin.

Then point each daemon at your relay, for example
`CONVENO_RELAY_URL=wss://relay.example.com/v1/connect`.

### On Cloudflare Workers

`wrangler.jsonc` is a working starting point. Set the variables there, then:

```sh
pnpm --filter @conveno/relay deploy
```

### On your own server

`self-host/workerd.capnp` runs the same bundle with
[workerd](https://github.com/cloudflare/workerd), the open-source Workers runtime, which has
builds for Linux, macOS and Windows. Durable Object storage is SQLite files in a directory you
choose. The variables are read from the environment.

```sh
cd packages/relay
mkdir -p data
pnpm exec workerd serve self-host/workerd.capnp --directory-path data=data
```

It listens on `127.0.0.1:8787` without TLS. Put a reverse proxy in front of it that terminates TLS
for your domain and passes WebSocket upgrades through. `src/self-host.test.ts` runs this config in
CI.

## Development

```sh
pnpm --filter @conveno/relay build     # bundles dist/index.js for workerd
pnpm --filter @conveno/relay test      # runs the built Worker in workerd
```

The tests use a SQLite-backed Durable Object and real WebSockets, sign tokens with a throwaway
Ed25519 key, and also run the daemon's relay client against the relay. `pnpm test` from the
repository root builds the packages the tests import first.

References: [Durable Objects WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/),
[SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
[Service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/),
[jose](https://github.com/panva/jose).
