# Watch Gemini CLI 0.74.1 sessions

On a changed recording, the daemon validates the complete rewind sequence before emitting retained rows. Reading and replay yield to other requests. Writes use batches of up to 64 messages with a byte threshold. A failed batch rolls back while earlier commits survive. Replay deduplicates those commits. See the [five-collector workload](multi-source-scale.md) for a reproducible responsiveness and idle test.

Start the daemon with the Gemini runtime profile and the project you authorize. The runtime profile is usually `~/.gemini` on Linux. Use a distinct Memrova profile name for each Gemini profile. Keep the same name when importing from it manually.

```bash
memrova daemon --source gemini-cli --harness-version 0.74.1 --path "$GEMINI_RUNTIME_DIR" \
  --root "$PWD" --profile gemini --project demo --home "$MEMROVA_HOME" --local
```

The daemon polls the selected runtime profile's `projects.json` and reads the registered project's top-level `tmp/<project-id>/chats/session-*.jsonl` files. It checks the project's ownership marker and each session's root hash. When polls verify unchanged ownership files or sessions, the daemon reuses the previous verification without replaying the files. A replaced file is checked even when it has the same modification time. Recorded workspace directories, including those in the native initialization message, must be within the approved root and pass Memrova's exclusions. A native initialization message with the directory tree disabled leaves the workspace ambiguous and the session is excluded. Use a canonical local runtime path. Symbolic links and linked session files are rejected. [Gemini CLI 0.74.1 storage](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/config/storage.ts) · [Workspace context](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/utils/environmentContext.ts)

The first launch establishes a persistent start time for live collection. Future-dated IDs encountered during live collection are held for explicit import. Earlier Gemini timestamps are skipped, including in files discovered in a later poll. For earlier history, explicitly import a saved JSONL or JSON session with `memrova import --source gemini-cli --consent`. Live collection and import share the native message IDs. Collection reads the text projection of the current main conversation after replaying rewinds and patches. Already collected messages stay in Memrova when a later Gemini rewind removes them from Gemini's active conversation. Files are retried after changing during a read or ending in a partial line. Unknown records leave that file blocked until a supported snapshot is available. The read limits are 64 MiB per session file and 4 MiB per line. [Gemini CLI 0.74.1 recorder](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/services/chatRecordingService.ts)

Start the collector with `--private` or `--paused` before using Gemini for a private interval. Resume with the same Memrova cache, profile name and project root after the interval. The collector stores the hold before it checks the runtime profile and resumes at a new time boundary. A record timestamped by that boundary may only be imported if its native identity and visible contents match an earlier permitted observation. This protects records written to an unreadable or partial file during the hold and edits to earlier messages. It can also suppress unobserved earlier history and later edits to earlier messages whose content differs. Private state is local to the cache. Use the same `--local` choice when resuming or exporting into that cache. The boundary uses Gemini's local recording timestamps. Gemini continues to store its own session files.

## Reproduce the Linux check

Build Memrova and pass the official CLI npm archive. The native harness verifies its SHA-512 digest and runs the CLI in Bubblewrap with a disposable home and only loopback networking. It uses a synthetic API credential for the local test server and temporarily trusts only the disposable workspaces. [Gemini CLI 0.74.1 package](https://www.npmjs.com/package/@google/gemini-cli/v/0.74.1)

```bash
pnpm build
pnpm exec vitest run tests/gemini-history.test.ts tests/gemini-live.test.ts
sh tests/gemini-live-harness.sh /path/to/google-gemini-cli-0.74.1.tgz
```

The native check runs one turn before activation, an authorized turn, a different project, a workspace with an extra out-of-project directory, a private turn, and another authorized turn after restart. It checks that only four public rows reach the queue and FTS. An explicit import of an already collected session adds zero rows. The synthetic tests also exercise partial records, read errors, a failed queue transaction, the privacy interval during a restart, and a private patch to an earlier message. The checked platform is Linux. Other Gemini versions, platforms, and real provider responses are unverified. [Optional startup hook](gemini-registration.md#optional-startup-context)
