# Local harness registration

Registration is opt-in. Point each command at the selected profile directory and run it with the same project root and Memrova data directory. Start with `plan`. A separate profile per checkout allows each profile to have its own startup hook and installation paths.

```bash
memrova integrations plan --source codex --path "$CODEX_HOME" --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations apply --source codex --path "$CODEX_HOME" --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations verify --source codex --path "$CODEX_HOME" --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations uninstall --source codex --path "$CODEX_HOME" --root "$PWD" --home "$MEMROVA_HOME"
```

For Claude Code, use `--source claude-code --path "$CLAUDE_CONFIG_DIR"` and launch Claude Code with that explicit `CLAUDE_CONFIG_DIR`. The installer uses the native location of `.claude.json` inside an explicitly redirected profile. Codex requires a `codex` executable on `PATH` that supports `mcp list --json`. The CLI uses it to validate transient copies of TOML under an isolated temporary home.

| Harness | MCP | Skill | Startup hook |
| --- | --- | --- | --- |
| Codex CLI | `config.toml` in the selected `CODEX_HOME` | `skills/memrova/SKILL.md` | Profile `hooks.json`. Review the hook in Codex and approve it through the native trust UI. |
| Claude Code | Project-local entry in `.claude.json` in the selected `CLAUDE_CONFIG_DIR` | `skills/memrova/SKILL.md` | Profile `settings.json`. Claude Code can suppress hooks through settings, policy, and `--bare`. |
| [Antigravity CLI](#antigravity-cli-164) | `mcp_config.json` in the selected `.gemini/config` directory | Unverified | Unverified |
| [OpenCode CLI](#opencode-cli-267-and-1196) | `opencode.json` or `opencode.jsonc` with an explicit release number | Unverified | [Optional context plugin](opencode-context.md) |
| [Gemini CLI](gemini-registration.md) | `mcpServers.memrova` in the selected `.gemini/settings.json`. Check workspace trust before use. | Unverified | [Optional SessionStart](gemini-registration.md#optional-startup-context) |

The `SessionStart` hook requests local context on startup and resume only, and checks the event's canonical working directory against the registered root. MCP launches in the agent's working directory and tool calls require that workspace to be configured in the local daemon. Startup hooks are omitted on Windows pending verification of its hook shell. Use MCP or the portable skill when hooks are unavailable.

`plan` lists the target files and entries. `apply` stages a private backup of changed files inside the profile, then writes the changes and records ownership in `.memrova-registration.json`. `verify` inspects the installed entries, initializes the Memrova MCP process and lists its tools. Its hook probe checks that a different directory receives no context. These probes require no model or authentication. `uninstall` removes owned entries and preserves other entries. Existing unmanaged collisions and edited owned entries are reported for manual review. Backups and ownership records stay local. Keep backups private because harness configuration may contain secrets.

## Compatibility evidence

Linux x64 with Node 24.22.3. Tested Codex CLI `0.172.0-alpha.2` and Claude Code `2.1.358` using empty, isolated homes and profiles. Both native `mcp get` commands recognized the registered entry. Claude Code reported a connected local server. Codex app-server `skills/list` found the skill and `hooks/list` found the hook with `untrusted` status. Both direct MCP handshake and tool inventory, cross-directory hook isolation, repeat apply and uninstall passed. Codex's unrelated TOML comments and CRLF bytes survived round-trip.

The installed Claude Agent SDK `0.3.358` declares `cwd`, `hook_event_name`, and `hookSpecificOutput` with `additionalContext` for `SessionStart`. The exact Codex release source declares the same contract. The official hosted documentation returned HTTP 403 in this environment. The native check below exercises Claude Code startup injection. Native skill discovery remains unverified. No authenticated session or model ran for these checks. T03 and T04 remain separate acceptance tests. [Codex hook schema](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/hooks/src/schema.rs) · [Claude Code hooks](https://code.claude.com/docs/en/hooks)

```bash
pnpm build
pnpm exec vitest run tests/registration.test.ts
node tests/registration-harness.mjs /path/to/isolated/claude
```

## Antigravity CLI 1.6.4

For this release use `--source antigravity` with `--path` set to the explicitly selected profile's `.gemini/config` directory. The MCP entry in `mcp_config.json` is shared across that profile. Review the plan before applying. The daemon still checks its configured root. Keep a separate test profile and working directory. Edited or disabled entries cause a conflict. This installer skips skills and hooks for Antigravity.

To reproduce on Linux x64, obtain `agy_cli_linux_x64.tar.gz` from the [official 1.6.4 release](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4). With Bubblewrap and the built CLI available, run the following command.

```sh
sh tests/antigravity-harness.sh /path/to/agy_cli_linux_x64.tar.gz
```

The test checks the official SHA-256, runs the native CLI with a disposable home and networking disabled, checks command help, creates an unrelated stdio entry, verifies the Memrova entry using `agy mcp list`, and checks that uninstall preserves the other entry. The separate Memrova probe checks the stdio tool list. Native tool use and automatic injection remain unverified.

## OpenCode CLI 2.6.7 and 1.19.6

Run `opencode --version` in the selected OpenCode installation, then use that release number with `--harness-version`. Set `--path` to the chosen configuration directory. The regular user configuration directory is `~/.config/opencode` on Linux, or `$XDG_CONFIG_HOME/opencode` when you set `XDG_CONFIG_HOME`. OpenCode also reads project configuration from the workspace. The daemon still checks its configured root before returning context. [OpenCode configuration locations](https://opencode.ai/docs/config/#locations) · [Tagged 2.6.7 MCP settings](https://github.com/anomalyco/opencode/blob/v2.6.7/services/site/src/docs/content/mcp-servers.mdx) · [Tagged 1.19.6 MCP settings](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/web/src/content/docs/mcp-servers.mdx)

```bash
memrova integrations plan --source opencode --harness-version 2.6.7 \
  --path "$OPENCODE_PROFILE_DIR" --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations apply --source opencode --harness-version 2.6.7 \
  --path "$OPENCODE_PROFILE_DIR" --root "$PWD" --home "$MEMROVA_HOME"
memrova integrations verify --source opencode --harness-version 2.6.7 \
  --path "$OPENCODE_PROFILE_DIR" --root "$PWD" --home "$MEMROVA_HOME"
```

The installer selects `opencode.json` if present, otherwise `opencode.jsonc` if present. A new profile gets `opencode.json`. It records the version and filename in its ownership file, backs up changed files, and preserves unrelated settings and JSONC comments. Both files are checked for a conflicting Memrova server before writing. Run `integrations uninstall` with the recorded version and the same paths to remove the owned MCP entry. The default registers MCP only. [Optional model context](opencode-context.md) requires separate flags. The native MCP listing shows connection status, and Memrova's separate `verify` checks the tool inventory. Availability can also depend on OpenCode project or managed settings. Agent tool use remains unverified.

On Linux x64, run the matching check with a built Memrova CLI, Bubblewrap, and the untouched archive from the corresponding official release. [OpenCode 2.6.7 release](https://github.com/anomalyco/opencode/releases/tag/v2.6.7) · [OpenCode 1.19.6 release](https://github.com/anomalyco/opencode/releases/tag/v1.19.6)

```bash
pnpm build
pnpm exec vitest run tests/opencode-registration.test.ts
sh tests/opencode-registration-harness.sh 2.6.7 /path/to/2.6.7/opencode-linux-x64.tar.gz
sh tests/opencode-registration-harness.sh 1.19.6 /path/to/1.19.6/opencode-linux-x64.tar.gz
```

Both native checks use a disposable profile with a commented configuration and no external network. Native `mcp list` reports Memrova as connected and the other server as disabled. Repeated apply and uninstall pass, and the original file matches byte for byte after uninstall. The 2.6.7 check waits in the same isolated namespace for its local OpenCode service to finish asynchronous MCP startup. The 1.19.6 fixture includes the schema entry that the client otherwise adds itself. The checks use no provider account or model calls.

## Automatic transcript recovery

For a recovered exchange, the hook can include bounded excerpts from both original messages. It checks their identity, order, profile, branch and current revisions again. When a file needs review, the hook asks the client to warn first, wait for the user and obtain the original. This is guidance for the model. Enforce write restrictions in the receiving client until the files arrive through Git. A new commit can clear the file warning while leaving a separate HEAD warning. Inspect both.

For a transfer from Codex, follow the [Codex exec recovery guide](codex-recovery.md). For a transfer from Claude Code, start a daemon in the first checkout with explicit permission to watch a Claude Code profile and capture Git metadata. Register the receiving SessionStart hook as described above, review its trust in the receiving client, and run a paired daemon on that machine with the same project ID and branch.

```sh
memrova daemon --root "$PWD" --project export --source claude-code --profile work \
  --path "$CLAUDE_CONFIG_DIR" --auto-checkpoint
```

With this flag the watcher records an opaque pending message ID in the same transaction as the filtered transcript. It follows at most 32 parent links to an original user turn in the same conversation and branch, then captures filtered relative dirty paths and available file hashes outside the import transaction. The new reply must be no more than five minutes old. The current branch must match. Incomplete chains, excluded messages, mismatches and internal context are skipped. The watcher processes up to eight pending conversations per scan and keeps only the latest pending reply per conversation. Previous explicit checkpoints take priority. Recovery excerpts are offered for 24 hours, with separate choices for ambiguous sessions. Use a structured checkpoint to preserve a longer-lived task.

The saved checkpoint keeps request and reply excerpts of at most 600 and 1300 UTF-8 bytes. SessionStart puts the original message IDs and missing-file review first. It reads the scoped original request and reply from the local cache when available and fits their quotes into the existing context budget. When a quote is too long, it keeps portions of its sections and marks gaps with `[…]`. Additional source IDs use the remaining space. This can deliver the middle of the reply without waiting for a model to make a tool call. Use `query_chats` with a supplied message ID to inspect a full source. A trusted startup hook does not grant MCP permissions. In a non-interactive client a request for tool approval can fail. A reported test result remains unverified. No file contents, inference calls or credentials are required for this feature. A private or paused daemon blocks memory and handoff writes as well as collection. Previously queued writes still synchronize. Switch off automatic capture by restarting without the flag.

The Linux device test now includes an actual file watcher, two roots, the HTTP server and a direct call to the installed hook command using synthetic input. It cannot certify a native client invoking or understanding the packet.

### Claude Code 2.1.358 tool sessions

The watcher skips session owner, tool inventory and call-start diagnostics. A limited set of metadata attachments and assistant entries containing only opaque thinking blocks can link consecutive visible messages. Only the digests needed to follow the parent chain are retained. The blocks and metadata do not enter the message archive or the recovery quotes. Version, session, working directory, branch, parent identity and collection policy still have to match. An unknown event stops ingestion at its position. A private interval or an unsupported link can prevent automatic recovery.

Install the complete Codex CLI package with its matching code-mode host and ripgrep. A single copied executable may authenticate, discover hooks and receive context but fail to run commands. Use `inspect-context` to distinguish daemon delivery from the model's answer and the client tool log to distinguish an actual test run from a claim.

## Native client transport check

On Linux x64, install the pinned harness versions from [the history checks](harness-checks.md) into a test directory. Put Codex CLI 0.172.0-alpha.2 on PATH. The test needs Git, Bubblewrap, Node 24.22.3 and working unprivileged user and network namespaces.

```sh
pnpm build
sh tests/native-transfer.sh "$sandbox/node_modules/@anthropic-ai/claude-code-linux-x64/claude"
```

The script mounts the built project, dependencies and binaries read-only. Only loopback is available. Both client homes, a local Git repository and clone, databases and all generated credentials disappear on exit. A local HTTP server returns fixed synthetic Messages and Responses events. Model names are client configuration labels. No model or account participates.

1. Claude Code 2.1.358 writes its own transcript in the first checkout. The collector skips transport records and attaches the answer to the user turn across five recognized metadata attachments. It stores only link digests in the local cursor. An incomplete, unrecognized or out-of-scope link prevents automatic recovery.
2. Two paired SDK clients synchronize through a local Memrova server. The first checkout has an uncommitted file. The second runs the daemon IPC handler. The test calls the production scanner, recovery queue and sync functions directly. The separate device test covers continuous watching and OS key storage.
3. With the skill and MCP already installed, an untrusted Codex hook sends no context. In the disposable profile alone, the test checks the exact generated command and approves its reported hash through the pinned [Codex configuration schema](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/core/config.schema.json). The installer never approves hooks.
4. The next native `codex exec` receives the same single user input, `продолжай`. Its request to the loopback endpoint contains both quotes, both source IDs, the unverified status and the missing file in a separate developer message. The [local Inspector command](inspect-context.md) reports the same context ID and warnings, with `sent` and no acknowledgement. A later manual request leaves that latest hook report unchanged. Both Codex JSONL sessions import four conversational messages total, without injected context or runtime configuration. Replay adds none.
5. A Git fast-forward brings the missing file to the second checkout. Its file warning disappears and the changed HEAD still requires review. The test closes the independent HTTP listener serving the second device. Its real SDK connection fails twice with a closed socket or connection refusal and retains both queued writes while the first device keeps writing. The listener then reopens on the same port. Two independent decisions and a conflicting edit synchronize over HTTP, the owner resolves the conflict, and every stored revision matches across both caches and the server after another sync.
6. For the reverse direction, the test saves an explicit handoff from the Codex checkout with both IDs from one recorded Codex conversation. It does not infer a turn link from adjacent rows. A fresh, registered Claude Code profile in the first checkout receives only `продолжай` on its command line. The Messages request includes the handoff, sources and the same context ID as the local Inspector. Reimport of the resulting native transcript yields only the prompt and response. The test marks the handoff done and removes the temporary registration.
7. A separate project exercises [automatic Codex recovery](codex-recovery.md) without a manual checkpoint. A Local Only foreground daemon watches the native profile. A separate paired cache ingests the same new turn, synchronizes its request, a real `pwd` invocation and result, the answer and one checkpoint, then stays unchanged on replay. A new Claude Code session sends both quotes and four source IDs, the unverified status and the warning about a missing file to the local endpoint with only `продолжай` as user input.

This checks transmission and reconciliation on one machine. It cannot certify the quality of an agent's answer, loss of a physical network link, an independent VPS, or full T03.

The same harness exercises a linked Git worktree on another branch, detached HEAD, branch switching, and a fork with a different origin. It checks the resolver's explicit package override separately. When two active handoffs exist, another native Codex invocation receives their identifiers and next steps, plus a request to choose before editing. The full task goals are withheld until a specific task is selected. This verifies the content offered to the client. The fixed response cannot show whether a real model follows the prompt.
