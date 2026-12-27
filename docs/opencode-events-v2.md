# OpenCode 2.6.7 live collection

Memrova's local daemon reads the explicitly selected OpenCode 2.6.7 SQLite database. On Linux, OpenCode uses `$XDG_DATA_HOME/opencode/opencode.db`, with `$HOME/.local/share/opencode/opencode.db` as the default. The collector uses the persisted transcript so it can resume through OpenCode and Memrova restarts. The native plugin probe in the harness provides an independent view of the same turns. [OpenCode 2.6.7 release](https://github.com/anomalyco/opencode/releases/tag/v2.6.7)

```sh
memrova daemon --local --source opencode --harness-version 2.6.7 \
  --path "$OPENCODE_DB" --profile "$PROFILE" --project "$PROJECT" --root "$ROOT" \
  --home "$MEMROVA_HOME"
```

Set `OPENCODE_DB` to the canonical path of the selected profile's database. The live collector records its authorization time for the chosen profile and project, then watches the database and reconciles periodically. For an explicit import of older transcripts, use the separate [session export workflow](import-exports.md).

## Native events and snapshots

A local V2 server plugin is a directory with a server entry point that exports a default object with `id` and `setup(ctx)`. Register the directory under `plugins` in the OpenCode configuration. Read events with `ctx.event.subscribe({ types, signal })` and abort the subscription during cleanup. Plugin setup runs when OpenCode loads the corresponding location. In the harness, the first session already existed when its plugin subscription started. A plugin loaded in one project received the other project's events, and both loaded instances received identical event IDs for the second project's turn. [Plugin loading](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/index.mdx#load) · [Server plugins](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/build/plugins/server.mdx#events)

| Event | Published data | Use |
| --- | --- | --- |
| `session.created` | `sessionID`, `projectID`, `location.directory` | Identifies a new session and its location when the subscription is already active. |
| `session.inbox.delivered` | `sessionID`, `inboxID` | A delivered user item is persisted with the inbox ID as its message ID. The event also covers other inbox item types. |
| `session.step.started` | `sessionID`, `assistantMessageID` | Creates the assistant message with its transcript position. |
| `session.text.delta` | `sessionID`, `assistantMessageID`, `ordinal`, `delta` | Volatile fragment of the assistant text. |
| `session.text.ended` | `sessionID`, `assistantMessageID`, `ordinal`, `text` | Contains one complete visible text part. |
| `session.step.ended` | `sessionID`, `assistantMessageID`, `finish` | Signals completion of the persisted assistant message for that step. |
| `session.execution.succeeded` | `sessionID` | Marks the completed session execution. The observed envelope omitted `location`. |

Durable events carry `id`, `created`, `durable.aggregateID`, `durable.seq`, and `durable.version`. Sequence positions are scoped to one aggregate. The session aggregate ID equals `data.sessionID` for the events above. Assistant transcript order uses the step start position. The step end has its own later event position. [Event envelope](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/event.ts) · [Session events](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/session-event.ts) · [Transcript projection](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/projector.ts)

Use `ctx.session.get({ sessionID })` or `GET /api/session/{sessionID}` to verify `projectID` and `location.directory`. HTTP also exposes `GET /api/session/{sessionID}/message` with pagination and `GET /api/session/{sessionID}/message/{messageID}` for one message. A delivered user message has `type: user` and `text`. An assistant message has `type: assistant`, `time.completed` after completion, and ordered `content` parts. Select only `type: text` parts for visible text. The local HTTP feed at `GET /api/event` is volatile and misses events during disconnection. [Plugin session API](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/promise/session.ts) · [Session endpoints](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/protocol/src/groups/session.ts) · [Message listing](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/protocol/src/groups/message.ts) · [Event feed](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/protocol/src/groups/event.ts)

## SQLite projection

`session_v2` stores the native session ID, `project_id` and `directory`. `session_message` stores the native message ID, session ID, type, `seq` and JSON data. For user messages, `data.text` contains the delivered text. For assistant messages, `data.time.completed` records completion and `session_part` stores the structured content with `message_id`, `session_id`, `ordinal`, `type` and JSON data. In the synthetic turn, the assistant row already existed while the model stream was held open. The completion timestamp and full visible answer appeared when the stream finished. The native answer contained a separate reasoning part. [Message schema](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/session-message.ts) · [Transcript projection](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/projector.ts)

## Reproduce the check

Use the unmodified OpenCode 2.6.7 Linux x64 release archive, Bubblewrap, Python 3, Git, and the project's Node version. Run `pnpm build` before the combined check. The harness verifies the archive SHA-256 and executable version, then creates disposable OpenCode and Memrova profiles in a network namespace with loopback. A local HTTP server returns synthetic model output and holds the answer open until the test has inspected the in-progress message. OpenCode uses a synthetic loopback server password and needs no provider account. [OpenCode 2.6.7 release](https://github.com/anomalyco/opencode/releases/tag/v2.6.7)

```sh
sh tests/opencode-live-v2-harness.sh /path/to/opencode-linux-x64.tar.gz
sh tests/opencode-live-v2-harness.sh /path/to/opencode-linux-x64.tar.gz --native-only
```

The combined check covers a daemon started before the OpenCode database exists, a streamed answer, visible text and secret redaction, and a sibling Git project and an ignored directory. It verifies the local full-text index and checks that the original two rows survive restart. A turn completed while Memrova is stopped is then collected once. `--native-only` runs the OpenCode plugin, HTTP and SQLite checks without requiring the built Memrova CLI. The verified model path is a successful OpenAI-compatible text stream on Linux x64.
