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

Telegram is opt-in. Starting the HTTPS web server with an explicit HTTPS public origin in `--url` and `--telegram-owner NUMERIC_ID` prompts privately for the bot token. Use this only after independently confirming the owner's numeric ID. Only the matching private chat may request a short-lived sign-in link and limited status counts. Password sign-in remains available. Exclusive Mini App mode, in-panel owner pairing and live bot testing are pending. A server owner can also request a fresh fragment link via `admin login-link`.
