# Collect new OpenCode messages

Use an explicit profile name, a canonical project directory and the original local SQLite file. Check the release with `opencode --version`. On Linux the usual file is `$HOME/.local/share/opencode/opencode.db`, or `$XDG_DATA_HOME/opencode/opencode.db` with a custom data home.

```sh
memrova daemon --local --project demo --root "$(pwd -P)" --branch main \
  --source opencode --profile work --harness-version 2.6.7 \
  --path "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/opencode.db"
```

For release 1.19.6 use `--harness-version 1.19.6`. Use one daemon per Memrova home. Leave out `--local` on a paired device to queue approved text for the Memrova server. Keep each profile name stable and unique. Check the result with `memrova search` from the same home and project directory. [Optional systemd registration](autostart.md)

## Collection rules

- A new selection starts at the time of authorization. An immediate snapshot excludes existing rows, including equal and future timestamps. If an existing database is busy at startup, the first successful read resumes from the original boundary, excluding equal and still-future timestamps. Starting before file creation also works. Keep local clocks accurate. With a delayed first read, older rows incorrectly dated within the collection window are indistinguishable from new ones. Reuse the same home, mode, project, root, profile, file and version to resume after a restart. Choose [export and import](import-exports.md) separately for older messages. The export path shares native IDs with live collection.
- OpenCode owns the database. Memrova opens it read-only, enables query-only mode, checks the migration marker and reads a transaction snapshot. Use a local filesystem with normal SQLite WAL support. Leave the database and its sidecars in place. Memrova watches file changes and polls every 1.5 seconds. On change it checks the recent tail and up to 256 older unfinished messages by ID. At one-minute intervals it reconciles the full authorized interval when the database stamp or a checked session's access has changed, or when it could not verify an earlier pass. The stamp includes the database, WAL and rollback journal. While a non-empty WAL is present, the watcher also compares SQLite `PRAGMA data_version` readings on one read-only connection. This catches a commit that became visible after the final filesystem event. The observer retains no transaction between polls and closes on file changes, errors or shutdown. The reader also rechecks when an observed future timestamp reaches local time. A missing file or read failure produces `unavailable`. Schema drift or an unknown record produces `blocked` or `unknown_format` diagnostics without the transcript. `collecting` on startup indicates that a watcher was installed. A valid transcript and an accepted message are separate checks.
- Large passes yield to other daemon work between cache transactions of up to 64 records. The reader keeps one read snapshot open for the pass. On a busy database, this can delay WAL checkpoints. Concurrent changes trigger another check. On shutdown the snapshot is released and a restart checks the entire authorized interval. Committed batches survive a later error. See the [100,000-message IPC check](validation.md#opencode-reconciliation-and-daemon-responsiveness).
- Only resolvable local sessions inside the approved root qualify. Children, workspace sessions and sessions with pending undo are skipped. The v2 reader also skips forks and sessions with location switches. Session headers must match the selected version. Only visible user text and completed, successful assistant text qualify. Tools, reasoning, generated input blocks and attachment bytes stay out. The reader bounds each reconstructed message at 4 MiB and 2,048 parts. Normal Memrova text limits and redaction also apply.
- Use `--paused` or `--private` to suppress collection. Start the private daemon before the private exchange. A private window remains open through a restart until the next regular run for this project, profile and root. IDs observed while suppressed remain excluded, including from later reimports. A private interval overlapping an answer suppresses it even when the file was unavailable. Existing public records remain stored. A stopped regular daemon alone does not establish a private interval.
- The collector preserves observed history. Subsequent upstream deletes, undos and directory moves do not retract already accepted copies. A v1 prompt with multiple text blocks can be written incrementally. A later pass reconciles changed text under the same ID. No plugin or registration is required to read the selected database. This path does not install the [optional model context plugin](opencode-context.md) or generate an automatic handoff.

## Evidence

[Version 1.19.6 plugin and native test](opencode-events-v1.md) · [Version 2.6.7 plugin and native test](opencode-events-v2.md) · [v1 session schema](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/session/sql.ts) · [v1 message definitions](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/message-v2.ts) · [v2 session schema](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/sql.ts) · [v2 projector](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/projector.ts)

Both Linux x64 harnesses check the release archive, isolate home and network with Bubblewrap, and use a loopback streaming fixture. The tests observe native events independently of the daemon, keep the reply open during the first check and verify persisted results after restart.

```sh
pnpm build
pnpm exec vitest run tests/opencode-live.test.ts
python3 tests/opencode-live-v1.py /path/to/1.19.6/opencode-linux-x64.tar.gz
sh tests/opencode-live-v2-harness.sh /path/to/2.6.7/opencode-linux-x64.tar.gz
```
