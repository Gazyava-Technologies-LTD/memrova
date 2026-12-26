# Local history compatibility

Checked on 2026-12-26 and 2026-12-27 with Linux x64 and Node 24.22.3. Only synthetic sessions were used. No account, model request, subscription, chat database migration or live registration was needed.

| Component | Evidence | Limit |
| --- | --- | --- |
| Codex CLI 0.172.0-alpha.2 | Official `codex app-server generate-ts` declarations for `ResponseItem` and `ContentItem` matched the message block types. The CLI classified the fixture as eligible in a dry run of `migrate-rollouts`. Memrova also read two actual local CLI JSONL sessions, excluded client instructions and injected context and replayed all four user and assistant messages without duplicates. | The dry run processed zero bytes. Paginated storage is unverified. See the [native transport check](registration.md#native-client-transport-check). |
| Claude Code 2.1.358 | Isolated Linux CLI version and help. Official Claude Agent SDK 0.3.358 documentation in `sdk.d.ts` describes JSONL parent links and `getSessionMessages`. Both SDK and adapter read both records in the synthetic transcript. In a separate test Claude Code wrote a native JSONL file and the adapter linked the two messages through runtime metadata. | A loopback service supplied a synthetic reply. No inference took place. |
| Antigravity CLI 1.6.4 | The official archive matched its published SHA-256. In a network-isolated empty profile, `agy conversations --help` listed `list`, `clean` and `compact`. `agy conversations list` reported no saved conversations. Also see the [registration probe](registration.md). | The saved conversation list supports ordering and count. The material available for this release gives no schematized export of message roles, IDs, timestamps or append boundaries. History is `unsupported`. |
| OpenCode 1.19.6 | The pinned Linux binary imported a two-message synthetic fixture and emitted both messages with `opencode export`. With the exported file, Memrova added two messages on the first import and zero on the repeat. [Tagged CLI docs](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/cli.mdx) · [Tagged export implementation](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/cli/cmd/export.ts) | Local files for sessions stored with `info.version: "1.19.6"`. OpenCode 2.x uses a separate transfer shape. This checks file import only. [Import guide](import-exports.md) |
| Gemini CLI 0.74.1 | The public CLI package reported version `0.74.1`. The matching core package wrote a local synthetic recording with a rewind and read back two active messages. Memrova added both messages and added zero on replay from the equivalent legacy JSON. [Tagged session docs](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/cli/session-management.md) · [Tagged record schema](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/core/src/services/chatRecordingTypes.ts) | Explicitly selected local session files. Native `--list-sessions` requested auth in the isolated empty profile. The test exercised the local recorder and reader through the published core package. [Import guide](import-exports.md) |

The network returned HTTP 403 for [Codex configuration](https://developers.openai.com/codex/config-reference/), [Claude Code sessions](https://code.claude.com/docs/en/how-claude-code-works.md) and [Antigravity](https://antigravity.google/docs/agent). Recheck the online contracts and real, authorized client output before any broader compatibility claim. These checks do not establish T03 or T04.

Antigravity hooks expose `transcriptPath`, and the interactive status line exposes `transcript_path`. The Antigravity team describes passive reads of local `transcript.jsonl` files and cautions that the internal formats can change. Neither the tagged release notes nor the support reply specifies the record schema, stable IDs or commit boundaries. The hook, status line and ACP docs returned HTTP 403. A public schema with stable IDs and write boundaries, or an authorized version-specific synthetic transcript through a supported surface, is needed before implementing history. [Antigravity 1.6.4 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4) · [Antigravity support reply](https://github.com/google-antigravity/antigravity-cli/issues/2053#issuecomment-7276575602)

## Reproduce

Run from the repository after installing the locked workspace dependencies. The optional last three commands require the exact Codex version and a new empty directory on Linux x64. No inference takes place.

```bash
pnpm exec vitest run tests/history*.test.ts
pnpm build
sandbox=$(mktemp -d)
npm install --prefix "$sandbox" --ignore-scripts --no-fund --no-audit @anthropic-ai/claude-code@2.1.358 @anthropic-ai/claude-agent-sdk@0.3.358
node tests/history-harness.mjs "$sandbox"
```

Codex may warn about skipping helper aliases under the temporary directory. The test only inspects the designated synthetic thread without applying any migration. No installed profile is needed.

For OpenCode, build Memrova and pass the binary from the verified Linux x64 release archive to the synthetic round-trip check. The check uses Bubblewrap with a temporary home and unshared network. [OpenCode 1.19.6 release](https://github.com/anomalyco/opencode/releases/tag/v1.19.6)

```bash
pnpm build
sh tests/opencode-harness.sh /absolute/path/to/opencode-1.19.6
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
