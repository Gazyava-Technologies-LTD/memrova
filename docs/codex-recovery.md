# A checkpoint from a Codex exec session

The follow-up run also exercised a command with commentary in a fresh subscribed session. The recipient identified the request and response IDs and the result of two tests after a single resume prompt. A prior attempt tried to recreate a missing file before asking. Keep write approval enabled during recovery. The hook cannot prevent a tool call.

On 2026-12-29 a subscribed Codex CLI 0.172.0-alpha.2 session with a single text answer produced a checkpoint. A fresh Claude Code 2.1.358 session identified the source, a dialogue-only marker, the missing file and the next step before editing. Both checkouts ran under separate Linux users on one computer. See [the acceptance evidence](validation-2026-12-29.md) for scope.

This version can emit a developer `additional_tools` inventory before `turn_context`. The collector permits that specific prefix without a turn ID and never archives it as evidence. A later inventory, a mismatched turn or a user-supplied inventory breaks recovery.

The collector also recognizes completed commentary pairs and a narrow code-mode `exec` envelope. It matches each commentary ID, phase and text against the accepted response without using progress messages as final answers. A code-mode call must have a matching outer output ID. Exactly one successful `unified_exec_startup` event from this thread and turn is required between them. The nested shell event has a separate identifier. Its command, directory and output supply no citations or verified results. Only the two accepted outer records supply tool references. An unfinished, duplicated or ambiguous sequence stops capture for that turn. A reported check still needs independent verification.

Start the collector before the first turn you want to recover. Give the profile an explicit name and select its Codex home. Use an approved project and Git checkout.

```sh
memrova daemon --root "$PWD" --project export --source codex --profile work \
  --path "$CODEX_HOME" --auto-checkpoint
```

With a paired daemon in the other checkout and a [trusted receiving hook](registration.md), start a new Claude Code session on the same project and branch. Use `продолжай` as the prompt. Inspect the cited messages and check Git before editing. Missing files must travel separately. To keep the exchange on one machine use `--local`. To stop automatic capture restart without `--auto-checkpoint`.

## Which turns qualify

The supported producer is Linux x64 Codex CLI `0.172.0-alpha.2`, running `codex exec` in a user thread. This is a conservative fallback for a single text request followed by one complete text answer. The turn can include up to eight matched progress messages and eight sequential successful `exec_command` or supported code-mode `exec` calls. Parallel, incomplete, failed or other tool calls, multiple final answers, other versions, ambiguous ancestry, a different working directory at turn start, a non-matching Git branch, incomplete or failed turns and messages requiring redaction do not qualify. The history collector has its own wider coverage. Save a structured handoff to carry explicit checks and next steps.

The watcher checks the release's [protocol types](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/protocol/src/protocol.rs) and [rollout event policy](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/rollout/src/policy.rs) against a native CLI transcript. It requires root attribution on `task_started`, the matching `turn_context`, matching turn IDs on all response items, two accepted text messages, matching user and agent `item_completed` records for that thread and turn, the agent message ID and a successful `task_complete` with the same final text. Each command also requires a unique call ID, a successful matching `CommandExecution` event from this thread and a matching output record. The original tool records contribute source IDs. Their output stays outside the checkpoint text. Two consecutive transcript messages alone cannot establish this link.

The cursor and pending queue retain IDs and digests, with no second copy of the message text. Updates commit in the same SQLite transaction as the accepted records and file offset. The daemon checks all original messages again before saving. Only a fresh reply from the last five minutes can qualify. The resulting quotes carry `automatic_recovery_unverified` and an empty list of checks. A structured checkpoint takes priority. The agent's text supplies no independent evidence that a command succeeded.

## Local checks

```sh
pnpm exec vitest run tests/codex-recovery.test.ts tests/recovery.test.ts
pnpm build
sh tests/native-transfer.sh /path/to/isolated/claude
```

See the [native transport instructions](registration.md#native-client-transport-check) for the exact binaries, network isolation and trust checks. The test uses synthetic provider responses. It checks the payload that reached the local Messages endpoint and the visible history after reimport. A live answer across two machines still requires the [T03 procedure](sync-report.md).
