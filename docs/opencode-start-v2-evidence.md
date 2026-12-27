# OpenCode 2.6.7 startup context

The OpenCode 2.6.7 Linux x64 binary loaded a local server plugin and sent a synthetic Memrova packet as a system message to a loopback model endpoint. The original user prompt `продолжай` remained a separate user message. The endpoint captured the request before returning its fixed answer. The packet marker was absent from the returned transcript and the session's SQLite message and part rows.

## Hook and session scope

A Promise server plugin exports a default object with `id` and `setup(ctx)`. Its setup registers `await ctx.session.hook('context', callback)`. The callback can be asynchronous. OpenCode waits for it when preparing the outgoing request. The `context` event has `sessionID`, `agent`, `model`, `system`, `messages`, `tools`, and `options`. Append `{ type: 'text', text: packet }` to `event.system` to preserve the assembled instruction parts. The tested OpenAI-compatible provider serialized the packet under the system role before the user message. [Server plugin guide](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/server.mdx#model-requests) · [Promise hook types](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/session.ts) · [Request preparation](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/model-request.ts)

OpenCode uses `context` for primary agent steps, including tool-driven continuations. Title, compaction, and transient generation use separate hooks. The observed `context` edits affected the dispatched request. The separately documented `prompt` hook transforms input during admission, where edits become the persisted user message. The fixture uses explicit titles and a fixed text response, so the recorded run exercises a primary text step. [Session hook lifecycle](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/server.mdx#sessions)

For the approved Git root, `ctx.location.directory` matched the working directory and `ctx.location.project` supplied `{ id, directory, canonical }`. The `id` matched `projectID` from `await ctx.session.get({ sessionID })`. The lookup also returned the saved `location.directory`; it omitted `version`, as did `GET /api/session/{sessionID}`. The native SQLite `session_v2.version` was `2.6.7`. The returned public session location omits the workspace ID. A plugin can read the current workspace ID on `ctx.location`. [Session schema](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/session.ts) · [Public session API](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/protocol/src/groups/session.ts) · [Location schema](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/location.ts)

The native probe grants one session access. The controls sent ordinary prompts without the packet when the grant was absent, when the working directory was a subdirectory, when the session was in another Git project, when the model ID differed, and when the session had a parent. The same approved session received the packet once the grant was written. OpenCode automatically loaded `$XDG_CONFIG_HOME/opencode/plugins/memrova/index.js` from the disposable global profile without a `plugins` entry in `opencode.json`. [V2 plugin loading](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/index.mdx#load)

## Reproduce the check

Run with the official OpenCode 2.6.7 Linux x64 archive, Bubblewrap, Python 3 and Git. The harness verifies the archive SHA-256 and executable version. Both OpenCode and the synthetic model server run inside the same loopback-only Bubblewrap namespace with disposable profiles and Git repositories. The `--memrova` mode also needs a built Memrova checkout and its Node dependencies. [OpenCode 2.6.7 release](https://github.com/anomalyco/opencode/releases/tag/v2.6.7)

```sh
sh tests/opencode-start-v2-harness.sh /path/to/opencode-linux-x64.tar.gz
pnpm build
sh tests/opencode-start-v2-harness.sh /path/to/opencode-linux-x64.tar.gz --memrova
```

The combined mode seeds a disposable Local Only cache and starts a real Memrova daemon. It exercises `integrations apply`, `verify` and `uninstall`, checks the registered plugin's system packet at the model endpoint, and verifies the local context receipt. It also checks the foreign, subdirectory, model and child-session controls, a stopped daemon, and the next request after uninstall. The tested provider returns a fixed response. A model echo of the packet, other provider wire formats, and other operating systems are outside this run.
