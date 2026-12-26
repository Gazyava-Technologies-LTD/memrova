# Client API

Use `x-memrova-protocol: 1` on every `/v1` request. Authenticate device requests with the bearer grant returned once at pairing. Owner password login returns a 15-minute bearer token for administration. Browser sessions use Secure HttpOnly SameSite=Strict cookies plus an independent CSRF header. Keep these values out of logs.

An authenticated GET to `/v1/openapi.json` describes the HTTP API, including optional browser endpoints and SSE. The TypeScript client is available via the local package export `memrova/sdk`. The [SDK guide](sdk.md) covers pairing, typed methods, errors, and the third-party adapter example.

```ts
import { Client } from 'memrova/sdk'

export async function inspect(client: Client, project: string, branch: string) {
  const stream = 'project:' + project
  const sources = await client.search(stream, { branch, query: 'JSONL' })
  const packet = await client.getContext(stream, { branch, budget: 3000 })
  return { sources, packet }
}
```

Use a stable operation ID when retrying a request. Separate immutable message identifiers from operation IDs. A user correction creates another version. Agent writes can only claim inferred, unverified or outdated status. Check the receipt even for HTTP 200. A sync push does not advance the pull cursor. A job POST to `/v1/jobs` accepts an owner-supplied unique id, stream and branch for local concept indexing. Poll GET `/v1/jobs/{id}` until completion. Browser context receipts distinguish preparation from HTTP transmission. They cannot establish that an agent used the text.

## Sign-in and offline recovery

Telegram is opt-in. Configure a trusted HTTPS origin with `server start --web --cert FILE --key FILE --url https://panel.example --telegram-owner NUMERIC_ID`. Verify the numeric ID independently first. Enter the bot token at the hidden prompt. Only that ID in a private chat can use the bot. Memrova sends no conversation text or backup files through Telegram. Telegram is unavailable with `--local`.

The default `password` mode allows normal owner login and testing both Telegram flows. For a one-time link send `/login` to the bot and confirm the fragment in the browser within 60 seconds. For Mini App use `/mini` and sign in from the button. The server validates Telegram's signed data, owner and freshness. A successful login authorizes the corresponding mode switch for ten minutes. A CLI-issued ticket cannot serve as evidence of Telegram access.

Before switching, keep access to the server filesystem and owner password. Stop the server, run one command below in the same server home, enter the owner password and restart with the same Telegram identity and HTTPS origin.

```sh
memrova admin web mode link
memrova admin web mode mini
```

Link mode only accepts single-use tickets. Mini mode only accepts fresh validated Mini App data. Both disable password-based HTTP owner token issuance, including CLI owner commands that use it. Existing paired device grants are independent. Changing the Telegram binding in an exclusive mode prevents startup. The panel reads the active policy through `GET /v1/web/mode`.

To recover when the bot is unavailable, stop the server, run `memrova admin web mode password --home DIR`, then restart. This clears pending login links. In link or password mode the stopped server can also issue a single-use ticket with `memrova admin login-link --offline --home DIR --url https://panel.example`. Restart and use it within 60 seconds. Keep the returned URL private. Online `admin login-link` uses owner password login and requires password mode.

Run `node tests/web-modes.mjs` after building both the backend and web client. The test uses Fastify injection and synthetic signed input. No Telegram account, live bot or public server was used. Hosted Mini App behavior remains unverified.

## Backup operations

See [live backups](operations.md#scheduled-and-manual-online-backups) for the owner API, CLI and Telegram command. [Security notifications](telegram-notifications.md) are disabled by default.
