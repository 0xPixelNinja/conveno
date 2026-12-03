# @conveno/relay

The Conveno relay: a Cloudflare Worker with one Durable Object per account that carries
end-to-end encrypted envelopes between one person's devices. It is part of Conveno Pro. It sees
ciphertext and routing metadata only. Licence: AGPL-3.0-only (see `LICENSE`); it is not part of the
npm package.

To point the CLI at your own relay, set `CONVENO_RELAY_URL` where the daemon runs. See
[Self-hosting](../account-web/README.md#self-hosting) for the account server.

The wire protocol is `packages/protocol/PROTOCOL.md` section 6. The cryptography is in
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
| Key set | `ACCOUNT_JWKS_URL`, default `https://api.conveno.dev/api/auth/jwks` (the Better Auth JWT plugin's endpoint). Keys are cached per isolate and refetched for an unknown `kid`, so keys can rotate without a relay deploy. |
| `alg` | `EdDSA` only (Ed25519, what the account service signs with). Pinning one algorithm rules out `none`, `HS*` and algorithm confusion (RFC 8725 sections 2.1 and 3.1). |
| `kid` | required, and the `kid` of a key in the set. Without it a set with one key would match any token. |
| `typ` | absent (Better Auth sets none on access tokens) or `JWT`. Any other type, such as Better Auth's session cookie cache (`better-auth.session-cache+jwt`), is refused (RFC 8725 section 3.11). |
| `iss` | equals `ACCOUNT_ISSUER`, default `https://api.conveno.dev` |
| `aud` | contains `ACCOUNT_AUDIENCE`, default `conveno` |
| `exp` | required, in the future, 30 seconds of clock leeway |
| `sub` | required: the user id, a non-empty string of at most 128 characters. One Durable Object per `sub`. |
| `plan` | required: `"free"` or `"pro"`. Only `"pro"` connects. |
| `did` | required: the relay device id the login is bound to. The hello must name it. |
| `iat` | required. After a reset, only a later second than the reset's connects. |
| `rep` | required: the account's relay epoch (count of device resets). One below the last reset's is refused. |

Answers before the upgrade are JSON `{ "error": { "code": "...", "message": "..." } }`:

| HTTP | `code` | When |
|---|---|---|
| 401 | `unauthorized` | No bearer token, bad signature, unknown key, wrong algorithm, no `kid`, another `typ`, wrong issuer or audience, missing claims |
| 401 | `token_expired` | `exp` passed. The client should refresh the token and reconnect. |
| 403 | `plan_required` | `plan` is not `"pro"` |
| 426 | `upgrade_required` | The token is valid but the request was not a WebSocket upgrade |

The token is checked before the upgrade header, so a client whose upgrade failed (browsers and Node
do not expose the HTTP status of a failed upgrade) repeats the request without `Upgrade` to learn
the reason. The daemon does this.

The relay closes a connection when its token's `exp` passes (`error` frame `token_expired`, close
code 4001), so a downgrade or a revoked login loses relay access within the token's lifetime (15
minutes). The daemon then reconnects with a renewed token (`currentAccessToken` in
`@conveno/core`, which reads `<data dir>/account.json` and refreshes through the account service).
The relay never sees the refresh token.

## What it stores

Per account (in the Durable Object's SQLite storage):

- `devices`: device id, the device's Ed25519 public key (the key the device list gives it, or for a
  device outside the list the first key that proves the id), first and last seen time.
- `queue`: envelopes waiting for an offline device: id, sender and recipient device id, size,
  enqueue time and the frame itself (ciphertext). Deleted on `ack` or after 7 days.
- `kv`: the account's signed device list (`list`), and what the relay derives from it
  (`list_state`: members and their keys, revoked ids, head and length); the account id; the
  epoch and time of the owner's last reset (`epoch`, `reset_at`), which decide which access tokens
  are refused; and, once the account is deleted, only a `deleted` marker. The relay
  stores a new list only if it comes from an active member, strictly extends the stored one and its
  new entries verify, so the list has one history (PROTOCOL.md section 6.4). Revoked devices are in
  the list itself; their connections are closed, their queues dropped, and their ids refused from
  then on. Only members get the list; other devices get its head and length.
