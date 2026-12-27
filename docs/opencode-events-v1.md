# OpenCode 1.19.6 live collection

The official OpenCode 1.19.6 Linux x64 CLI loaded a local server plugin and preserved the same session and message IDs after a process restart. The test passes prompts through the Session HTTP API to a loopback model that streams synthetic text and reasoning. [Release](https://github.com/anomalyco/opencode/releases/tag/v1.19.6) · [Tagged plugin API](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/plugin/src/index.ts)

## Plugin events and saved messages

| Signal | Observed payload and timing |
| --- | --- |
| Plugin initialization | `project.id`, `directory`, and `worktree` identify the OpenCode project and current instance. `directory` can be a subdirectory of `worktree`. |
| `chat.message` | `output.message.id` and `output.message.sessionID` identify the user message, and `output.parts` contains its resolved parts. The request can omit `input.messageID`. The plugin runs before OpenCode saves the message and its parts. |
| `message.updated` | `properties.info` includes the role, ID, session ID, and creation time. Assistant messages include `parentID` and `path.cwd` / `path.root`. OpenCode emits multiple updates for the same ID. The settled assistant update includes `info.time.completed`. |
| `message.part.updated` and `message.part.delta` | A full part carries `id`, `messageID`, `sessionID`, and `type`. A delta carries the IDs and changed field. A streamed text part acquired `time.end` at the end of the part. The user text part had no end timestamp. |
| `session.status` and `session.idle` | `session.status` reports busy and idle transitions. `session.idle` carries a session ID and followed the final assistant update in the tested model turns. |

OpenCode dispatches plugin event callbacks without waiting for them. A plugin can treat an idle event as a signal to read a snapshot, using its own SDK client with `client.session.get({ path: { id } })` and `client.session.messages({ path: { id } })`. The latter returns the saved message/part pairs in chronological order. The SDK can use an in-process server fetch, which was also observed with `opencode run`. A prompt submitted with `noReply` takes the user-only path, where the source saves its parts and touches the session before returning. The HTTP snapshot includes raw parts such as reasoning. Visible text comes from `type: "text"` parts, excluding those flagged `synthetic` or `ignored`. [Plugin loader](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/plugin/index.ts) · [Prompt persistence](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/prompt.ts) · [Assistant processor](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/processor.ts) · [Session status](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/status.ts) · [Session routes](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts)

Memrova's watcher reads the explicitly selected SQLite database in read-only mode and reconciles periodically, including after a restart. In the native SQLite database, `session` holds the session ID, version, project ID, directory, and optional parent ID. `message` holds the message ID, session ID, millisecond creation time, and JSON data. `part` holds its own ID, the message and session IDs, and JSON data. OpenCode orders messages by creation time and ID and parts by ID. The session directory locates a user message and the recorded working directory locates an assistant message. [Session storage](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/session.ts) · [Message ordering](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/message-v2.ts)

## Reproduce the test

Pass the official `opencode-linux-x64.tar.gz` for 1.19.6. The test verifies its published SHA-256, `47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057`. It requires Linux x64 with Bubblewrap user namespaces, Python 3.11 or later, and Git. The default run also needs a built Memrova CLI.

```sh
pnpm build
python3 tests/opencode-live-v1.py /path/to/opencode-linux-x64.tar.gz
```

Add `--events-only` to run the OpenCode contract check without building Memrova. Bubblewrap exposes a fresh profile and loopback network to the native client. The fixture plugin uses only `node:fs`. The synthetic profile supplies the dependency bootstrap metadata to keep the run offline. The project directories and profile are deleted on exit.

The fixture checks the first assistant message during streaming and after completion. It creates one ignored subdirectory and one separate project in the same profile to exercise directory boundaries. It restarts OpenCode, resumes the first session, and verifies the prior IDs and the new reply. With the Memrova CLI enabled, the test starts its Local Only daemon before the OpenCode database exists and confirms that the settled reply enters Memrova while OpenCode is still running. It then restarts the daemon and checks for four unique visible messages and an empty outbox. The ignored and foreign prompts and the model reasoning are absent from local message search.

Coverage is limited to the pinned Linux build, the local HTTP endpoints, and the synthetic provider. Undo, compaction, and subagent sessions fall outside this test.
