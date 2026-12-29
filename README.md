<p align="center">
  <img src="./site/memrova.svg" width="72" height="72" alt="">
</p>
<h1 align="center">Memrova</h1>
<p align="center"><strong>One memory. Every agent.</strong></p>
<p align="center">
  <a href="./README.ru.md">Русский</a> ·
  <a href="#try-the-demo">Try the demo</a> ·
  <a href="#run-your-own-server">Self-host</a> ·
  <a href="./docs/harness-checks.md">Compatibility</a> ·
  <a href="./LICENSE">Apache 2.0</a>
</p>

Memrova gives coding agents a shared, self-hosted project memory. Start a task in Claude Code, switch to Codex and ask it to continue. The next session can see the decision, the evidence behind it, the next check and which edits are missing from the checkout.

> **Development alpha.** Both directions worked in a [live handoff test](docs/acceptance-recheck.md) with two isolated Linux profiles and a remote server. Use a disposable project first. Build from this repository. There is no official npm release yet.

![Memrova overview with an export checkpoint, its next test and the source inspector](docs/images/overview.png)

## Try the demo

Use **Node.js 24.22.3** and **pnpm 11.25.0**. No account, API key, database or agent setup is required.

```sh
git clone https://github.com/Gazyava-Technologies-LTD/memrova.git
cd memrova
pnpm install --frozen-lockfile
pnpm demo
```

Open the local address printed in the terminal. In **Analytics**, select **atlas** and open the source of a result. In **Knowledge graph**, select the JSONL export decision and follow its evidence back to the conversation. The demo uses synthetic data in the browser. Press Ctrl+C to stop it.

## What travels with a task?

Imagine an export feature halfway through implementation. Git contains the tests. The implementation is still on the other computer.

| What the next agent needs | What Memrova can supply |
| --- | --- |
| The decision | Stream one JSON object per line so a single record can be restored independently. |
| The rejected approach | Building the entire array in memory grows with the size of the archive. |
| The evidence | The original messages and a report that two tests passed in the previous checkout. |
| The next action | Check an empty project once the missing implementation arrives. |
| The reason to pause | The current checkout lacks a file the previous session was using. |

**Move the actual edits through Git.** Review the source and rerun checks before accepting a result. The [Context Inspector](docs/inspect-context.md) records what Memrova sent. Only the receiving client's behavior can show how it used the information.

## Connect an agent

| Client | Verified scope | Setup |
| --- | --- | --- |
| Claude Code 2.1.358 | Live handoff in both directions, transcript collection and SessionStart | [Register a profile](docs/registration.md) |
| Codex CLI 0.172.0-alpha.2 | Live handoff in both directions, supported single-turn tool sequences and trusted SessionStart | [Supported turns](docs/codex-recovery.md) |
| OpenCode 1.19.6 and 2.6.7 | SQLite collection and replay. Startup context tested with a local provider | [Collector](docs/opencode-live.md) · [Plugin](docs/opencode-context.md) |
| Gemini CLI 0.74.1 | JSONL collection, rewind and optional startup context with a local provider | [Collector](docs/gemini-live.md) · [Registration](docs/gemini-registration.md) |
| Other clients | Generic JSONL, selected web exports, MCP and the TypeScript SDK | [Import formats](docs/import-exports.md) · [SDK](docs/sdk.md) |

Use the [version matrix](docs/harness-checks.md) for individual capabilities. Each agent and version needs its own verification. Live transfer has been demonstrated for the first two clients on one physical computer.

## Run your own server

Use Linux x64 or WSL2 for the full client path. From the checkout above, build the CLI and panel. The following example creates an **isolated test server** in a temporary directory. For long-term use, choose a private, persistent data directory and set up [verified backups](docs/operations.md).

```sh
pnpm build
pnpm build:web
export MEMROVA_HOME="$(mktemp -d)"
pnpm memrova server setup
pnpm memrova server start --web
```

Create an owner password of at least 12 characters. Open [the local panel](http://127.0.0.1:3917/) and sign in. The default listener is loopback-only. For a remote server use a trusted HTTPS endpoint or a private tunnel. [Connection and recovery guide](docs/client.md)

If the panel cannot keep you signed in, allow cookies and use trusted HTTPS. See [browser compatibility](docs/panel.md#browser-checks).

1. **Create a project and pair a device.** In another terminal at the repository root, run `pnpm memrova projects add atlas` and `pnpm memrova server pair`. Enter the owner password privately. The single-use code lasts five minutes.
2. **Choose a separate client home.** An unlocked OS keychain is required. Linux uses Secret Service. Run the following in a fresh terminal at the repository root. Replace the example path with the absolute path to your test checkout.

```sh
export MEMROVA_HOME="$(mktemp -d)"
export PROJECT_ROOT="/absolute/path/to/atlas"
pnpm memrova setup --name workstation
pnpm memrova daemon --project atlas --root "$PROJECT_ROOT"
```

3. **Opt in to collection.** The command above starts a foreground daemon without a transcript watcher. Follow the [profile registration guide](docs/registration.md) to plan, apply and verify the integration. For automated transfer, restart the daemon with the chosen [source settings](docs/sources.md) and enable automatic checkpoints for a supported profile. Verify the exact hook before granting trust.
4. **Check the handoff.** Match the project, Git remote and branch in both checkouts. Wait for the outgoing queue to drain, open a fresh session and compare the answer with the cited messages. [Step-by-step handoff check](docs/sync-report.md)

## Data and trust

- **Local Only.** Use a separate home and `--local` on both import and daemon. Memrova keeps its own data on that device. The agent can still send context to its model provider. [Network trace](docs/local-only.md)
- **Synced mode.** A local SQLite queue feeds a single-owner server. Paired devices share the owner's project streams. The server sees plaintext. Revoking a device blocks future access but leaves existing copies on that device.
- **Collection.** Choose the profile and project explicitly. Keep the collector running while using `--private` or `--paused`. These switches skip observed records. They cannot erase previously collected history. Automatic masking can miss secrets.
- **Optional services.** External AI billing, Telegram and third-party backup uploads are off by default. A [private Telegram relay](docs/telegram-relay.md) can report counts and request a backup without opening the panel to the internet.

## Under the hood

Agent profiles → local collector and SQLite queue → authenticated sync → per-project SQLite archives. The local daemon supplies scoped context over a POSIX socket to hooks, MCP and CLI clients. FTS5 handles text search. Optional sqlite-vec support adds a small local bilingual model. See [search measurements](docs/retrieval-quality.md) and the [HTTP API](docs/client.md).

| For operators | For contributors |
| --- | --- |
| [Panel](docs/panel.md) · [Device sync](docs/device-sync.md) · [Linux startup](docs/autostart.md) | [Build and test](CONTRIBUTING.md) · [Architecture](docs/overview.md#architecture) |
| [Backups and recovery](docs/operations.md) · [Text attachments](docs/portable-attachments.md) | [Acceptance results](docs/acceptance-recheck.md) · [Roadmap](docs/overview.md#roadmap) · [Changes](CHANGELOG.md) |
| [Security and reporting](SECURITY.md) | [Adapter example](examples/third-party-adapter.ts) · [SDK](docs/sdk.md) |

Maintained by Gazyava Technologies LTD. [Apache License 2.0](LICENSE).
