# TypeScript SDK

The `memrova/sdk` export is part of the local alpha package. It runs on Node.js and supports the HTTPS server and HTTP on loopback. Import it from a built checkout or an installed local package.

```ts
import { ApiError, Client } from 'memrova/sdk'

const client = new Client(serverUrl, deviceToken)
const stream = 'project:demo'

try {
  const result = await client.search(stream, { branch: 'main', query: 'JSONL' })
  const packet = await client.getContext(stream, { branch: 'main', budget: 3000 })
  console.log({ matches: result.memories.hits.length, state: packet.state })
} catch (error) {
  if (error instanceof ApiError) {
    console.error(error.statusCode, error.code, error.requestId)
  } else {
    throw error
  }
}
```

A device uses the token from `new Client(url).claim(name, oneTimeCode)`. The owner issues the code using `issuePairing()` on the client returned by `login(password)`. Owner sessions expire after 15 minutes. Keep tokens and pairing codes in a trusted credential store. `health()` works without authentication. `capabilities()` and `getOpenApi()` require authentication.

| Workflow              | Methods                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Device enrollment     | `login`, `issuePairing`, `claim`, `listDevices`, `revokeDevice`                                                                          |
| Projects              | `listProjects`, `createProject`, `bindProject`                                                                                           |
| Sync                  | `pull`, `push`, `events`                                                                                                                 |
| History               | `listConversations`, `listMessages`, `messages`                                                                                          |
| Memory and work state | `search`, `getContext`, `getContextStatus`, `remember`, `update`, `listMemoryVersions`, `resolveConflict`, `saveHandoff`, `listHandoffs` |
| Owner workflows       | `createJob`, `getJob`, `getAnalytics`, `previewDeletion`, `confirmDeletion`, `createLoginLink`                                           |

`previewDeletion` also accepts a device token. The owner confirms a current preview with the owner password. `createLoginLink` requires the optional web server. The OpenAPI document also describes cookie and CSRF authentication for browser sessions and the owner endpoints used for manual context export. `request<T>()` allows direct JSON calls when an endpoint has no convenience method, and accepts an `AbortSignal` as the fifth argument.

`listConversations`, `listMessages`, and `listMemoryVersions` return `{ items, cursor }`. Pass the cursor back with the same stream and resource ID until the server returns `null`. `messages()` is an async iterator over a conversation. Paginated messages include a decoded JSON payload which can contain legacy data. Search message payloads are JSON strings. Sync pull events use the typed `HistoryMessage` payload for `kind: 'message'`.

Call `pull` before `push` to obtain the epoch and deletion barrier. Resume a pull using both the epoch and cursor. An SSE connection from `events(signal)` yields UTF-8 bytes with `change` events and heartbeat comments. Treat a change as a signal to pull. Pass an abort signal or cancel the reader when finished.

HTTP errors expose `statusCode`, `code`, `requestId`, `retryable`, and `retryAfter` in seconds when provided. An HTTP 200 write still yields a receipt for each operation. Inspect `outcome` for an application rejection or conflict. Retrying an identical operation with the same device and `op_id` can return the original `applied` receipt. Retrying with a changed payload yields `op_id_reused`. Aborting a request after it was sent may leave an operation committed. Memory updates send the quoted base revision in `If-Match`. A consolidated memory receipt can include `canonical_id` for subsequent reads.

## Third-party adapter

The repository example maps a synthetic transcript into `message.put` operations with stable identifiers and reads it back through a separately paired device. It expects source text that the caller already approved and redacted. A production adapter also needs a durable queue and durable pull cursor, a privacy policy for its input, and handling for a changed epoch or deletion barrier. The example uses an in-memory batch loop for a fixed transcript.

```sh
pnpm build
node tests/sdk-example.mjs
```

The check starts a temporary loopback server and runs the example against the public package export. It verifies repeated imports, a changed payload with a reused operation ID, pagination, and revocation. The source is in [examples/third-party-adapter.ts](../examples/third-party-adapter.ts).
