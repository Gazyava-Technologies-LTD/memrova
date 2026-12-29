# Integration discovery

Run `memrova integrations list` to see the integration matrix and command candidates on this machine. Add `--json` for compact JSON.

Discovery checks file metadata for known command names in absolute `PATH` entries. On Windows it checks drive-qualified entries and `.exe`, `.com`, `.cmd` and `.bat` suffixes. It ignores empty and relative entries, so it does not search the working directory implicitly. It does not execute programs, inspect profile contents, connect to clients, or report filesystem paths. Version and configuration checks need a separate, isolated run.

| Discovery status | Meaning |
| --- | --- |
| `candidate_found` | The report includes the command name. The file may be an alias, wrapper or another program with the same name. |
| `not_detected` | No candidate was found in the searched entries. Apps installed outside `PATH` can still be available. |
| `inspection_incomplete` | No candidate was found and at least one path probe failed with an unexpected error. |
| `not_applicable` | The generic integration needs a separate MCP client of your choice. |

`installation.version` is `null` because the command does not launch a version probe. `testedVersion` identifies the harness release associated with earlier synthetic tests. Profiles are `not_checked` for native clients and `not_applicable` for the generic integration.

## Compatibility matrix

The results below describe the repository’s evidence. The checked harness versions ran on Linux x64 using Node 24.22.3 and synthetic data. A capability is `verified` only for the test described in its evidence, `limited` when only part of the capability was exercised, `unsupported` when Memrova lacks the stated implementation, and `unverified` where the repository has no qualifying check.

| Harness | PATH candidates | Native history | MCP | Skills | Startup hook | Evidence and documentation |
| --- | --- | --- | --- | --- | --- | --- |
| Codex `0.172.0-alpha.2` | `codex` | Verified local CLI JSONL for two synthetic sessions | Verified registration and stdio handshake | Verified native listing | Trusted SessionStart, local fixture and live trial | [Live trial](acceptance-recheck.md#live-task-transfer) · [History checks](harness-checks.md) · [Registration checks](registration.md) · [Codex configuration](https://developers.openai.com/codex/config-reference/) |
| Claude Code `2.1.358` | `claude` | Verified local CLI transcript with a synthetic reply | Verified registration and stdio handshake | Limited to registration | SessionStart, local fixture and live trial | [Live trial](acceptance-recheck.md#live-task-transfer) · [History checks](harness-checks.md) · [Registration checks](registration.md) · [Claude Code hooks](https://code.claude.com/docs/en/hooks) |
| Antigravity CLI `1.6.4` | `agy`, `antigravity` | ACP session access requires authentication. The local transcript format is unverified. | Limited to native listing and independent stdio probe | Unverified | Unverified | [CLI checks](harness-checks.md) · [Registration](registration.md) · [Antigravity CLI](https://antigravity.google/docs/cli/overview) |
| Cursor | `cursor`, `cursor-agent`, `agent` | No built-in collector | Unverified | Unverified | Unverified | [Cursor documentation](https://cursor.com/docs/) |
| OpenCode `1.19.6`, `2.6.7` | `opencode` | [Live collection](opencode-live.md) and JSON imports for supported local sessions | Verified native stdio connection and independent tool inventory | Unverified | [Opt-in model request plugin](opencode-context.md) | [History checks](harness-checks.md) · [Registration checks](registration.md#opencode-cli-267-and-1196) · [Import guide](import-exports.md) |
| Gemini CLI `0.74.1` | `gemini` | [Live collection](gemini-live.md) and selected session imports | Verified native stdio connection in a trusted workspace | Unverified | [Tested headless startup and resume](gemini-start-evidence.md) | [History checks](harness-checks.md) · [Registration checks](gemini-registration.md) · [Import guide](import-exports.md) |
| Generic | — | Unverified | Verified with a synthetic stdio client | Portable skill available | Unverified | [Stdio test](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/mcp.test.ts) · [Skill](../skills/memrova/SKILL.md) · [MCP specification](https://modelcontextprotocol.io/specification/) |

OpenCode plugin event probes cover [1.19.6](opencode-events-v1.md) and [2.6.7](opencode-events-v2.md). Automatic completion hooks, attachments, usage metadata and delivery acknowledgment remain unverified.

For Claude Code and Codex, the [native transport check](registration.md#native-client-transport-check) verified that each hook delivered context to a local test endpoint. In [live trials](acceptance-recheck.md#live-task-transfer), both clients resumed a task using a remote server and two isolated profiles on one physical computer. One earlier attempt tried to write before warning about missing changes. Keep write permissions limited and check the cited sources. Two physical client computers remain untested.

Use the [registration guide](registration.md) to inspect a selected test profile explicitly. The generic MCP client can request saved context with `context_get`.
