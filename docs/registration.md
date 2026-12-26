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

The `SessionStart` hook requests local context on startup and resume only, and checks the event's canonical working directory against the registered root. MCP launches in the agent's working directory and tool calls require that workspace to be configured in the local daemon. Startup hooks are omitted on Windows pending verification of its hook shell. Use MCP or the portable skill when hooks are unavailable.

`plan` lists the target files and entries. `apply` stages a private backup of changed files inside the profile, then writes the changes and records ownership in `.memrova-registration.json`. `verify` inspects the installed entries, initializes the Memrova MCP process and lists its tools. Its hook probe checks that a different directory receives no context. These probes require no model or authentication. `uninstall` removes owned entries and preserves other entries. Existing unmanaged collisions and edited owned entries are reported for manual review. Backups and ownership records stay local. Keep backups private because harness configuration may contain secrets.

## Compatibility evidence

Linux x64 with Node 24.22.3. Tested Codex CLI `0.172.0-alpha.2` and Claude Code `2.1.358` using empty, isolated homes and profiles. Both native `mcp get` commands recognized the registered entry. Claude Code reported a connected local server. Codex app-server `skills/list` found the skill and `hooks/list` found the hook with `untrusted` status. Both direct MCP handshake and tool inventory, cross-directory hook isolation, repeat apply and uninstall passed. Codex's unrelated TOML comments and CRLF bytes survived round-trip.

The installed Claude Agent SDK `0.3.358` declares `cwd`, `hook_event_name`, and `hookSpecificOutput` with `additionalContext` for `SessionStart`. The exact Codex release source declares the same contract. The official hosted documentation returned HTTP 403 in this environment. Native Claude Code skill discovery and startup injection still need an authorized session test. No authenticated session or model ran for these checks. T03 and T04 remain separate acceptance tests. [Codex hook schema](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/hooks/src/schema.rs) · [Claude Code hooks](https://code.claude.com/docs/en/hooks)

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
