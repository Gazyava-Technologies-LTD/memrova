# Local history compatibility

The [live acceptance rerun](acceptance-recheck.md) covers automatic transfer in both directions between Claude Code 2.1.358 and Codex CLI 0.172.0-alpha.2 in isolated Linux profiles. It includes a [specific code-mode execution sequence](codex-recovery.md) with an independently checked result. Other tool sequences can remain history-only. The table below describes the earlier isolated checks.

Checked on 2026-12-26 and 2026-12-27 with Linux x64 and Node 24.22.3. Only synthetic sessions were used. No account, model request, subscription, chat database migration or live registration was needed.

| Component | Evidence | Limit |
| --- | --- | --- |
| Codex CLI 0.172.0-alpha.2 | Official `codex app-server generate-ts` declarations for `ResponseItem` and `ContentItem` matched the message block types. The CLI classified the fixture as eligible in a dry run of `migrate-rollouts`. Memrova also read two actual local CLI JSONL sessions, excluded client instructions and injected context and replayed all four user and assistant messages without duplicates. | The dry run processed zero bytes. Paginated storage is unverified. See the [native transport check](registration.md#native-client-transport-check). |
| Claude Code 2.1.358 | Isolated Linux CLI version and help. Official Claude Agent SDK 0.3.358 documentation in `sdk.d.ts` describes JSONL parent links and `getSessionMessages`. Both SDK and adapter read both records in the synthetic transcript. In a separate test Claude Code wrote a native JSONL file and the adapter linked the two messages through runtime metadata. | A loopback service supplied a synthetic reply. No inference took place. |
| Antigravity CLI 1.6.4 | The official archive matched its published SHA-256. In a network-isolated empty profile, `agy conversations --help` listed `list`, `clean` and `compact`. The list was empty. ACP initialized and advertised session listing and loading. Requests to list, load a synthetic ID and create a session returned `-32000` (`Authentication required`). [Registration probe](registration.md) | History is `unsupported`. The CLI list reports saved conversations and disk usage. The offline ACP check could reach the authentication boundary only. |
| OpenCode 1.19.6 | The pinned Linux binary imported a two-message synthetic fixture and emitted both messages with `opencode export`. With the exported file, Memrova added two messages on the first import and zero on the repeat. [Tagged CLI docs](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/cli.mdx) · [Tagged export implementation](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/cli/cmd/export.ts) | [Live SQLite collection](opencode-live.md) and explicitly selected session exports with `info.version` set to `1.19.6`. [Import guide](import-exports.md) |
| OpenCode 2.6.7 | The Linux x64 archive matched its published SHA-256. In Bubblewrap with an isolated home and network, `opencode session import` and `opencode session export` round-tripped the two settled synthetic messages. The export retained reasoning but omitted the unsettled assistant message. Memrova stored only the visible text and added zero messages on repeat. [Tagged CLI docs](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/cli/commands.mdx#session) · [Tagged transfer schema](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/session-transfer.ts) · [Tagged export implementation](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/transfer.ts) | One-time import of the CLI JSON file for root sessions with a single local location. The export has no version field. [Live SQLite collection](opencode-live.md) was tested with native streaming and restarts. Other 2.x releases remain unverified. [Import guide](import-exports.md) |
| Gemini CLI 0.74.1 | The public CLI package reported version `0.74.1`. The matching core package wrote a local synthetic recording with a rewind and read back two active messages. Memrova added both messages and added zero on replay from the equivalent legacy JSON. [Tagged session docs](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/cli/session-management.md) · [Tagged record schema](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/services/chatRecordingTypes.ts) | [Continuous history](gemini-live.md) was separately exercised with a native headless CLI and a loopback response fixture. Native `--list-sessions` requested auth in the isolated empty profile. The test exercised the local recorder and reader through the published core package. [Import guide](import-exports.md) |

The earlier direct documentation probes returned HTTP 403 for [Codex configuration](https://developers.openai.com/codex/config-reference/) and [Claude Code sessions](https://code.claude.com/docs/en/how-claude-code-works.md). The Antigravity check used the official pages and the pinned client. T03 and T04 require separate checks.

Antigravity hooks expose `transcriptPath`, and the interactive status line exposes `transcript_path`. The Antigravity team describes passive reads of local `transcript.jsonl` files and cautions that the internal formats can change. The path contract leaves record shapes, stable IDs and append boundaries unspecified. The headless stream describes events from submitted prompts. The SDK's `Conversation.history` describes steps from SDK sessions. ACP `session/load` is a documented route to reopen a saved CLI conversation, and the synthetic probe reached its authentication requirement before any transcript could be created or loaded. A public transcript schema with stable IDs and write boundaries, or a separately authorized version-specific synthetic session through a supported interface, would allow further verification. [Conversation commands](https://antigravity.google/docs/cli/conversations/) · [Hooks](https://antigravity.google/docs/hooks/?tab=cli) · [Status line](https://antigravity.google/docs/cli/statusline/) · [Headless mode](https://antigravity.google/docs/cli/headless/) · [SDK sessions](https://antigravity.google/docs/sdk/sessions/) · [ACP](https://antigravity.google/docs/ide/extensions/acp/) · [Antigravity 1.6.4 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4) · [Antigravity support reply](https://github.com/google-antigravity/antigravity-cli/issues/2053#issuecomment-7276575602)

## Reproduce

Run from the repository after installing the locked workspace dependencies. The optional last three commands require the exact Codex version and a new empty directory on Linux x64. The commands use synthetic data.

```bash
pnpm exec vitest run tests/history*.test.ts tests/exports.test.ts tests/opencode-v2-history.test.ts
pnpm build
sandbox=$(mktemp -d)
npm install --prefix "$sandbox" --ignore-scripts --no-fund --no-audit @anthropic-ai/claude-code@2.1.358 @anthropic-ai/claude-agent-sdk@0.3.358
node tests/history-harness.mjs "$sandbox"
```

Codex may warn about skipping helper aliases under the temporary directory. The test only inspects the designated synthetic thread without applying any migration. No installed profile is needed.

For Antigravity, pass the official 1.6.4 Linux x64 archive. The check verifies the archive, probes CLI help, tests the ACP authentication boundary, and repeats isolated MCP registration. [Antigravity 1.6.4 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4)

```bash
pnpm build
sh tests/antigravity-harness.sh /absolute/path/to/antigravity-1.6.4.tar.gz
```

For OpenCode, build Memrova and pass the 1.19.6 binary from the verified archive or the untouched 2.6.7 archive to the corresponding synthetic check. Both checks use Bubblewrap with a temporary home and unshared network. [OpenCode 1.19.6 release](https://github.com/anomalyco/opencode/releases/tag/v1.19.6) · [OpenCode 2.6.7 release](https://github.com/anomalyco/opencode/releases/tag/v2.6.7)

```bash
pnpm build
sh tests/opencode-harness.sh /absolute/path/to/opencode-1.19.6
sh tests/opencode-v2-harness.sh /absolute/path/to/opencode-linux-x64.tar.gz
```

For Gemini CLI, install the pinned core package in a temporary directory, then run the file round trip. Bubblewrap isolates the recorder, reader and synthetic profile from the network and the regular home directory.

```bash
pnpm build
sandbox=$(mktemp -d)
npm install --prefix "$sandbox" --ignore-scripts --no-fund --no-audit @google/gemini-cli-core@0.74.1
sh tests/gemini-harness.sh "$sandbox"
```

## Collection contract

Use an explicit local root, an opaque project ID and a nonsecret profile alias. Use a distinct alias for each account. The server can read shared data. Keep highly sensitive work out of collection entirely. Secret detection is best effort. A pause only covers records the collector observes while paused. Third-party logs are unchanged.

- `scanLog` checkpoints complete JSONL lines. `scanProfile` walks `sessions` and `archived_sessions` for Codex or `projects` for Claude Code. `watchProfile` adds file notifications and periodic reconciliation. Each job requires a synchronous sink on the same cache connection, normally `enqueueMessage`.
- By default a first scan establishes a baseline. Newly discovered profile files also use event timestamps to exclude older records, so clock skew can affect selection. Set `importExisting: true` only with consent. A fresh replay of previously scanned lines requires `rescan: true` as well. Denied private IDs persist. Keep collection running during private intervals.
- The collector checks directory containment, exclusions and deny patterns in `.memoryignore` from the project root through the event working directory. Unknown roots are excluded and counted. Negation is unsupported and fails closed. Attachments and opaque tool arguments are skipped. Message text is limited to 65,536 characters, lines to 4 MiB, compressed files to 64 MiB and uncompressed archive contents to 128 MiB. Gzip and Zstandard are supported.
- Unknown entries stop that source at its checkpoint. Other files continue. Diagnostic counters never include raw lines. Append-only rotation detection samples the first and last 4 KiB of the consumed prefix. In-place changes outside those samples require an explicit replay. Without a stable native key, deduplication is limited to the same sequence, timestamp, role and text.
- `previewLegacy` and `importLegacy` use a read-only SQLite connection and the backup API. The temporary unfiltered snapshot is sensitive. Use a protected local temporary directory with enough disk space. Normal completion and caught failures clean it up. After abrupt termination, check for leftover `memrova-legacy-*` directories. Import needs explicit consent. Rows in unknown projects require follow-up mapping. Reconciliation counts and ISO date bounds are returned per run. A matching native ID and key permit deduplication across logs and a snapshot.

The automated tests cover subsets of T02, T05 and T08, including WAL snapshots, source and role counts, filtered FTS, retry after insertion failure, and blocked socket/fetch calls during local collection. They do not prove application-wide network isolation, every active log format or every platform.
