# Memrova

**One memory. Every agent.**

Self-hosted AI agent memory by Gazyava Technologies LTD. Free under [Apache-2.0](LICENSE). [Русский](README.ru.md) · [Roadmap](ROADMAP.md) · [Acceptance report](docs/acceptance.md)

Move a task between machines with a checkpoint, source message IDs and a warning about missing changes. Memrova stores the archive, revisions and work state separately. You move the actual files through your normal Git workflow.

This is an unpublished development alpha. In the [live acceptance rerun](docs/acceptance-recheck.md), Claude Code and Codex each resumed the other client's task from a single “продолжай” (“continue”) prompt. Both identified the missing file and cited the source. The clients ran under separate Linux accounts on one computer with a remote server. Other turn formats and separate physical clients still need testing. The [native transport test](docs/registration.md#native-client-transport-check) uses synthetic replies.

![Memrova panel showing synthetic checkpoints and sources](docs/images/overview.png)

## Start from source

Use Node **24.22.3** LTS, pnpm **11.25.0** and OpenSSL for the TLS tests. Run these commands at the repository root. No AI account is needed.

```sh
pnpm install --frozen-lockfile
pnpm check
export MEMROVA_HOME="$(mktemp -d)"
pnpm memrova migrate first second --json
pnpm memrova status --json
pnpm memrova server setup
pnpm memrova server start --web
```

Open the loopback address printed by the server, port 3917 by default. Enter a new password of at least 12 characters in the setup terminal. The optional web panel offers English, Russian and an isolated synthetic demo. Stop the foreground server with Ctrl+C. For persistent use choose a private local directory on a persistent disk instead of the temporary directory above. Do not mount SQLite over the network.

For a reproducible Linux x64 build run `sh tests/check-clean.sh`. It installs its own runtime, uses a fresh pnpm store, tests a source copy, packs locally, and runs the installed CLI. `pnpm build` builds TypeScript, `pnpm build:web` also builds and copies the UI. Use `pnpm memrova --help` for commands. Replace `memrova` in the guides with `pnpm memrova` when running from source.

## Add a device

Run the following on the owner machine in another terminal. Keep the one-time pairing code private. Repeat the pairing step for each device.

```sh
pnpm memrova projects add export
pnpm memrova server pair
```

On a device with an unlocked OS keychain use a separate private data directory. On Linux this requires Secret Service. For a remote server add `--url https://your-server.example` to setup and owner commands. Start the server with `--host 0.0.0.0 --cert FILE --key FILE` and provision a trusted certificate. Trust a private CA through Node's supported CA configuration. HTTP is limited to loopback IPs.

```sh
export MEMROVA_HOME="$(mktemp -d)"
pnpm memrova setup --name workstation
pnpm memrova daemon --project export --root "$PWD" --branch main
```

The foreground daemon serves one approved root per home. It checks the current Git branch on each action. The explicit branch is a fallback for non-Git directories. Read [registration](docs/registration.md) before applying changes to any profile. Use `integrations list` for conservative discovery. Automatic startup requires native hook support and trust. For a structured checkpoint use the client or `handoff save`. Use [inspect-context](docs/inspect-context.md) to check what the local daemon delivered to a hook. With explicit opt-in, the [Claude Code watcher](docs/registration.md#automatic-transcript-recovery) and the [Codex exec watcher](docs/codex-recovery.md) can recover a recent exchange and flag missing changes without a manual checkpoint. Codex CLI 0.172.0-alpha.2 supports a single request and final answer with a limited set of completed tool calls. There is no guarantee that a client will invoke the tools. The [T03 runbook](docs/sync-report.md) explains how to compare synchronized revisions on both devices and the server using `memrova sync-report compare server.json a.json b.json`.

## Control collection

Collection is opt-in. The server can read synchronized data. This system does not provide end-to-end encryption. Restrict access to server storage, profiles and backups. Never test with real keys. Automatic masking is best effort. Use project exclusion for sensitive material.

- For an offline-only workspace, use an independent home and `--local` on **both** import and daemon. This uses a separate database and requires no pairing. Agent programs can still make their own network requests.
- To [watch several profiles together](docs/sources.md), start the daemon with `--sources /path/to/sources.json`. Check individual readers from the approved root with `memrova collectors --json`.
- For automatic context, [OpenCode](docs/opencode-context.md) and [Gemini CLI](docs/gemini-registration.md#optional-startup-context) require separate opt-in. The selected agent can send this text to its configured model provider.
- [Gemini CLI live collection](docs/gemini-live.md) watches new JSONL messages with `--source gemini-cli --profile NAME --path /path/to/.gemini --harness-version 0.74.1`.
- [OpenCode live collection](docs/opencode-live.md) supports selected SQLite profiles on 1.19.6 and 2.6.7. Supply `--source opencode --profile NAME --path DB --harness-version VERSION` to the daemon.
- To watch an authorized profile, add `--source codex` or `--source claude-code` plus `--path PROFILE_DIRECTORY --profile PROFILE_NAME` to the daemon. By default the collector skips old records. Use `--paused` or `--private` to suppress observed records and advance the cursor. Keep the collector active during private intervals. Neither option erases prior history.
- For a one-time import use `import --source TYPE --path FILE --profile NAME --root DIR --project ID --consent`. Omit consent for a legacy SQLite preview. The legacy input is opened read-only. [File formats](docs/import-exports.md) · [Compatibility](docs/harness-checks.md).
- `sync --project ID` runs one reconciliation. `queue --project ID` shows counts. A pending write is not a server receipt. Revocation blocks new server access and cannot erase a disconnected device.
- No external AI billing, telemetry, Telegram polling or third-party backup transfer is enabled by default. [Security](SECURITY.md) · [Online backups, opt-in S3 transfer, recovery and export](docs/operations.md).

[Consolidate existing duplicates](docs/consolidation.md) · [Web panel and themes](docs/panel.md) · [Request device sync](docs/device-sync.md) · [Telegram alerts](docs/telegram-notifications.md) · [Linux upgrade and rollback](docs/lifecycle.md)

## Architecture and evidence

Fastify provides authenticated HTTP sync and SSE. Global and project SQLite databases use FTS5 with an optional sqlite-vec index. A device maintains its own SQLite queue. The official MCP SDK talks over stdio to a local bridge and a user-restricted POSIX socket. A limited bilingual software vocabulary supplies local vectors. Memory search falls back to FTS without a model. The server supports an explicit indexing job. See [client API](docs/client.md) and [validation](docs/validation.md).

Linux x64 is the primary development platform. Windows x64 passed the applicable tests and a package upgrade and rollback. See [retrieval quality](docs/retrieval-quality.md) and [opt-in transfer of project text attachments](docs/portable-attachments.md) for measured coverage and schema compatibility.

The [Linux service planner](docs/autostart.md) can write and verify a chosen systemd user unit. Activation at login, Windows named pipes, other native service managers, automatic upgrades, live S3 providers, full attachment ingestion, other client integrations, live Telegram and real multi-host acceptance remain pending. The [modular specification](SPEC.md) describes the target product. Use [TASKS.md](TASKS.md) for implementation status.