- `account_revoke`: revoked device ids the account service has not yet confirmed. The relay tells
  it through the `ACCOUNT` service binding (its `RelayHooks` entrypoint) and retries every minute.

The Worker also exports the `AccountAdmin` entrypoint, which only the account service reaches
(through a service binding, never the internet): `resetAccount(accountId, epoch)` is the owner's
"reset devices". The room then forgets the list, the queues and the key bindings, disconnects every
device and refuses tokens with an older epoch or from the reset's second or before. A reset also
lifts the `deleted` marker of a deletion that stopped part way. `raiseEpoch(accountId, epoch)`
runs when the owner deletes a passkey: the room refuses tokens with an older epoch and closes the
connections opened with one, keeping the list. `deleteAccount(accountId)` runs when the account
is deleted: the room closes every connection, deletes all its rows and keeps a marker that
refuses every later connection.

A device that has not connected for 30 days stops counting against the limit and loses its queue,
when a new device binds or on the next alarm. Its id stays bound to its key, so nobody else can
take it. Connections need a token whose `did` claim is the device id in the hello, and envelopes
are carried only between active members of the list.

No IP addresses, no session or message content, no logs. Workers Logs (observability) is off in
`wrangler.jsonc`.

## Limits

In `src/limits.ts`: a queue of 1,000 envelopes and 32 MiB per recipient device, and of 100 envelopes
and 8 MiB from any one sender to one recipient, 7 days; 64 active devices per account, idle ones
not counted after 30 days; 120 frames burst, 20 per second per device; 16 connections per account still
in the handshake, each closed after 10 seconds; frames up to the envelope maximum (512 KiB of base64
ciphertext).

## Development

```sh
pnpm --filter @conveno/relay build     # bundles dist/index.js for workerd
pnpm --filter @conveno/relay test      # builds, then runs the Worker in workerd through Miniflare
```

The tests run the built bundle with Miniflare (a SQLite-backed Durable Object, real WebSockets),
sign tokens with a throwaway Ed25519 key and serve its JWKS through Miniflare's `outboundService`.
They also run the daemon's own relay client (`RelayConnection` from `@conveno/daemon`) against it.
The idle-device test keeps the Durable Object's storage on disk (`durableObjectsPersist`), ages a
device's `last_seen` in the SQLite file between two Miniflare runs, and checks the next binding
prunes it. `pnpm test` from the repository root builds the packages the tests import first.

## Deploying (not done by CI)

`wrangler.jsonc` deploys the Worker `conveno-relay` on the custom domain `relay.conveno.dev`, with
the `AccountRoom` Durable Object class (SQLite storage, migration `v1`).

1. Put `conveno.dev` on Cloudflare (the zone must be in the same account).
2. Create an API token for the deploy, from the **Edit Cloudflare Workers** template, limited to
   that account and the `conveno.dev` zone. It needs:
   - Account, **Workers Scripts: Edit** (upload the script, apply Durable Object migrations)
   - Account, **Account Settings: Read** (wrangler reads the account)
   - Zone `conveno.dev`, **Workers Routes: Edit** (the route)
   - Zone `conveno.dev`, **DNS: Edit** (a custom domain creates its DNS record and certificate)
3. Check the `vars` in `wrangler.jsonc` against the account service: `ACCOUNT_JWKS_URL`,
   `ACCOUNT_ISSUER` and `ACCOUNT_AUDIENCE` (`conveno`, PROTOCOL.md section 8).
   `MIN_CLIENT_VERSION` stays empty unless the relay must turn away older devices (PROTOCOL.md,
   relay versions).
4. `pnpm --filter @conveno/relay build && pnpm --filter @conveno/relay deploy` with
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set.
5. Add a WAF rate-limiting rule for `relay.conveno.dev/v1/connect` per IP, so floods of bad tokens
   are stopped before the Worker. The per-device limits only start after authentication.

References: [Durable Objects WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/),
[SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
[Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/),
[API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/),
[Custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/),
[jose](https://github.com/panva/jose).
